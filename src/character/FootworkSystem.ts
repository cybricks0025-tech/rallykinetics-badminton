import { MathUtils, Vector3 } from 'three';
import { type SkeletonPose } from './HumanoidRig.ts';
import { type LegIKFrame } from './RigAdapter.ts';
import { READY_POSE, type StrokeId } from './StrokeKinematics.ts';

export interface StrokeFootworkContext {
  strokeId: StrokeId;
  strokeU: number;
  impactU: number;
  prepU: number;
  contactWorldPos: Vector3 | null;
  isAirborne: boolean;
}

export type FootworkMode =
  | 'idle'
  | 'split_step'
  | 'chasse_right'
  | 'chasse_left'
  | 'rear_fh'
  | 'rear_bh'
  | 'approach_forward'
  | 'lunge_brake'
  | 'brake_stop';

export type FootworkPreviewKind = 'split' | 'chasse' | 'rear' | 'lunge' | 'bh_lunge';

export interface FootworkOutput {
  pose: SkeletonPose;
  legIK: LegIKFrame;
}

export interface FootworkTelemetry {
  leftSteps: number;
  rightSteps: number;
  teleports: number;
}

export const FOOTWORK_LABELS: Record<FootworkMode, string> = {
  idle: '待機彈性微蹲 (IK 雙腳貼地)',
  split_step: '自動啟動步 (Split-Step)',
  chasse_right: '右側非對稱併步 (Chasse R)',
  chasse_left: '左側非對稱併步 (Chasse L)',
  rear_fh: '正手側身退步 (Rear Pivot)',
  rear_bh: '反手轉身退步 (BH Pivot)',
  approach_forward: '右腳領先墊步上網 (Pro Forecourt Approach)',
  lunge_brake: '上網煞車箭步 (Braking Lunge)',
  brake_stop: '急停重心下沉 (Brake Plant)',
};

const SPLIT_DURATION = 0.24;
const SPLIT_BOOST_WINDOW = 0.48;
const LUNGE_DURATION = 0.36;
const BRAKE_DURATION = 0.20;
const NATURAL_KNEE_OUT_BIAS = 0.02; // Knees track cleanly over 2nd toe — zero frog bow-legs!
const READY_HALF_STANCE = 0.26; // 52cm total athletic wide-squat ready stance
const READY_STAGGER_Z = 0.035; // Subtle pro racket-foot lead
const READY_TOE_OUT = 0.16; // ~9.2° toe-out, well inside ankle twist limits
const READY_KNEE_OUT_BIAS = 0.05; // Keeps knees tracking cleanly over 2nd toe in wide squat

interface FootState {
  plantedPos: Vector3;
  startPos: Vector3;
  targetPos: Vector3;
  stepU: number; // 0..1, 1 = firmly planted on court mat
  stepDuration: number;
  liftHeight: number;
  yaw: number;
  startYaw: number;
  targetYaw: number;
  pitch: number;
  wasInStance: boolean;
}

function createFootState(x = 0, z = 0, yaw = 0): FootState {
  return {
    plantedPos: new Vector3(x, 0, z),
    startPos: new Vector3(x, 0, z),
    targetPos: new Vector3(x, 0, z),
    stepU: 1,
    stepDuration: 0.14,
    liftHeight: 0.065,
    yaw,
    startYaw: yaw,
    targetYaw: yaw,
    pitch: 0,
    wasInStance: true,
  };
}

function shortestAngleDiff(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Phase-Coupled World-Space Foot-Locking Badminton Footwork Controller:
 * - True human gait cadence (2.25 Hz run / 3.10 Hz chasse) — zero 20 Hz vibrating micro-steps!
 * - World-locked stance feet (0.000000m ground drift) with smooth swing arcs & flight overlap
 * - Non-crossing chasse & rear-pivot scheduling with natural shoulder-width stance
 * - Calm single-step settle on stop (zero jitter when standing still!)
 */
export class FootworkController {
  public mode: FootworkMode = 'idle';
  public readonly debugTelemetry: FootworkTelemetry = {
    leftSteps: 0,
    rightSteps: 0,
    teleports: 0,
  };

  private idleTime = 0;
  private splitTimer = 0;
  private splitBoostTimer = 0;
  private splitBiasX = 0;
  private lungeTimer = 0;
  private lungeDirX = 0;
  private brakeTimer = 0;
  private currentHipYaw = -0.06;
  private currentHipLeanX = -0.24;
  private currentHipRollZ = 0;
  private lastSpeed = 0;
  private initialized = false;

  // Phase-coupled continuous gait clock (eliminates reactive lag re-trigger vibration!)
  private gaitPhase = 0;
  private lastLocomotionGroup: 'idle' | 'run' | 'chasse' | 'rear' = 'idle';

  private readonly leftFoot = createFootState(-READY_HALF_STANCE, READY_STAGGER_Z, READY_TOE_OUT);
  private readonly rightFoot = createFootState(READY_HALF_STANCE, -READY_STAGGER_Z, -READY_TOE_OUT);
  private readonly _outL = new Vector3();
  private readonly _outR = new Vector3();
  private readonly lungeStartL = new Vector3();
  private readonly lungeStartR = new Vector3();
  private lungeStartYawL = 0;
  private lungeStartYawR = 0;
  private lungeHasEntry = false;

  // Grounded stroke foot-locking state (scissor-kick, BH pivot, lunge plant, drive base)
  private activeStrokeKey: string | null = null;
  private readonly strokeEntryL = new Vector3();
  private readonly strokeEntryR = new Vector3();
  private strokeEntryYawL = 0;
  private strokeEntryYawR = 0;
  private readonly strokeBasePos = new Vector3();
  private strokeLocked = false;
  private readonly strokeLockL = new Vector3();
  private readonly strokeLockR = new Vector3();
  private strokeLockYawL = 0;
  private strokeLockYawR = 0;

  private captureLungeEntry(): void {
    this.lungeStartL.copy(this._outL);
    this.lungeStartL.y = 0;
    this.lungeStartR.copy(this._outR);
    this.lungeStartR.y = 0;
    this.lungeStartYawL = this.leftFoot.yaw;
    this.lungeStartYawR = this.rightFoot.yaw;
    this.lungeHasEntry = true;
  }

  public syncFeetNear(worldPos: Vector3, facingSign: 1 | -1, dt: number): void {
    const t = Math.min(1, dt * 8);
    const baseYaw = facingSign > 0 ? 0 : Math.PI;
    const restLX = worldPos.x - READY_HALF_STANCE * facingSign;
    const restLZ = worldPos.z + READY_STAGGER_Z * facingSign;
    const restRX = worldPos.x + READY_HALF_STANCE * facingSign;
    const restRZ = worldPos.z - READY_STAGGER_Z * facingSign;

    this.leftFoot.plantedPos.x = MathUtils.lerp(this.leftFoot.plantedPos.x, restLX, t);
    this.leftFoot.plantedPos.y = 0;
    this.leftFoot.plantedPos.z = MathUtils.lerp(this.leftFoot.plantedPos.z, restLZ, t);
    this.leftFoot.startPos.copy(this.leftFoot.plantedPos);
    this.leftFoot.targetPos.copy(this.leftFoot.plantedPos);
    this.leftFoot.yaw += shortestAngleDiff(this.leftFoot.yaw, baseYaw + READY_TOE_OUT) * t;
    this.leftFoot.startYaw = this.leftFoot.yaw;
    this.leftFoot.targetYaw = this.leftFoot.yaw;
    this.leftFoot.stepU = 1;
    this.leftFoot.wasInStance = true;
    this._outL.copy(this.leftFoot.plantedPos);

    this.rightFoot.plantedPos.x = MathUtils.lerp(this.rightFoot.plantedPos.x, restRX, t);
    this.rightFoot.plantedPos.y = 0;
    this.rightFoot.plantedPos.z = MathUtils.lerp(this.rightFoot.plantedPos.z, restRZ, t);
    this.rightFoot.startPos.copy(this.rightFoot.plantedPos);
    this.rightFoot.targetPos.copy(this.rightFoot.plantedPos);
    this.rightFoot.yaw += shortestAngleDiff(this.rightFoot.yaw, baseYaw - READY_TOE_OUT) * t;
    this.rightFoot.startYaw = this.rightFoot.yaw;
    this.rightFoot.targetYaw = this.rightFoot.yaw;
    this.rightFoot.stepU = 1;
    this.rightFoot.wasInStance = true;
    this._outR.copy(this.rightFoot.plantedPos);
  }

  public triggerAutoSplitStep(targetBiasX = 0): void {
    if (this.lungeTimer > 0.12) return;
    this.splitTimer = SPLIT_DURATION;
    this.splitBoostTimer = SPLIT_BOOST_WINDOW;
    this.splitBiasX = MathUtils.clamp(targetBiasX, -1, 1);
  }

  public triggerBurstLunge(dirX = 0, _dirZ = -1): void {
    if (this.lungeTimer <= 0) {
      this.captureLungeEntry();
    }
    this.lungeTimer = LUNGE_DURATION;
    this.lungeDirX = MathUtils.clamp(dirX, -1, 1);
    this.splitTimer = 0;
  }

  public hasSplitBoost(): boolean {
    return this.splitBoostTimer > 0;
  }

  public isLunging(): boolean {
    return this.lungeTimer > 0;
  }

  public isSplitStepping(): boolean {
    return this.splitTimer > 0;
  }

  public getModeLabel(): string {
    return FOOTWORK_LABELS[this.mode];
  }

  /**
   * Gait-synced velocity pulse multiplier (eliminates constant-speed conveyor-belt glide):
   * - Dips to 0.84 on lead-foot heel-strike absorption (gaitPhase ≈ 0)
   * - Surges to 1.16 on push-off propulsion (gaitPhase ≈ 0.5)
   * Exact mean = 1.000 over one full gait cycle.
   */
  public getSpeedPulseMultiplier(): number {
    if (
      this.mode === 'approach_forward' ||
      this.mode === 'chasse_right' ||
      this.mode === 'chasse_left' ||
      this.mode === 'rear_fh' ||
      this.mode === 'rear_bh'
    ) {
      return 1.0 - 0.16 * Math.cos(this.gaitPhase * Math.PI * 2);
    }
    return 1.0;
  }

  public reset(worldPos?: Vector3): void {
    this.mode = 'idle';
    this.idleTime = 0;
    this.splitTimer = 0;
    this.splitBoostTimer = 0;
    this.lungeTimer = 0;
    this.brakeTimer = 0;
    this.currentHipYaw = -0.06;
    this.currentHipLeanX = -0.24;
    this.currentHipRollZ = 0;
    this.lastSpeed = 0;
    this.gaitPhase = 0;
    this.lastLocomotionGroup = 'idle';
    this.debugTelemetry.leftSteps = 0;
    this.debugTelemetry.rightSteps = 0;
    this.debugTelemetry.teleports = 0;
    this.lungeHasEntry = false;
    this.activeStrokeKey = null;
    this.strokeLocked = false;
    this.initialized = false;
    if (worldPos) {
      this.snapFeetAround(worldPos, 1);
    }
  }

  public snapFeetAround(worldPos: Vector3, facingSign: 1 | -1 = 1): void {
    const yawBase = facingSign > 0 ? 0 : Math.PI;
    // Wide 52cm athletic ready stance (±0.26m) with subtle racket-foot stagger & ~9.2° toe-out
    this.leftFoot.plantedPos.set(worldPos.x - READY_HALF_STANCE * facingSign, 0, worldPos.z + READY_STAGGER_Z * facingSign);
    this.leftFoot.startPos.copy(this.leftFoot.plantedPos);
    this.leftFoot.targetPos.copy(this.leftFoot.plantedPos);
    this.leftFoot.stepU = 1;
    this.leftFoot.yaw = yawBase + READY_TOE_OUT;
    this.leftFoot.targetYaw = this.leftFoot.yaw;
    this.leftFoot.pitch = 0;
    this.leftFoot.wasInStance = true;
    this._outL.copy(this.leftFoot.plantedPos);

    this.rightFoot.plantedPos.set(worldPos.x + READY_HALF_STANCE * facingSign, 0, worldPos.z - READY_STAGGER_Z * facingSign);
    this.rightFoot.startPos.copy(this.rightFoot.plantedPos);
    this.rightFoot.targetPos.copy(this.rightFoot.plantedPos);
    this.rightFoot.stepU = 1;
    this.rightFoot.yaw = yawBase - READY_TOE_OUT;
    this.rightFoot.targetYaw = this.rightFoot.yaw;
    this.rightFoot.pitch = 0;
    this.rightFoot.wasInStance = true;
    this._outR.copy(this.rightFoot.plantedPos);
    this.initialized = true;
  }

  private startFootStep(
    foot: FootState,
    side: 'left' | 'right',
    destX: number,
    destZ: number,
    targetYaw: number,
    duration: number,
    liftHeight: number
  ): void {
    foot.startPos.copy(foot.stepU < 1 ? (side === 'left' ? this._outL : this._outR) : foot.plantedPos);
    foot.targetPos.set(destX, 0, destZ);
    foot.stepU = 0;
    foot.stepDuration = Math.max(0.085, duration);
    foot.liftHeight = liftHeight;
    foot.startYaw = foot.yaw;
    foot.targetYaw = targetYaw;
    if (side === 'left') this.debugTelemetry.leftSteps++;
    else this.debugTelemetry.rightSteps++;
  }

  private advanceFoot(foot: FootState, dt: number, outPos: Vector3, isForwardRun: boolean): void {
    if (foot.stepU >= 1) {
      outPos.copy(foot.plantedPos);
      foot.pitch = MathUtils.lerp(foot.pitch, 0, Math.min(1, dt * 16));
      return;
    }

    foot.stepU = Math.min(1, foot.stepU + dt / foot.stepDuration);
    const u = foot.stepU;
    const ease = u * u * (3 - 2 * u);
    const x = MathUtils.lerp(foot.startPos.x, foot.targetPos.x, ease);
    const z = MathUtils.lerp(foot.startPos.z, foot.targetPos.z, ease);
    const y = Math.sin(u * Math.PI) * foot.liftHeight;

    outPos.set(x, y, z);
    foot.yaw = foot.startYaw + shortestAngleDiff(foot.startYaw, foot.targetYaw) * ease;

    if (isForwardRun) {
      // Authentic toe-off (-0.24) -> heel-strike (+0.16) -> flat roll
      foot.pitch = u < 0.4 ? -0.24 * (1 - u / 0.4) : 0.16 * ((u - 0.4) / 0.6);
    } else {
      foot.pitch = -0.14 * Math.sin(u * Math.PI);
    }

    if (foot.stepU >= 1) {
      foot.plantedPos.copy(foot.targetPos);
      foot.yaw = foot.targetYaw;
      foot.pitch = isForwardRun ? 0.10 : 0;
    }
  }

  public update(
    dt: number,
    worldPos: Vector3,
    localVx: number,
    localVz: number,
    hasMoveInput: boolean,
    facingSign: 1 | -1 = 1,
    strokeCtx?: StrokeFootworkContext
  ): FootworkOutput {
    if (!this.initialized) {
      this.snapFeetAround(worldPos, facingSign);
    }

    this.idleTime += dt;
    this.splitTimer = Math.max(0, this.splitTimer - dt);
    this.splitBoostTimer = Math.max(0, this.splitBoostTimer - dt);
    this.lungeTimer = Math.max(0, this.lungeTimer - dt);
    this.brakeTimer = Math.max(0, this.brakeTimer - dt);

    // === Grounded Stroke Foot-Locking (Scissor-Kick, BH Pivot, Forecourt Lunge, Drive Base) ===
    if (strokeCtx && !strokeCtx.isAirborne) {
      return this.updateStrokeFootwork(dt, worldPos, facingSign, strokeCtx);
    }
    this.activeStrokeKey = null;
    this.strokeLocked = false;

    const speed = Math.hypot(localVx, localVz);
    const worldVx = localVx * facingSign;
    const worldVz = localVz * facingSign;

    // Detect sharp braking / forecourt stop
    if (this.lastSpeed > 2.2 && speed < this.lastSpeed - 1.25 && !hasMoveInput) {
      if (localVz < -1.2 && Math.abs(worldPos.z) < 2.95) {
        if (this.lungeTimer <= 0) {
          this.captureLungeEntry();
        }
        this.lungeTimer = Math.max(this.lungeTimer, 0.30);
        this.lungeDirX = MathUtils.clamp(localVx / Math.max(1, speed), -1, 1);
      } else {
        this.brakeTimer = Math.max(this.brakeTimer, BRAKE_DURATION);
      }
    }
    this.lastSpeed = speed;

    // Classify authentic badminton footwork mode
    let targetYaw = -0.06;
    let targetLeanX = -0.24;
    let targetRollZ = 0;

    if (this.lungeTimer > 0) {
      this.mode = 'lunge_brake';
      targetYaw = 0.08 - this.lungeDirX * 0.14;
      targetLeanX = -0.14;
    } else if (this.splitTimer > 0) {
      this.mode = 'split_step';
      targetYaw = -0.06 - this.splitBiasX * 0.10;
      targetLeanX = -0.24;
    } else if (this.brakeTimer > 0 && speed < 1.6) {
      this.mode = 'brake_stop';
      targetYaw = this.currentHipYaw;
      targetLeanX = -0.26;
    } else if (speed <= 0.25) {
      this.mode = 'idle';
      targetYaw = -0.06;
      targetLeanX = -0.24;
    } else if (localVz > 0.4 && Math.abs(localVz) >= Math.abs(localVx) * 0.45) {
      if (localVx >= -0.35) {
        this.mode = 'rear_fh';
        targetYaw = -1.08; // full side-on left shoulder to net
      } else {
        this.mode = 'rear_bh';
        targetYaw = 1.16; // pivoted toward backhand corner
      }
      targetLeanX = -0.10;
      targetRollZ = localVx >= -0.35 ? -0.04 : 0.04;
    } else if (Math.abs(localVx) > Math.abs(localVz) * 0.8) {
      this.mode = localVx > 0 ? 'chasse_right' : 'chasse_left';
      targetYaw = localVx > 0 ? -0.20 : 0.18;
      targetLeanX = -0.18;
      targetRollZ = localVx > 0 ? -0.055 : 0.055;
    } else {
      this.mode = 'approach_forward';
      const isBhApproach = localVx < -0.25;
      targetYaw = isBhApproach ? 0.36 : 0.22 - MathUtils.clamp(localVx * 0.14, -0.18, 0.18);
      targetLeanX = -0.17 - Math.min(0.05, speed * 0.012);
      targetRollZ = -MathUtils.clamp(localVx * 0.025, -0.06, 0.06);
    }

    this.currentHipYaw = MathUtils.lerp(this.currentHipYaw, targetYaw, Math.min(1, dt * 11));
    this.currentHipLeanX = MathUtils.lerp(this.currentHipLeanX, targetLeanX, Math.min(1, dt * 10));
    this.currentHipRollZ = MathUtils.lerp(this.currentHipRollZ, targetRollZ, Math.min(1, dt * 10));

    // Only snap on genuine spawn/reset teleport (> 2.2m), NEVER during normal gameplay!
    if (
      this.leftFoot.plantedPos.distanceTo(worldPos) > 2.2 ||
      this.rightFoot.plantedPos.distanceTo(worldPos) > 2.2
    ) {
      this.debugTelemetry.teleports++;
      this.snapFeetAround(worldPos, facingSign);
    }

    const baseWorldYaw = facingSign > 0 ? 0 : Math.PI;
    const footHeadingYaw = baseWorldYaw + this.currentHipYaw * 0.72;

    // Special deterministic modes: Split-Step & Lunge
    if (this.mode === 'split_step') {
      const p = 1 - this.splitTimer / SPLIT_DURATION;
      const spread = MathUtils.lerp(READY_HALF_STANCE, 0.33, MathUtils.smoothstep(p, 0.06, 0.48)); // explosive 52→66cm athletic split!
      const lift = p < 0.36 ? Math.sin((p / 0.36) * Math.PI) * 0.022 : 0;
      const stagger = this.splitBiasX * 0.095 * facingSign;
      const pitch = p < 0.36 ? -0.14 * Math.sin((p / 0.36) * Math.PI) : 0;

      const lx = worldPos.x - spread * facingSign;
      const lz = worldPos.z + stagger;
      const rx = worldPos.x + spread * facingSign;
      const rz = worldPos.z - stagger;
      this.leftFoot.plantedPos.set(lx, 0, lz);
      this.rightFoot.plantedPos.set(rx, 0, rz);
      this.leftFoot.yaw = baseWorldYaw + 0.19;
      this.rightFoot.yaw = baseWorldYaw - 0.19;
      this.leftFoot.stepU = 1;
      this.rightFoot.stepU = 1;
      this.leftFoot.wasInStance = true;
      this.rightFoot.wasInStance = true;
      this._outL.set(lx, lift, lz);
      this._outR.set(rx, lift, rz);
      this.lastLocomotionGroup = 'idle';
      this.gaitPhase = 0;

      const absorb = p >= 0.36 ? Math.sin(((p - 0.36) / 0.64) * Math.PI) : 0;
      const pose: SkeletonPose = {
        ...READY_POSE,
        hipOffsetY: -0.17 + lift - absorb * 0.055,
        hipsRot: [-0.24 - absorb * 0.04, this.currentHipYaw, 0],
        spineRot: [-0.19, 0, 0],
      };

      return {
        pose,
        legIK: {
          weight: 1,
          left: { worldPos: new Vector3(lx, lift, lz), footYaw: this.leftFoot.yaw, footPitch: pitch, kneeOutBias: READY_KNEE_OUT_BIAS },
          right: { worldPos: new Vector3(rx, lift, rz), footYaw: this.rightFoot.yaw, footPitch: pitch, kneeOutBias: READY_KNEE_OUT_BIAS },
        },
      };
    }

    if (this.mode === 'lunge_brake') {
      const p = 1 - this.lungeTimer / LUNGE_DURATION;
      const depth = Math.min(1, Math.sin(Math.min(1, p * 1.15) * Math.PI) * 1.15);
      const entry = MathUtils.smoothstep(p, 0, 0.22);
      const fwdZ = -facingSign;
      const isBhLunge = this.lungeDirX < -0.2;
      const sideShift = this.lungeDirX * 0.22 * depth;
      const targetLX = worldPos.x - (0.15 - sideShift * 0.25) * facingSign;
      const targetLZ = worldPos.z - fwdZ * (0.34 * depth + 0.05);
      const targetRX = worldPos.x + (0.14 + sideShift) * facingSign;
      const targetRZ = worldPos.z + fwdZ * (0.40 * depth + 0.05);
      const lx = this.lungeHasEntry ? MathUtils.lerp(this.lungeStartL.x, targetLX, entry) : targetLX;
      const lz = this.lungeHasEntry ? MathUtils.lerp(this.lungeStartL.z, targetLZ, entry) : targetLZ;
      const rx = this.lungeHasEntry ? MathUtils.lerp(this.lungeStartR.x, targetRX, entry) : targetRX;
      const rz = this.lungeHasEntry ? MathUtils.lerp(this.lungeStartR.z, targetRZ, entry) : targetRZ;
      const targetYawL = baseWorldYaw + 0.56 * depth;
      const targetYawR = baseWorldYaw - 0.08 - this.lungeDirX * 0.28 * depth;
      this.leftFoot.plantedPos.set(lx, 0, lz);
      this.rightFoot.plantedPos.set(rx, 0, rz);
      this.leftFoot.yaw = this.lungeHasEntry
        ? this.lungeStartYawL + shortestAngleDiff(this.lungeStartYawL, targetYawL) * entry
        : targetYawL;
      this.rightFoot.yaw = this.lungeHasEntry
        ? this.lungeStartYawR + shortestAngleDiff(this.lungeStartYawR, targetYawR) * entry
        : targetYawR;
      this.leftFoot.stepU = 1;
      this.rightFoot.stepU = 1;
      this.leftFoot.wasInStance = true;
      this.rightFoot.wasInStance = true;
      this._outL.set(lx, 0, lz);
      this._outR.set(rx, 0, rz);
      this.lastLocomotionGroup = 'idle';
      this.gaitPhase = 0;

      const heelStrikePitch = p < 0.30 ? 0.42 * (1 - p / 0.30) : 0;
      const pose: SkeletonPose = {
        ...READY_POSE,
        hipOffsetY: MathUtils.lerp(-0.075, -0.22, depth),
        hipsRot: [-0.14, isBhLunge ? 0.34 : 0.08 - this.lungeDirX * 0.10, 0],
        spineRot: [-0.12, isBhLunge ? 0.14 : -0.04, 0],
        chestRot: [-0.05, isBhLunge ? 0.10 : -0.03, 0],
        headRot: [0.32, isBhLunge ? -0.38 : 0, 0],
        lShoulderRot: [MathUtils.lerp(0.36, isBhLunge ? -0.32 : -0.48, depth), -0.22, MathUtils.lerp(-0.18, isBhLunge ? -1.18 : -0.88, depth)],
        lElbowFlex: MathUtils.lerp(1.18, 0.16, depth),
        rShoulderRot: [MathUtils.lerp(0.38, 1.24, depth), isBhLunge ? 0.36 : -0.08, isBhLunge ? -0.14 : 0.18],
        rElbowFlex: MathUtils.lerp(1.12, 0.28, depth),
        rWristRot: [-0.36, 0, 0.10],
      };

      return {
        pose,
        legIK: {
          weight: 1,
          left: { worldPos: new Vector3(lx, 0, lz), footYaw: this.leftFoot.yaw, footPitch: -0.34 * depth, kneeOutBias: NATURAL_KNEE_OUT_BIAS },
          right: { worldPos: new Vector3(rx, 0, rz), footYaw: this.rightFoot.yaw, footPitch: heelStrikePitch, kneeOutBias: NATURAL_KNEE_OUT_BIAS },
        },
      };
    }

    // === Phase-Coupled World-Space Foot-Locking Gait Scheduler ===
    const isChasse = this.mode === 'chasse_right' || this.mode === 'chasse_left';
    const isRear = this.mode === 'rear_fh' || this.mode === 'rear_bh';
    const isForwardRun = this.mode === 'approach_forward';
    const isMoving = speed > 0.25 && (isForwardRun || isChasse || isRear);

    const cosY = Math.cos(footHeadingYaw);
    const sinY = Math.sin(footHeadingYaw);
    const rightVecX = cosY;
    const rightVecZ = -sinY;

    const breath = Math.sin(this.idleTime * Math.PI * 1.2);
    let baseHipY = -0.11 + breath * 0.006;
    let hipYawOsc = 0;
    let swingArm = 0;
    let weightShiftX = 0;
    let chasseAbduct = 0;
    let racketBob = 0;
    let pelvicRoll = 0;

    if (!isMoving) {
      // Calm single-step idle/stop settling directly to final ready heading (zero re-settle jitter!)
      const idleHeadingYaw = baseWorldYaw - 0.06 * 0.72;
      const cosI = Math.cos(idleHeadingYaw);
      const sinI = Math.sin(idleHeadingYaw);
      const rightI_X = cosI;
      const rightI_Z = -sinI;
      const backI_X = sinI;
      const backI_Z = cosI;
      const restLX = worldPos.x - rightI_X * READY_HALF_STANCE + backI_X * READY_STAGGER_Z;
      const restLZ = worldPos.z - rightI_Z * READY_HALF_STANCE + backI_Z * READY_STAGGER_Z;
      const restRX = worldPos.x + rightI_X * READY_HALF_STANCE - backI_X * READY_STAGGER_Z;
      const restRZ = worldPos.z + rightI_Z * READY_HALF_STANCE - backI_Z * READY_STAGGER_Z;

      // Clamp any stranded PLANTED foot horizontally within 0.40m of hips so stops after slides/dives never yank/twist a leg!
      // NEVER touch foot.targetPos while mid-step (stepU < 1), otherwise it overwrites the homeward recovery target!
      const clampFootReach = (foot: FootState, side: 'left' | 'right', outPos: Vector3) => {
        if (foot.stepU < 1) return;
        const dx = foot.plantedPos.x - worldPos.x;
        const dz = foot.plantedPos.z - worldPos.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.40) {
          const s = 0.40 / dist;
          foot.plantedPos.set(worldPos.x + dx * s, 0, worldPos.z + dz * s);
          foot.startPos.copy(foot.plantedPos);
          foot.targetPos.copy(foot.plantedPos);
          const restYaw = idleHeadingYaw + (side === 'left' ? READY_TOE_OUT : -READY_TOE_OUT);
          foot.yaw += shortestAngleDiff(foot.yaw, restYaw) * 0.35;
          outPos.copy(foot.plantedPos);
        }
      };
      clampFootReach(this.leftFoot, 'left', this._outL);
      clampFootReach(this.rightFoot, 'right', this._outR);

      const lDist = Math.hypot(this.leftFoot.plantedPos.x - restLX, this.leftFoot.plantedPos.z - restLZ);
      const rDist = Math.hypot(this.rightFoot.plantedPos.x - restRX, this.rightFoot.plantedPos.z - restRZ);
      const lYawErr = Math.abs(shortestAngleDiff(this.leftFoot.yaw, idleHeadingYaw + READY_TOE_OUT));
      const rYawErr = Math.abs(shortestAngleDiff(this.rightFoot.yaw, idleHeadingYaw - READY_TOE_OUT));

      if (this.leftFoot.stepU >= 1 && this.rightFoot.stepU >= 1) {
        if (lDist > 0.28 && rDist > 0.28) {
          if (lDist >= rDist) {
            this.startFootStep(this.leftFoot, 'left', restLX, restLZ, idleHeadingYaw + READY_TOE_OUT, 0.12, 0.045);
          } else {
            this.startFootStep(this.rightFoot, 'right', restRX, restRZ, idleHeadingYaw - READY_TOE_OUT, 0.12, 0.045);
          }
        } else if (lDist > 0.12 || lYawErr > 0.24) {
          this.startFootStep(this.leftFoot, 'left', restLX, restLZ, idleHeadingYaw + READY_TOE_OUT, 0.14, 0.04);
        } else if (rDist > 0.12 || rYawErr > 0.24) {
          this.startFootStep(this.rightFoot, 'right', restRX, restRZ, idleHeadingYaw - READY_TOE_OUT, 0.14, 0.04);
        }
      }

      this.advanceFoot(this.leftFoot, dt, this._outL, false);
      this.advanceFoot(this.rightFoot, dt, this._outR, false);
      this.leftFoot.wasInStance = this.leftFoot.stepU >= 1;
      this.rightFoot.wasInStance = this.rightFoot.stepU >= 1;
      this.lastLocomotionGroup = 'idle';
      this.gaitPhase = 0;

      baseHipY = this.mode === 'brake_stop' ? -0.195 : -0.17 + breath * 0.007;
    } else {
      const locoGroup: 'run' | 'chasse' | 'rear' = isForwardRun ? 'run' : isChasse ? 'chasse' : 'rear';
      if (locoGroup !== this.lastLocomotionGroup) {
        this.gaitPhase = 0.02;
        this.leftFoot.plantedPos.copy(this._outL);
        this.leftFoot.plantedPos.y = 0;
        this.leftFoot.wasInStance = true;
        this.leftFoot.stepU = 1;
        this.rightFoot.plantedPos.copy(this._outR);
        this.rightFoot.plantedPos.y = 0;
        this.rightFoot.wasInStance = true;
        this.rightFoot.stepU = 1;
        this.lastLocomotionGroup = locoGroup;
      }

      const travelDirX = worldVx / speed;
      const travelDirZ = worldVz / speed;
      const speedRatio = MathUtils.clamp(speed / 4.35, 0.25, 1.0);

      let freqHz: number;
      let lateralStance: number;
      let liftH: number;
      let lLandPhase: number;
      let lStanceDur: number;
      let lLandAhead: number;
      let lTargetYaw: number;
      let rLandPhase: number;
      let rStanceDur: number;
      let rLandAhead: number;
      let rTargetYaw: number;
      let rightLeads = true;

      if (isForwardRun) {
        // Pro right-leg-leading forward chasse (Chou Tien-chen / An Se-young / Tai Tzu-ying style)
        freqHz = MathUtils.lerp(1.75, 2.75, speedRatio);
        lateralStance = 0.16;
        liftH = MathUtils.lerp(0.05, 0.095, speedRatio);
        rightLeads = true;
        rLandPhase = 0.00;
        rStanceDur = MathUtils.lerp(0.46, 0.35, speedRatio);
        rLandAhead = 0.31 * speedRatio;
        rTargetYaw = footHeadingYaw - 0.08;
        lLandPhase = 0.42;
        lStanceDur = MathUtils.lerp(0.44, 0.26, speedRatio);
        lLandAhead = 0.02 * speedRatio;
        lTargetYaw = footHeadingYaw + 0.18;
      } else {
        freqHz = MathUtils.lerp(1.75, 3.10, speedRatio);
        lateralStance = isChasse ? 0.175 : 0.17;
        liftH = MathUtils.lerp(0.055, 0.115, speedRatio);
        rightLeads = this.mode === 'chasse_right' || this.mode === 'rear_fh';
        const leadStance = MathUtils.lerp(0.46, 0.34, speedRatio);
        const trailStance = MathUtils.lerp(0.42, 0.24, speedRatio);
        const leadAhead = 0.28 * speedRatio;
        const trailAhead = 0.08 * speedRatio;

        if (rightLeads) {
          rLandPhase = 0.00;
          rStanceDur = leadStance;
          rLandAhead = leadAhead;
          rTargetYaw = footHeadingYaw - 0.14;
          lLandPhase = 0.40;
          lStanceDur = trailStance;
          lLandAhead = trailAhead;
          lTargetYaw = footHeadingYaw + 0.10;
        } else {
          lLandPhase = 0.00;
          lStanceDur = leadStance;
          lLandAhead = leadAhead;
          lTargetYaw = footHeadingYaw + 0.14;
          rLandPhase = 0.40;
          rStanceDur = trailStance;
          rLandAhead = trailAhead;
          rTargetYaw = footHeadingYaw - 0.10;
        }
      }

      this.gaitPhase = (this.gaitPhase + dt * freqHz) % 1;

      const evalFoot = (
        foot: FootState,
        side: 'left' | 'right',
        outPos: Vector3,
        landPhase: number,
        stanceDur: number,
        landAhead: number,
        targetYaw: number,
        enforceTrailBehind?: Vector3
      ): void => {
        const signX = side === 'right' ? 1 : -1;
        let landX = worldPos.x + signX * rightVecX * lateralStance + travelDirX * landAhead;
        let landZ = worldPos.z + signX * rightVecZ * lateralStance + travelDirZ * landAhead;

        if (enforceTrailBehind) {
          const proj = (landX - enforceTrailBehind.x) * travelDirX + (landZ - enforceTrailBehind.z) * travelDirZ;
          if (proj > -0.18) {
            const push = proj + 0.18;
            landX -= travelDirX * push;
            landZ -= travelDirZ * push;
          }
        }

        const localP = (this.gaitPhase - landPhase + 1) % 1;
        const inStance = localP < stanceDur;

        if (inStance && !foot.wasInStance) {
          foot.plantedPos.set(landX, 0, landZ);
          foot.yaw = targetYaw;
          foot.wasInStance = true;
          foot.stepU = 1;
          if (side === 'left') this.debugTelemetry.leftSteps++;
          else this.debugTelemetry.rightSteps++;
        } else if (!inStance && foot.wasInStance) {
          foot.startPos.copy(foot.plantedPos);
          foot.startYaw = foot.yaw;
          foot.wasInStance = false;
        }

        if (inStance) {
          // Safety reach guard ONLY for sudden 180° key reversals (never fires during steady stride!)
          const dx = foot.plantedPos.x - worldPos.x;
          const dz = foot.plantedPos.z - worldPos.z;
          const dist = Math.hypot(dx, dz);
          if (dist > 0.45) {
            const s = 0.45 / dist;
            foot.plantedPos.x = worldPos.x + dx * s;
            foot.plantedPos.z = worldPos.z + dz * s;
            foot.yaw += shortestAngleDiff(foot.yaw, targetYaw) * 0.30;
          }
          outPos.copy(foot.plantedPos);
          const uStance = localP / Math.max(0.01, stanceDur);
          if (isForwardRun) {
            if (side === 'right') {
              // Lead racket foot: prominent heel-first braking roll
              foot.pitch = uStance < 0.28 ? 0.30 * (1 - uStance / 0.28) : uStance > 0.78 ? -0.18 * ((uStance - 0.78) / 0.22) : 0;
            } else {
              // Trail non-racket foot: explosive push-off toe drive
              foot.pitch = uStance > 0.65 ? -0.32 * ((uStance - 0.65) / 0.35) : 0;
            }
          } else {
            foot.pitch = uStance > 0.74 ? -0.18 * ((uStance - 0.74) / 0.26) : 0;
          }
          foot.stepU = 1;
        } else {
          const u = (localP - stanceDur) / Math.max(0.01, 1 - stanceDur);
          // Front-loaded horizontal swing snaps recovery leg forward under the moving hips (no trailing drag!)
          const horizEase = Math.sin(u * Math.PI * 0.5);
          let sx = MathUtils.lerp(foot.startPos.x, landX, horizEase);
          let sz = MathUtils.lerp(foot.startPos.z, landZ, horizEase);
          const sdx = sx - worldPos.x;
          const sdz = sz - worldPos.z;
          const sDist = Math.hypot(sdx, sdz);
          if (sDist > 0.46) {
            const s = 0.46 / sDist;
            sx = worldPos.x + sdx * s;
            sz = worldPos.z + sdz * s;
          }
          outPos.set(sx, Math.sin(u * Math.PI) * liftH, sz);
          foot.yaw = foot.startYaw + shortestAngleDiff(foot.startYaw, targetYaw) * horizEase;
          if (isForwardRun) {
            if (side === 'right') {
              foot.pitch = u < 0.45 ? -0.18 * (1 - u / 0.45) : 0.28 * ((u - 0.45) / 0.55);
            } else {
              foot.pitch = -0.18 * Math.sin(u * Math.PI);
            }
          } else {
            foot.pitch = -0.14 * Math.sin(u * Math.PI);
          }
          foot.stepU = u;
        }
      };

      if (isForwardRun || rightLeads) {
        evalFoot(this.rightFoot, 'right', this._outR, rLandPhase, rStanceDur, rLandAhead, rTargetYaw);
        evalFoot(this.leftFoot, 'left', this._outL, lLandPhase, lStanceDur, lLandAhead, lTargetYaw, this._outR);
      } else {
        evalFoot(this.leftFoot, 'left', this._outL, lLandPhase, lStanceDur, lLandAhead, lTargetYaw);
        evalFoot(this.rightFoot, 'right', this._outR, rLandPhase, rStanceDur, rLandAhead, rTargetYaw, this._outL);
      }

      // Organic pelvis bounce, flight lift & natural counter-rotation/arm-swing
      const bothAirborne = !this.leftFoot.wasInStance && !this.rightFoot.wasInStance;
      const flightLift = bothAirborne ? 0.020 * speedRatio : 0;
      const stanceBounce = !bothAirborne ? -0.016 * Math.abs(Math.sin(this.gaitPhase * Math.PI * 2)) * speedRatio : 0;
      const phase2 = this.gaitPhase * Math.PI * 2;
      if (isForwardRun) {
        baseHipY = MathUtils.lerp(-0.135, -0.180, speedRatio) + flightLift * 0.55 + stanceBounce * 0.5;
        hipYawOsc = Math.sin(phase2) * 0.04 * speedRatio;
        weightShiftX = Math.max(0, Math.sin(phase2)) * 0.015 * speedRatio * facingSign;
        chasseAbduct = Math.max(0, Math.sin(phase2)) * 0.16 * speedRatio;
      } else {
        baseHipY = MathUtils.lerp(-0.13, -0.17, speedRatio) + flightLift + stanceBounce;
        weightShiftX = (rightLeads ? 1 : -1) * Math.max(0, Math.sin(phase2)) * 0.018 * speedRatio * facingSign;
        chasseAbduct = Math.max(0, Math.sin(phase2)) * 0.12 * speedRatio;
      }
      racketBob = Math.sin(phase2) * 0.035 * speedRatio;
      pelvicRoll = Math.sin(phase2) * 0.045 * speedRatio;
    }

    const isBhApproach = isForwardRun && localVx < -0.25;
    const pose: SkeletonPose = {
      ...READY_POSE,
      hipOffsetX: weightShiftX,
      hipOffsetY: baseHipY,
      hipOffsetZ: isMoving ? 0 : READY_POSE.hipOffsetZ,
      hipsRot: [this.currentHipLeanX, this.currentHipYaw + hipYawOsc, this.currentHipRollZ + pelvicRoll],
      spineRot: [
        this.mode === 'idle' ? -0.19 + breath * 0.012 : isRear ? -0.08 : -0.16,
        isRear ? (this.mode === 'rear_fh' ? -0.16 : 0.20) : -hipYawOsc * 0.65,
        this.currentHipRollZ * 0.4,
      ],
      chestRot: [READY_POSE.chestRot[0], -hipYawOsc * 0.4, -this.currentHipRollZ * 0.5 - pelvicRoll * 0.7],
      headRot: [
        isRear ? 0.26 : 0.38,
        isRear ? (this.mode === 'rear_fh' ? 0.85 : -0.92) : -this.currentHipYaw * 0.35,
        0,
      ],
      lShoulderRot: isForwardRun
        ? [-0.18 - chasseAbduct, -0.16, -0.68 - chasseAbduct]
        : [0.70 - swingArm, 0.20, -0.32 - (isChasse ? 0.08 : 0) - chasseAbduct],
      lElbowFlex: isForwardRun ? 0.52 : 1.40,
      rShoulderRot: isForwardRun
        ? isBhApproach
          ? [0.96 + racketBob * 0.6, 0.42, -0.10]
          : [0.88 + racketBob * 0.6, -0.10, 0.16]
        : [0.50 + swingArm * 0.45 + racketBob, -0.16, 0.20 + (isChasse ? 0.05 : 0)],
      rElbowFlex: isForwardRun ? (isBhApproach ? 0.72 : 0.78) : 1.30,
      rWristRot: isForwardRun
        ? isBhApproach
          ? [0.18, 0, -0.06]
          : [0.22, 0, 0.08]
        : READY_POSE.rWristRot,
    };

    const stanceKneeBias =
      this.mode === 'idle' || this.mode === 'brake_stop'
        ? READY_KNEE_OUT_BIAS
        : NATURAL_KNEE_OUT_BIAS;
    const legIK: LegIKFrame = {
      weight: 1,
      left: {
        worldPos: this._outL.clone(),
        footYaw: this.leftFoot.yaw,
        footPitch: this.leftFoot.pitch,
        kneeOutBias: stanceKneeBias,
      },
      right: {
        worldPos: this._outR.clone(),
        footYaw: this.rightFoot.yaw,
        footPitch: this.rightFoot.pitch,
        kneeOutBias: stanceKneeBias,
      },
    };

    return { pose, legIK };
  }

  private updateStrokeFootwork(
    _dt: number,
    worldPos: Vector3,
    facingSign: 1 | -1,
    ctx: StrokeFootworkContext
  ): FootworkOutput {
    const f = facingSign;
    const baseYaw = f > 0 ? 0 : Math.PI;
    const u = MathUtils.clamp(ctx.strokeU, 0, 1);

    if (this.activeStrokeKey !== ctx.strokeId) {
      this.activeStrokeKey = ctx.strokeId;
      this.strokeEntryL.copy(this._outL);
      this.strokeEntryL.y = 0;
      this.strokeEntryR.copy(this._outR);
      this.strokeEntryR.y = 0;
      this.strokeEntryYawL = this.leftFoot.yaw;
      this.strokeEntryYawR = this.rightFoot.yaw;
      this.strokeBasePos.copy(worldPos);
      this.strokeLocked = false;
    }

    let lx = this._outL.x;
    let ly = 0;
    let lz = this._outL.z;
    let rx = this._outR.x;
    let ry = 0;
    let rz = this._outR.z;
    let yawL = this.leftFoot.yaw;
    let yawR = this.rightFoot.yaw;
    let pitchL = 0;
    let pitchR = 0;

    const id = ctx.strokeId;
    const isFhOverhead = id === 'fh_clear' || id === 'fh_smash' || id === 'fh_drop';
    const isBhOverhead = id === 'bh_clear' || id === 'bh_drop';
    const isLunge = id === 'fh_net' || id === 'bh_net' || id === 'fh_lift' || id === 'bh_lift';

    if (isFhOverhead) {
      const swapStart = Math.max(ctx.prepU + 0.04, ctx.impactU - 0.12);
      const swapEnd = Math.min(0.92, ctx.impactU + 0.24);
      const sideLX = worldPos.x - 0.16 * f;
      const sideLZ = worldPos.z - 0.20 * f;
      const sideRX = worldPos.x + 0.19 * f;
      const sideRZ = worldPos.z + 0.30 * f;
      const sideYawL = baseYaw - 0.62;
      const sideYawR = baseYaw - 1.05;

      const landLX = worldPos.x - 0.18 * f;
      const landLZ = worldPos.z + 0.32 * f;
      const landRX = worldPos.x + 0.16 * f;
      const landRZ = worldPos.z - 0.34 * f;
      const landYawL = baseYaw + 0.24;
      const landYawR = baseYaw - 0.18;

      if (u <= swapStart) {
        const p = MathUtils.smoothstep(u, ctx.prepU, swapStart);
        lx = MathUtils.lerp(this.strokeEntryL.x, sideLX, p);
        lz = MathUtils.lerp(this.strokeEntryL.z, sideLZ, p);
        rx = MathUtils.lerp(this.strokeEntryR.x, sideRX, p);
        rz = MathUtils.lerp(this.strokeEntryR.z, sideRZ, p);
        yawL = this.strokeEntryYawL + shortestAngleDiff(this.strokeEntryYawL, sideYawL) * p;
        yawR = this.strokeEntryYawR + shortestAngleDiff(this.strokeEntryYawR, sideYawR) * p;
        pitchL = -0.06 * p;
        pitchR = -0.10 * p;
      } else if (u < swapEnd) {
        const s = MathUtils.clamp((u - swapStart) / Math.max(0.08, swapEnd - swapStart), 0, 1);
        const e = s * s * (3 - 2 * s);
        const arc = 4 * s * (1 - s);
        lx = MathUtils.lerp(sideLX, landLX, e);
        lz = MathUtils.lerp(sideLZ, landLZ, e);
        ly = 0.115 * arc;
        rx = MathUtils.lerp(sideRX, landRX, e);
        rz = MathUtils.lerp(sideRZ, landRZ, e);
        ry = 0.165 * arc;
        yawL = sideYawL + shortestAngleDiff(sideYawL, landYawL) * e;
        yawR = sideYawR + shortestAngleDiff(sideYawR, landYawR) * e;
        pitchL = -0.18 * Math.sin(Math.PI * s);
        pitchR = -0.24 * (1 - s) + 0.18 * s;
      } else {
        if (!this.strokeLocked) {
          this.strokeLocked = true;
          this.strokeLockL.set(landLX, 0, landLZ);
          this.strokeLockR.set(landRX, 0, landRZ);
          this.strokeLockYawL = landYawL;
          this.strokeLockYawR = landYawR;
        }
        const settle = MathUtils.clamp((u - swapEnd) / Math.max(0.08, 1 - swapEnd), 0, 1);
        lx = this.strokeLockL.x;
        lz = this.strokeLockL.z;
        rx = this.strokeLockR.x;
        rz = this.strokeLockR.z;
        yawL = this.strokeLockYawL;
        yawR = this.strokeLockYawR;
        pitchR = 0.14 * (1 - settle);
        pitchL = -0.06 * (1 - settle);
      }
      this.mode = 'rear_fh';
    } else if (isBhOverhead) {
      const plantU = Math.max(ctx.prepU + 0.05, ctx.impactU - 0.03);
      const tgtLX = this.strokeBasePos.x + 0.12 * f;
      const tgtLZ = this.strokeBasePos.z - 0.14 * f;
      const tgtRX = this.strokeBasePos.x - 0.28 * f;
      const tgtRZ = this.strokeBasePos.z + 0.26 * f;
      const tgtYawL = baseYaw + 0.48;
      const tgtYawR = baseYaw + 1.55;

      if (u < plantU) {
        const p = MathUtils.clamp((u - ctx.prepU) / Math.max(0.06, plantU - ctx.prepU), 0, 1);
        const e = p * p * (3 - 2 * p);
        lx = MathUtils.lerp(this.strokeEntryL.x, tgtLX, e);
        lz = MathUtils.lerp(this.strokeEntryL.z, tgtLZ, e);
        rx = MathUtils.lerp(this.strokeEntryR.x, tgtRX, e);
        rz = MathUtils.lerp(this.strokeEntryR.z, tgtRZ, e);
        ry = 0.105 * Math.sin(Math.PI * p);
        yawL = this.strokeEntryYawL + shortestAngleDiff(this.strokeEntryYawL, tgtYawL) * e;
        yawR = this.strokeEntryYawR + shortestAngleDiff(this.strokeEntryYawR, tgtYawR) * e;
        pitchR = 0.22 * Math.sin(Math.PI * p);
      } else {
        lx = tgtLX;
        lz = tgtLZ;
        rx = tgtRX;
        rz = tgtRZ;
        yawL = tgtYawL;
        yawR = tgtYawR;
        pitchR = 0;
        pitchL = -0.05;
      }
      this.mode = 'rear_bh';
    } else if (isLunge) {
      const isBh = id === 'bh_net' || id === 'bh_lift';
      const plantU = Math.max(ctx.prepU + 0.05, ctx.impactU - 0.03);
      const bearing = ctx.contactWorldPos
        ? MathUtils.clamp(
            Math.atan2(
              (ctx.contactWorldPos.x - worldPos.x) * f,
              Math.max(0.25, (worldPos.z - ctx.contactWorldPos.z) * f)
            ),
            -1.05,
            1.05
          )
        : isBh
          ? -0.42
          : 0.28;
      const reach = ctx.contactWorldPos
        ? MathUtils.clamp(
            Math.hypot(ctx.contactWorldPos.x - worldPos.x, ctx.contactWorldPos.z - worldPos.z) * 0.55,
            0.36,
            0.52
          )
        : 0.44;
      const tgtRX = this.strokeBasePos.x + Math.sin(bearing) * reach * f;
      const tgtRZ = this.strokeBasePos.z - Math.cos(bearing) * reach * f;
      const tgtLX = this.strokeBasePos.x - 0.16 * f - Math.sin(bearing) * 0.12 * f;
      const tgtLZ = this.strokeBasePos.z + 0.34 * f;
      const tgtYawR = baseYaw - bearing;
      const tgtYawL = baseYaw + 0.65;

      if (u < plantU) {
        const p = MathUtils.clamp((u - ctx.prepU) / Math.max(0.06, plantU - ctx.prepU), 0, 1);
        const e = p * p * (3 - 2 * p);
        rx = MathUtils.lerp(this.strokeEntryR.x, tgtRX, e);
        rz = MathUtils.lerp(this.strokeEntryR.z, tgtRZ, e);
        ry = 0.09 * Math.sin(Math.PI * p);
        lx = MathUtils.lerp(this.strokeEntryL.x, tgtLX, e);
        lz = MathUtils.lerp(this.strokeEntryL.z, tgtLZ, e);
        yawR = this.strokeEntryYawR + shortestAngleDiff(this.strokeEntryYawR, tgtYawR) * e;
        yawL = this.strokeEntryYawL + shortestAngleDiff(this.strokeEntryYawL, tgtYawL) * e;
        pitchR = MathUtils.lerp(0.34, 0.16, p);
        pitchL = -0.32 * e;
      } else {
        const settle = MathUtils.clamp((u - plantU) / Math.max(0.08, 1 - plantU), 0, 1);
        rx = tgtRX;
        rz = tgtRZ;
        lx = tgtLX;
        lz = tgtLZ;
        yawR = tgtYawR;
        yawL = tgtYawL;
        pitchR = 0.16 * (1 - settle);
        pitchL = -0.32;
      }
      this.mode = 'lunge_brake';
    } else {
      // Mid-court drives: wide athletic planted base biased toward contact side
      const isBh = id === 'bh_drive';
      const plantU = Math.max(ctx.prepU + 0.04, ctx.impactU - 0.04);
      const sideBias = ctx.contactWorldPos
        ? MathUtils.clamp((ctx.contactWorldPos.x - worldPos.x) * f * 0.25, -0.14, 0.14)
        : isBh
          ? -0.12
          : 0.12;
      const tgtLX = this.strokeBasePos.x + (-0.23 + sideBias) * f;
      const tgtLZ = this.strokeBasePos.z + (isBh ? -0.06 : 0.08) * f;
      const tgtRX = this.strokeBasePos.x + (0.23 + sideBias) * f;
      const tgtRZ = this.strokeBasePos.z + (isBh ? 0.08 : -0.06) * f;
      const tgtYawL = baseYaw + (isBh ? 0.26 : 0.08);
      const tgtYawR = baseYaw + (isBh ? 0.08 : -0.26);

      const p = MathUtils.clamp((u - ctx.prepU) / Math.max(0.06, plantU - ctx.prepU), 0, 1);
      const e = p * p * (3 - 2 * p);
      lx = MathUtils.lerp(this.strokeEntryL.x, tgtLX, e);
      lz = MathUtils.lerp(this.strokeEntryL.z, tgtLZ, e);
      rx = MathUtils.lerp(this.strokeEntryR.x, tgtRX, e);
      rz = MathUtils.lerp(this.strokeEntryR.z, tgtRZ, e);
      yawL = this.strokeEntryYawL + shortestAngleDiff(this.strokeEntryYawL, tgtYawL) * e;
      yawR = this.strokeEntryYawR + shortestAngleDiff(this.strokeEntryYawR, tgtYawR) * e;
      this.mode = isBh ? 'chasse_left' : 'chasse_right';
    }

    // Clamp horizontally only if player actively runs > 0.50m away from locked feet during late follow-through
    const clampFromHips = (x: number, z: number): [number, number] => {
      const dx = x - worldPos.x;
      const dz = z - worldPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.50) {
        const s = 0.50 / dist;
        return [worldPos.x + dx * s, worldPos.z + dz * s];
      }
      return [x, z];
    };
    [lx, lz] = clampFromHips(lx, lz);
    [rx, rz] = clampFromHips(rx, rz);

    // Sync FootState seamlessly so locomotion resumes directly from exact planted world positions
    this.leftFoot.plantedPos.set(lx, 0, lz);
    this.leftFoot.startPos.set(lx, 0, lz);
    this.leftFoot.targetPos.set(lx, 0, lz);
    this.leftFoot.yaw = yawL;
    this.leftFoot.startYaw = yawL;
    this.leftFoot.targetYaw = yawL;
    this.leftFoot.pitch = pitchL;
    this.leftFoot.stepU = 1;
    this.leftFoot.wasInStance = true;
    this._outL.set(lx, ly, lz);

    this.rightFoot.plantedPos.set(rx, 0, rz);
    this.rightFoot.startPos.set(rx, 0, rz);
    this.rightFoot.targetPos.set(rx, 0, rz);
    this.rightFoot.yaw = yawR;
    this.rightFoot.startYaw = yawR;
    this.rightFoot.targetYaw = yawR;
    this.rightFoot.pitch = pitchR;
    this.rightFoot.stepU = 1;
    this.rightFoot.wasInStance = true;
    this._outR.set(rx, ry, rz);

    this.lastLocomotionGroup = 'idle';
    this.gaitPhase = 0;

    return {
      pose: READY_POSE,
      legIK: {
        weight: 1,
        left: {
          worldPos: this._outL.clone(),
          footYaw: yawL,
          footPitch: pitchL,
          kneeOutBias: NATURAL_KNEE_OUT_BIAS,
        },
        right: {
          worldPos: this._outR.clone(),
          footYaw: yawR,
          footPitch: pitchR,
          kneeOutBias: NATURAL_KNEE_OUT_BIAS,
        },
      },
    };
  }

  /** Deterministic grounded IK preview sampler for Pose Lab inspection */
  public samplePreview(kind: FootworkPreviewKind, phase01: number, rootPos: Vector3): FootworkOutput {
    const p = MathUtils.clamp(phase01, 0, 1);

    if (kind === 'split') {
      const lift = p < 0.36 ? Math.sin((p / 0.36) * Math.PI) * 0.022 : 0;
      const spread = MathUtils.lerp(READY_HALF_STANCE, 0.33, MathUtils.smoothstep(p, 0.06, 0.48));
      const absorb = p >= 0.36 ? Math.sin(((p - 0.36) / 0.64) * Math.PI) : 0;
      const pitch = p < 0.36 ? -0.14 * Math.sin((p / 0.36) * Math.PI) : 0;
      return {
        pose: {
          ...READY_POSE,
          hipOffsetY: -0.17 + lift - absorb * 0.055,
          hipsRot: [-0.24 - absorb * 0.04, -0.06, 0],
          spineRot: [-0.19, 0, 0],
        },
        legIK: {
          weight: 1,
          left: { worldPos: new Vector3(rootPos.x - spread, lift, rootPos.z + 0.055), footYaw: 0.19, footPitch: pitch, kneeOutBias: READY_KNEE_OUT_BIAS },
          right: { worldPos: new Vector3(rootPos.x + spread, lift, rootPos.z - 0.055), footYaw: -0.19, footPitch: pitch, kneeOutBias: READY_KNEE_OUT_BIAS },
        },
      };
    }

    if (kind === 'chasse') {
      const leadStep = p < 0.5 ? Math.sin((p / 0.5) * Math.PI) : 0;
      const trailStep = p >= 0.5 ? Math.sin(((p - 0.5) / 0.5) * Math.PI) : 0;
      const leadX = p < 0.5 ? MathUtils.lerp(0.16, 0.38, p / 0.5) : 0.38;
      const trailX = p < 0.5 ? -0.22 : MathUtils.lerp(-0.22, -0.02, (p - 0.5) / 0.5);
      return {
        pose: {
          ...READY_POSE,
          hipOffsetY: -0.13 + (leadStep + trailStep) * 0.015,
          hipsRot: [-0.18, -0.20, -0.055],
          spineRot: [-0.15, 0.06, -0.035],
          lShoulderRot: [0.70, 0.20, -0.42],
          rShoulderRot: [0.50, -0.16, 0.26],
        },
        legIK: {
          weight: 1,
          left: {
            worldPos: new Vector3(rootPos.x + trailX, trailStep * 0.062, rootPos.z + 0.03),
            footYaw: 0.10,
            footPitch: trailStep > 0.05 ? -0.16 * trailStep : 0,
            kneeOutBias: NATURAL_KNEE_OUT_BIAS,
          },
          right: {
            worldPos: new Vector3(rootPos.x + leadX, leadStep * 0.068, rootPos.z - 0.03),
            footYaw: -0.22,
            footPitch: leadStep > 0.05 ? -0.12 * leadStep : 0,
            kneeOutBias: NATURAL_KNEE_OUT_BIAS,
          },
        },
      };
    }

    if (kind === 'rear') {
      const rearLeadStep = p < 0.5 ? Math.sin((p / 0.5) * Math.PI) : 0;
      const frontTrailStep = p >= 0.5 ? Math.sin(((p - 0.5) / 0.5) * Math.PI) : 0;
      const rightZ = p < 0.5 ? MathUtils.lerp(0.16, 0.34, p / 0.5) : 0.34;
      const leftZ = p < 0.5 ? -0.20 : MathUtils.lerp(-0.20, 0.0, (p - 0.5) / 0.5);
      return {
        pose: {
          ...READY_POSE,
          hipOffsetY: -0.135 + (rearLeadStep + frontTrailStep) * 0.015,
          hipsRot: [-0.10, -1.08, -0.04],
          spineRot: [-0.08, -0.18, 0],
          chestRot: [0.02, -0.14, -0.04],
          headRot: [0.24, 0.94, 0],
          rShoulderRot: [1.36, -0.26, 0.86],
          rElbowFlex: 1.48,
          lShoulderRot: [1.72, 0.14, -0.32],
          lElbowFlex: 0.42,
        },
        legIK: {
          weight: 1,
          left: {
            worldPos: new Vector3(rootPos.x - 0.17, frontTrailStep * 0.064, rootPos.z + leftZ),
            footYaw: -0.58,
            footPitch: frontTrailStep > 0.05 ? -0.14 * frontTrailStep : 0,
            kneeOutBias: NATURAL_KNEE_OUT_BIAS,
          },
          right: {
            worldPos: new Vector3(rootPos.x + 0.18, rearLeadStep * 0.072, rootPos.z + rightZ),
            footYaw: -0.96,
            footPitch: rearLeadStep > 0.05 ? -0.12 * rearLeadStep : 0,
            kneeOutBias: NATURAL_KNEE_OUT_BIAS,
          },
        },
      };
    }

    // Grounded forecourt right-leg braking lunge (both FH and BH front corners use RIGHT leg!)
    const isBhLunge = kind === 'bh_lunge';
    const lungeDirX = isBhLunge ? -0.85 : 0;
    const sideShift = lungeDirX * 0.24;
    const depth = Math.min(1, Math.sin(p * Math.PI) * 1.18);
    const heelStrikePitch = p < 0.30 ? 0.42 * (1 - p / 0.30) : 0;
    return {
      pose: {
        ...READY_POSE,
        hipOffsetY: MathUtils.lerp(-0.075, -0.22, depth),
        hipsRot: [-0.14, isBhLunge ? 0.34 : 0.08, 0],
        spineRot: [-0.12, isBhLunge ? 0.14 : -0.04, 0],
        chestRot: [-0.05, isBhLunge ? 0.10 : -0.03, 0],
        headRot: [0.32, isBhLunge ? -0.38 : 0, 0],
        lShoulderRot: [MathUtils.lerp(0.36, isBhLunge ? -0.32 : -0.48, depth), -0.22, MathUtils.lerp(-0.18, isBhLunge ? -1.18 : -0.88, depth)],
        lElbowFlex: MathUtils.lerp(1.18, 0.16, depth),
        rShoulderRot: [MathUtils.lerp(0.38, 1.24, depth), isBhLunge ? 0.36 : -0.08, isBhLunge ? -0.14 : 0.18],
        rElbowFlex: MathUtils.lerp(1.12, 0.28, depth),
        rWristRot: [-0.36, 0, 0.10],
      },
      legIK: {
        weight: 1,
        left: {
          worldPos: new Vector3(rootPos.x - (0.18 - sideShift * 0.25), 0, rootPos.z + 0.40 * depth + 0.06),
          footYaw: 0.82,
          footPitch: -0.34 * depth,
          kneeOutBias: NATURAL_KNEE_OUT_BIAS,
        },
        right: {
          worldPos: new Vector3(rootPos.x + (0.14 + sideShift), 0, rootPos.z - 0.48 * depth - 0.06),
          footYaw: -0.08 - lungeDirX * 0.34,
          footPitch: heelStrikePitch,
          kneeOutBias: NATURAL_KNEE_OUT_BIAS,
        },
      },
    };
  }
}
