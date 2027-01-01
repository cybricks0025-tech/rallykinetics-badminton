import { MathUtils } from 'three';

export type FatigueLevel = 'fresh' | 'winded' | 'tired' | 'exhausted';

export type StaminaBurstKind =
  | 'split_step'
  | 'lunge'
  | 'jump_smash'
  | 'dive'
  | 'heavy_stroke'
  | 'soft_stroke';

export interface StaminaModifiers {
  speedScale: number;
  accelScale: number;
  lungeSpeedScale: number;
  canJumpSmash: boolean;
  fatiguePressure: number;
  level: FatigueLevel;
}

export interface StaminaSnapshot {
  value: number;
  ratio: number;
  level: FatigueLevel;
}

export interface StaminaMetrics {
  totalDrained: number;
  minObserved: number;
  diveCount: number;
  jumpSmashCount: number;
  lungeCount: number;
}

const BURST_COSTS: Record<StaminaBurstKind, number> = {
  split_step: 1.2,
  soft_stroke: 1.0,
  heavy_stroke: 2.6,
  lunge: 8.5,
  jump_smash: 11.0,
  dive: 18.5,
};

export class StaminaController {
  private value = 100;
  private recoveryDelay = 0;
  private drainScale = 1.0;
  private totalDrained = 0;
  private minObserved = 100;
  private diveCount = 0;
  private jumpSmashCount = 0;
  private lungeCount = 0;

  public setDrainScale(scale: number): void {
    this.drainScale = MathUtils.clamp(scale, 0.5, 1.5);
  }

  public reset(val = 100): void {
    this.value = MathUtils.clamp(val, 0, 100);
    this.recoveryDelay = 0;
    this.totalDrained = 0;
    this.minObserved = this.value;
    this.diveCount = 0;
    this.jumpSmashCount = 0;
    this.lungeCount = 0;
  }

  public restoreFullForNewGame(): void {
    this.value = 100;
    this.recoveryDelay = 0;
  }

  public recoverBetweenPoints(boost = 24): void {
    this.value = MathUtils.clamp(this.value + boost, 0, 100);
    this.recoveryDelay = 0;
  }

  public consumeBurst(kind: StaminaBurstKind): void {
    const before = this.value;
    const cost = BURST_COSTS[kind] * this.drainScale;
    this.value = Math.max(0, this.value - cost);
    this.totalDrained += Math.max(0, before - this.value);
    if (this.value < this.minObserved) this.minObserved = this.value;
    if (kind === 'dive') this.diveCount += 1;
    else if (kind === 'jump_smash') this.jumpSmashCount += 1;
    else if (kind === 'lunge') this.lungeCount += 1;
    const delay =
      kind === 'dive'
        ? 0.65
        : kind === 'jump_smash' || kind === 'lunge'
          ? 0.45
          : 0.22;
    this.recoveryDelay = Math.max(this.recoveryDelay, delay);
  }

  public update(dt: number, speedMs: number, inRally: boolean, rallyShots = 0): void {
    const safeDt = Math.max(0, Math.min(dt, 0.1));
    if (safeDt <= 0) return;

    if (!inRally) {
      this.recoveryDelay = Math.max(0, this.recoveryDelay - safeDt);
      this.value = Math.min(100, this.value + 26 * safeDt);
      return;
    }

    if (speedMs > 2.15) {
      const before = this.value;
      const sprint = MathUtils.clamp((speedMs - 2.1) / 3.2, 0, 1.4);
      const drain = sprint * sprint * 7.8 * this.drainScale * safeDt;
      this.value = Math.max(0, this.value - drain);
      this.totalDrained += Math.max(0, before - this.value);
      if (this.value < this.minObserved) this.minObserved = this.value;
      this.recoveryDelay = Math.max(this.recoveryDelay, 0.30);
    } else {
      this.recoveryDelay = Math.max(0, this.recoveryDelay - safeDt);
      if (this.recoveryDelay <= 0 && speedMs < 1.65) {
        const rallyDrag = Math.max(0.62, 1 - Math.max(0, rallyShots - 6) * 0.025);
        const regen = (speedMs < 0.45 ? 8.2 : 5.4) * rallyDrag * safeDt;
        this.value = Math.min(100, this.value + regen);
      }
    }
  }

  public getValue(): number {
    return this.value;
  }

  public getModifiers(): StaminaModifiers {
    const v = this.value;
    const level: FatigueLevel =
      v >= 55 ? 'fresh' : v >= 35 ? 'winded' : v >= 18 ? 'tired' : 'exhausted';
    return {
      speedScale: v >= 50 ? 1.0 : MathUtils.lerp(0.76, 1.0, MathUtils.clamp(v / 50, 0, 1)),
      accelScale: v >= 50 ? 1.0 : MathUtils.lerp(0.62, 1.0, MathUtils.clamp(v / 50, 0, 1)),
      lungeSpeedScale: v >= 45 ? 1.0 : MathUtils.lerp(0.74, 1.0, MathUtils.clamp(v / 45, 0, 1)),
      canJumpSmash: v >= 18,
      fatiguePressure: v >= 40 ? 0 : MathUtils.clamp((40 - v) / 40, 0, 1),
      level,
    };
  }

  public getSnapshot(): StaminaSnapshot {
    const mods = this.getModifiers();
    return {
      value: this.value,
      ratio: this.value / 100,
      level: mods.level,
    };
  }

  public getMetrics(): StaminaMetrics {
    return {
      totalDrained: this.totalDrained,
      minObserved: this.minObserved,
      diveCount: this.diveCount,
      jumpSmashCount: this.jumpSmashCount,
      lungeCount: this.lungeCount,
    };
  }
}
