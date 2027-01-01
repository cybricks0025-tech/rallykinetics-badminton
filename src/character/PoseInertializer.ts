import { MathUtils } from 'three';
import type { SkeletonPose } from './HumanoidRig.ts';

// All 41 scalar channels of SkeletonPose
const CHANNEL_COUNT = 41;
const MAX_INERTIAL_OVERSHOOT = 0.25;

// true = angular channel (shortest-angle wrapped [-pi, pi])
const IS_ANGLE: readonly boolean[] = [
  false, false, false, // 0..2: hipOffsetX, hipOffsetY, hipOffsetZ
  true, true, true,    // 3..5: hipsRot
  true, true, true,    // 6..8: spineRot
  true, true, true,    // 9..11: chestRot
  true, true, true,    // 12..14: headRot
  true, true, true,    // 15..17: rShoulderRot
  true,                // 18: rElbowFlex
  true,                // 19: rForearmTwist
  true, true, true,    // 20..22: rWristRot
  true, true, true,    // 23..25: lShoulderRot
  true,                // 26: lElbowFlex
  true, true, true,    // 27..29: lWristRot
  true, true, true,    // 30..32: rHipRot
  true,                // 33: rKneeFlex
  true,                // 34: rAnkleRot
  true, true, true,    // 35..37: lHipRot
  true,                // 38: lKneeFlex
  true,                // 39: lAnkleRot
  false,               // 40: fingerSqueeze
];

function wrapAngle(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function packPose(pose: SkeletonPose, out: Float64Array): void {
  out[0] = pose.hipOffsetX;
  out[1] = pose.hipOffsetY;
  out[2] = pose.hipOffsetZ;
  out[3] = pose.hipsRot[0]; out[4] = pose.hipsRot[1]; out[5] = pose.hipsRot[2];
  out[6] = pose.spineRot[0]; out[7] = pose.spineRot[1]; out[8] = pose.spineRot[2];
  out[9] = pose.chestRot[0]; out[10] = pose.chestRot[1]; out[11] = pose.chestRot[2];
  out[12] = pose.headRot[0]; out[13] = pose.headRot[1]; out[14] = pose.headRot[2];
  out[15] = pose.rShoulderRot[0]; out[16] = pose.rShoulderRot[1]; out[17] = pose.rShoulderRot[2];
  out[18] = pose.rElbowFlex;
  out[19] = pose.rForearmTwist;
  out[20] = pose.rWristRot[0]; out[21] = pose.rWristRot[1]; out[22] = pose.rWristRot[2];
  out[23] = pose.lShoulderRot[0]; out[24] = pose.lShoulderRot[1]; out[25] = pose.lShoulderRot[2];
  out[26] = pose.lElbowFlex;
  out[27] = pose.lWristRot[0]; out[28] = pose.lWristRot[1]; out[29] = pose.lWristRot[2];
  out[30] = pose.rHipRot[0]; out[31] = pose.rHipRot[1]; out[32] = pose.rHipRot[2];
  out[33] = pose.rKneeFlex;
  out[34] = pose.rAnkleRot;
  out[35] = pose.lHipRot[0]; out[36] = pose.lHipRot[1]; out[37] = pose.lHipRot[2];
  out[38] = pose.lKneeFlex;
  out[39] = pose.lAnkleRot;
  out[40] = pose.fingerSqueeze;
}

function unpackPose(src: Float64Array): SkeletonPose {
  return {
    hipOffsetX: src[0],
    hipOffsetY: src[1],
    hipOffsetZ: src[2],
    hipsRot: [src[3], src[4], src[5]],
    spineRot: [src[6], src[7], src[8]],
    chestRot: [src[9], src[10], src[11]],
    headRot: [src[12], src[13], src[14]],
    rShoulderRot: [src[15], src[16], src[17]],
    rElbowFlex: src[18],
    rForearmTwist: src[19],
    rWristRot: [src[20], src[21], src[22]],
    lShoulderRot: [src[23], src[24], src[25]],
    lElbowFlex: src[26],
    lWristRot: [src[27], src[28], src[29]],
    rHipRot: [src[30], src[31], src[32]],
    rKneeFlex: src[33],
    rAnkleRot: src[34],
    lHipRot: [src[35], src[36], src[37]],
    lKneeFlex: src[38],
    lAnkleRot: src[39],
    fingerSqueeze: MathUtils.clamp(src[40], 0, 1),
  };
}

/**
 * C1-continuous Pose Inertializer (critically damped tracking spring + quintic
 * dead-blend residual offset & velocity transfer on discrete state transitions).
 * Eliminates velocity discontinuities when snapping between idle, footwork,
 * overhead smashes, diving saves, and recovery.
 */
export class PoseInertializer {
  private readonly trackedVal = new Float64Array(CHANNEL_COUNT);
  private readonly trackedVel = new Float64Array(CHANNEL_COUNT);
  private readonly currentVal = new Float64Array(CHANNEL_COUNT);
  private readonly currentVel = new Float64Array(CHANNEL_COUNT);
  private readonly targetVal = new Float64Array(CHANNEL_COUNT);
  private readonly offset = new Float64Array(CHANNEL_COUNT);
  private readonly offsetVel = new Float64Array(CHANNEL_COUNT);
  private readonly outVal = new Float64Array(CHANNEL_COUNT);

  private initialized = false;
  private pendingTransitionDuration = 0;
  private transElapsed = 0;
  private transDur = 0;

  public reset(): void {
    this.initialized = false;
    this.pendingTransitionDuration = 0;
    this.transElapsed = 0;
    this.transDur = 0;
    this.trackedVal.fill(0);
    this.trackedVel.fill(0);
    this.currentVal.fill(0);
    this.currentVel.fill(0);
    this.offset.fill(0);
    this.offsetVel.fill(0);
    this.outVal.fill(0);
  }

  public snap(pose: SkeletonPose): SkeletonPose {
    packPose(pose, this.trackedVal);
    this.currentVal.set(this.trackedVal);
    this.outVal.set(this.trackedVal);
    this.trackedVel.fill(0);
    this.currentVel.fill(0);
    this.offset.fill(0);
    this.offsetVel.fill(0);
    this.pendingTransitionDuration = 0;
    this.transElapsed = 0;
    this.transDur = 0;
    this.initialized = true;
    return unpackPose(this.outVal);
  }

  public triggerTransition(durationSec = 0.18): void {
    this.pendingTransitionDuration = MathUtils.clamp(durationSec, 0.06, 0.4);
  }

  public update(targetPose: SkeletonPose, dt: number, omega = 20): SkeletonPose {
    const safeDt = MathUtils.clamp(dt, 1e-4, 1 / 30);
    if (!this.initialized) {
      return this.snap(targetPose);
    }

    packPose(targetPose, this.targetVal);

    // Capture exact C1 discontinuity into residual inertialization buffers
    if (this.pendingTransitionDuration > 0) {
      this.transDur = this.pendingTransitionDuration;
      this.transElapsed = 0;
      this.pendingTransitionDuration = 0;

      for (let i = 0; i < CHANNEL_COUNT; i++) {
        const diff = IS_ANGLE[i]
          ? wrapAngle(this.currentVal[i] - this.targetVal[i])
          : this.currentVal[i] - this.targetVal[i];
        this.offset[i] = diff;
        this.offsetVel[i] = MathUtils.clamp(this.currentVel[i], -12, 12);
        // Align tracked state to the incoming target so residual carries the entire blend smoothly
        this.trackedVal[i] = this.targetVal[i];
        this.trackedVel[i] = 0;
      }
    }

    // Advance critically damped tracking spring (adaptive substeps for stability up to omega=64)
    const clampedOmega = MathUtils.clamp(omega, 4, 64);
    const stiffness = clampedOmega * clampedOmega;
    const damping = 2 * clampedOmega;
    const substeps = clampedOmega > 40 ? 4 : 2;
    const subDt = safeDt / substeps;

    for (let s = 0; s < substeps; s++) {
      for (let i = 0; i < CHANNEL_COUNT; i++) {
        const err = IS_ANGLE[i]
          ? wrapAngle(this.trackedVal[i] - this.targetVal[i])
          : this.trackedVal[i] - this.targetVal[i];
        const accel = -stiffness * err - damping * this.trackedVel[i];
        this.trackedVel[i] += accel * subDt;
        this.trackedVal[i] += this.trackedVel[i] * subDt;
        if (IS_ANGLE[i]) {
          this.trackedVal[i] = wrapAngle(this.trackedVal[i]);
        }
      }
    }

    // Evaluate quintic dead-blend residual decay
    let hasResidual = false;
    let hPos = 0;
    let hVel = 0;
    if (this.transDur > 0 && this.transElapsed < this.transDur) {
      this.transElapsed = Math.min(this.transDur, this.transElapsed + safeDt);
      const t = this.transElapsed / this.transDur;
      if (t < 1) {
        hasResidual = true;
        const t2 = t * t;
        const t3 = t2 * t;
        const t4 = t3 * t;
        const t5 = t4 * t;
        const oneMinusT = 1 - t;
        // 1 - 10t^3 + 15t^4 - 6t^5: smooth C2 step from 1 -> 0
        hPos = 1 - 10 * t3 + 15 * t4 - 6 * t5;
        // dur * t * (1 - t)^3: carries outgoing velocity cleanly to 0 without pop
        hVel = this.transDur * t * oneMinusT * oneMinusT * oneMinusT;
      } else {
        this.transDur = 0;
      }
    }

    for (let i = 0; i < CHANNEL_COUNT; i++) {
      let val = this.trackedVal[i];
      if (hasResidual) {
        const velTerm = MathUtils.clamp(this.offsetVel[i] * hVel, -MAX_INERTIAL_OVERSHOOT, MAX_INERTIAL_OVERSHOOT);
        val += this.offset[i] * hPos + velTerm;
        if (IS_ANGLE[i]) {
          val = wrapAngle(val);
        }
      }
      const delta = IS_ANGLE[i]
        ? wrapAngle(val - this.currentVal[i])
        : val - this.currentVal[i];
      this.currentVel[i] = delta / safeDt;
      this.currentVal[i] = val;
      this.outVal[i] = val;
    }

    return unpackPose(this.outVal);
  }
}
