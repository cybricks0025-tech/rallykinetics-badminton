import { MathUtils, Vector3 } from 'three';
import type { PlayerController, ShotIntent } from '../character/PlayerController.ts';
import type { ShuttlePhysics } from '../physics/ShuttlePhysics.ts';
import type { ServeBox } from './BwfRules.ts';

export interface AutoDemoCommand {
  moveX: number;
  moveZ: number;
  aimTarget: Vector3;
  shotAction: ShotIntent | null;
  serveIntent: ShotIntent | null;
  lungeDash: boolean;
}

/**
 * Autonomous BWF singles player pilot for AI-vs-AI auto-demo mode so users
 * can observe footwork, Arm IK, 3D contact radar, and 360° replay hands-free.
 */
export class AutoDemoPilot {
  public enabled = false;

  private serveDelay = 0.6;
  private readonly aimTarget = new Vector3(0, 0, -4.6);
  private lungeCooldown = 0;
  private shotChoiceSeed = 0;

  public reset(): void {
    this.serveDelay = 0.6;
    this.lungeCooldown = 0;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.reset();
  }

  public computeControl(
    dt: number,
    player: PlayerController,
    shuttle: ShuttlePhysics,
    waitingForServe: boolean,
    serveBox: ServeBox,
    opponentPos: Vector3
  ): AutoDemoCommand {
    this.lungeCooldown = Math.max(0, this.lungeCooldown - dt);

    let moveX = 0;
    let moveZ = 0;
    let shotAction: ShotIntent | null = null;
    let serveIntent: ShotIntent | null = null;
    let lungeDash = false;

    const px = player.position.x;
    const pz = player.position.z;

    if (waitingForServe) {
      const sx = serveBox === 'right' ? 0.62 : -0.62;
      const sz = 2.55;
      const dx = sx - px;
      const dz = sz - pz;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.08) {
        const scale = Math.min(1, dist / 0.35);
        moveX = (dx / dist) * scale;
        moveZ = (dz / dist) * scale;
      }

      const pick = this.shotChoiceSeed % 4;
      const ax = serveBox === 'right' ? -1.45 : 1.45;
      const az = pick === 2 ? -2.45 : -5.65;
      this.aimTarget.set(ax, 0, az);

      this.serveDelay -= dt;
      if (this.serveDelay <= 0 && dist < 0.35) {
        this.shotChoiceSeed++;
        serveIntent = pick === 2 ? 'drop_net' : pick === 3 ? 'smash_drive' : 'clear_lift';
        this.serveDelay = 0.65;
      }

      return {
        moveX,
        moveZ,
        aimTarget: this.aimTarget.clone(),
        shotAction,
        serveIntent,
        lungeDash,
      };
    }

    if (shuttle.active && shuttle.lastHitter !== 'player') {
      this.serveDelay = 0.6;
      const ss = player.evaluateIncomingSweetSpot(shuttle);
      const opt = ss ? ss.optimalPoint : shuttle.position;

      const isForehand = opt.x >= px - 0.18;
      const pocketX = MathUtils.clamp(opt.x - (isForehand ? 0.32 : -0.32), -2.45, 2.45);
      const pocketZ = MathUtils.clamp(opt.z + (opt.z < 2.2 ? 0.42 : 0.25), 0.75, 6.2);

      const dx = pocketX - px;
      const dz = pocketZ - pz;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.10) {
        const mag = Math.min(1, dist / 0.42);
        moveX = (dx / dist) * mag;
        moveZ = (dz / dist) * mag;
      }

      if (
        opt.z < 2.35 &&
        dist > 1.35 &&
        ss &&
        ss.timingDeltaSec < 0.48 &&
        this.lungeCooldown <= 0
      ) {
        lungeDash = true;
        this.lungeCooldown = 1.2;
      }

      // Tactical open-court shot selection
      let intent: ShotIntent;
      if (opt.y >= 2.02 && opt.x >= px - 0.22) {
        const fhOptions: ShotIntent[] = ['smash_drive', 'drop_net', 'smash_drive', 'clear_lift'];
        intent = fhOptions[this.shotChoiceSeed % fhOptions.length];
      } else if (opt.y >= 2.02) {
        const bhOptions: ShotIntent[] = ['clear_lift', 'clear_lift', 'drop_net'];
        intent = bhOptions[this.shotChoiceSeed % bhOptions.length];
      } else if (opt.z < 2.25) {
        const netOptions: ShotIntent[] = ['drop_net', 'clear_lift'];
        intent = netOptions[this.shotChoiceSeed % netOptions.length];
      } else {
        const midOptions: ShotIntent[] = ['smash_drive', 'clear_lift', 'drop_net'];
        intent = midOptions[this.shotChoiceSeed % midOptions.length];
      }

      const openSide = opponentPos.x >= 0 ? -1 : 1;
      const aimX = openSide * (1.25 + (this.shotChoiceSeed % 3) * 0.32);
      const aimZ =
        intent === 'drop_net'
          ? opt.z < 2.25
            ? -0.85
            : -2.05
          : intent === 'smash_drive'
            ? opt.y >= 2.02
              ? -3.45
              : -4.25
            : -5.85;
      this.aimTarget.set(aimX, 0, aimZ);

      const inWindow =
        ss &&
        (ss.state === 'super_smash' ||
          ss.state === 'sweet_spot' ||
          (ss.timingDeltaSec <= 0.055 && ss.timingDeltaSec >= -0.095));
      if (inWindow && !player.getReplayState().isStroking) {
        shotAction = intent;
        this.shotChoiceSeed++;
      }
    } else {
      // Tactical recovery to singles center base
      const baseX = MathUtils.clamp(-shuttle.position.x * 0.14, -0.45, 0.45);
      const baseZ = 3.65;
      const dx = baseX - px;
      const dz = baseZ - pz;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.14) {
        const mag = Math.min(1, dist / 0.55);
        moveX = (dx / dist) * mag;
        moveZ = (dz / dist) * mag;
      }
    }

    return {
      moveX,
      moveZ,
      aimTarget: this.aimTarget.clone(),
      shotAction,
      serveIntent,
      lungeDash,
    };
  }
}
