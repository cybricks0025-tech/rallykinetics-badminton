import { MathUtils, Vector3 } from 'three';
import { type SkeletonPose } from './HumanoidRig.ts';

export interface PostureContext {
  dt: number;
  playerPos: Vector3;
  velocity: Vector3; // world m/s
  isStroking: boolean;
  shuttlePos: Vector3 | null; // null → look at the net
  shuttleVelocity?: Vector3 | null; // optional 75ms predictive gaze look-ahead
  isServeReady?: boolean;
}

const NET_LOOK = new Vector3(0, 1.55, 0);

function wrapAngle(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

/**
 * Procedural secondary motion: spring-driven lean into acceleration and braking,
 * lateral lean, head/eye shuttle tracking, and idle micro-motion.
 * Player faces -Z (forward = -Z, right = +X).
 */
export class DynamicPostureLayer {
  private prevVx = 0;
  private prevVz = 0;
  private accX = 0;
  private accZ = 0;
  private pitch = 0;
  private pitchVel = 0;
  private roll = 0;
  private rollVel = 0;
  private smoothedHipYaw = 0;
  private chestYawLag = 0;
  private chestYawLagVel = 0;
  private headYaw = 0;
  private headPitch = 0.3;
  private trackW = 0;
  private leanW = 1;
  private time = 0;
  private initialized = false;

  public reset(): void {
    this.prevVx = 0; this.prevVz = 0; this.accX = 0; this.accZ = 0;
    this.pitch = 0; this.pitchVel = 0; this.roll = 0; this.rollVel = 0;
    this.smoothedHipYaw = 0; this.chestYawLag = 0; this.chestYawLagVel = 0;
    this.headYaw = 0; this.headPitch = 0.3; this.trackW = 0; this.leanW = 1;
    this.initialized = false;
  }

  public apply(pose: SkeletonPose, ctx: PostureContext): SkeletonPose {
    const dt = MathUtils.clamp(ctx.dt, 1e-4, 1 / 30);
    this.time += dt;
    if (!this.initialized) {
      this.prevVx = ctx.velocity.x;
      this.prevVz = ctx.velocity.z;
      this.smoothedHipYaw = pose.hipsRot[1];
      this.initialized = true;
    }
    const rawAx = (ctx.velocity.x - this.prevVx) / dt;
    const rawAz = (ctx.velocity.z - this.prevVz) / dt;
    this.prevVx = ctx.velocity.x;
    this.prevVz = ctx.velocity.z;
    const accLerp = Math.min(1, dt * 12);
    this.accX += (rawAx - this.accX) * accLerp;
    this.accZ += (rawAz - this.accZ) * accLerp;

    const accFwd = -this.accZ;
    const accRight = this.accX;
    const velFwd = -ctx.velocity.z;
    const speed = Math.hypot(ctx.velocity.x, ctx.velocity.z);

    // Negative pitch = lean forward; braking (accFwd < 0) → lean back
    const pitchTarget = -MathUtils.clamp(accFwd * 0.005, -0.10, 0.14) - MathUtils.clamp(velFwd * 0.018, 0, 0.08);
    // Negative Z roll = lean toward +X (right) with athletic shoulder tilt asymmetry
    const rollTarget = -MathUtils.clamp(accRight * 0.0046 + ctx.velocity.x * 0.009, -0.11, 0.11);

    const k = 150;
    const c = 2 * Math.sqrt(k) * 0.6; // under-damped → organic inertia with slight overshoot
    this.pitchVel += ((pitchTarget - this.pitch) * k - this.pitchVel * c) * dt;
    this.pitch += this.pitchVel * dt;
    this.rollVel += ((rollTarget - this.roll) * k - this.rollVel * c) * dt;
    this.roll += this.rollVel * dt;

    this.leanW += ((ctx.isStroking ? 0.25 : 1) - this.leanW) * Math.min(1, dt * 10);
    const p = this.pitch * this.leanW;
    const r = this.roll * this.leanW;

    // Hips-lead / chest-follows thoracic yaw lag spring
    const hipYawDelta = wrapAngle(pose.hipsRot[1] - this.smoothedHipYaw);
    this.smoothedHipYaw += hipYawDelta * Math.min(1, dt * 8.5);
    const targetChestLag = MathUtils.clamp(-hipYawDelta * 0.55, -0.24, 0.24);
    const kYaw = 130;
    const cYaw = 2 * Math.sqrt(kYaw) * 0.65;
    this.chestYawLagVel += ((targetChestLag - this.chestYawLag) * kYaw - this.chestYawLagVel * cYaw) * dt;
    this.chestYawLag += this.chestYawLagVel * dt;
    const yawLag = MathUtils.clamp(this.chestYawLag * this.leanW, -0.24, 0.24);

    const out: SkeletonPose = {
      ...pose,
      hipsRot: [pose.hipsRot[0] + p * 0.45, pose.hipsRot[1], pose.hipsRot[2]],
      spineRot: [pose.spineRot[0] + p * 0.35, pose.spineRot[1] + yawLag * 0.45, pose.spineRot[2] + r * 0.55],
      chestRot: [pose.chestRot[0] + p * 0.2, pose.chestRot[1] + yawLag * 0.55, pose.chestRot[2] + r * 0.52],
      headRot: [pose.headRot[0] - p * 0.85, pose.headRot[1] - yawLag * 0.5, pose.headRot[2] - r * 0.9],
    };

    // Idle micro-motion (weight sway, athletic knee/hip spring bounce, breathing, racket & guard-hand readiness)
    const rawIdleW = ctx.isStroking ? 0 : MathUtils.clamp(1 - speed / 0.6, 0, 1);
    const idleW = ctx.isServeReady ? rawIdleW * 0.30 : rawIdleW;
    if (idleW > 0) {
      const t = this.time;
      out.hipOffsetX = out.hipOffsetX + Math.sin(t * Math.PI * 2 * 0.32) * 0.012 * idleW;
      out.hipOffsetY = out.hipOffsetY + Math.sin(t * Math.PI * 2 * 0.65) * 0.006 * idleW;
      out.chestRot = [out.chestRot[0] + Math.sin(t * Math.PI * 2 * 0.26) * 0.015 * idleW, out.chestRot[1], out.chestRot[2]];
      out.rShoulderRot = [out.rShoulderRot[0] + Math.sin(t * Math.PI * 2 * 0.5 + 1.1) * 0.025 * idleW, out.rShoulderRot[1], out.rShoulderRot[2]];
      out.rElbowFlex = out.rElbowFlex + Math.sin(t * Math.PI * 2 * 0.5 + 0.6) * 0.022 * idleW;
      out.rWristRot = [out.rWristRot[0] + Math.sin(t * Math.PI * 2 * 0.5 + 1.4) * 0.025 * idleW, out.rWristRot[1], out.rWristRot[2]];
      out.lShoulderRot = [out.lShoulderRot[0] + Math.sin(t * Math.PI * 2 * 0.5 + 2.3) * 0.02 * idleW, out.lShoulderRot[1], out.lShoulderRot[2]];
      out.lElbowFlex = out.lElbowFlex + Math.sin(t * Math.PI * 2 * 0.5 + 2.0) * 0.02 * idleW;
    }

    // Persistent predictive head/eye tracking of the shuttle (stays active through swings!)
    const targetTrackW = ctx.isServeReady ? 0.25 : ctx.isStroking ? 0.62 : 0.88;
    this.trackW += (targetTrackW - this.trackW) * (1 - Math.exp(-dt / 0.11));
    if (this.trackW > 0.01) {
      const baseTgt = ctx.shuttlePos ?? NET_LOOK;
      let tx = baseTgt.x;
      let ty = baseTgt.y;
      let tz = baseTgt.z;
      if (ctx.shuttlePos && ctx.shuttleVelocity) {
        tx += ctx.shuttleVelocity.x * 0.075;
        ty = Math.max(0.15, ty + ctx.shuttleVelocity.y * 0.075);
        tz += ctx.shuttleVelocity.z * 0.075;
      }
      const dx = tx - ctx.playerPos.x;
      const dz = tz - ctx.playerPos.z;
      const horiz = Math.max(0.3, Math.hypot(dx, dz));
      const worldYaw = Math.atan2(-dx, -dz); // + = shuttle to the left
      const bodyYaw = out.hipsRot[1] + out.spineRot[1] + out.chestRot[1];
      const desiredYaw = MathUtils.clamp(wrapAngle(worldYaw - bodyYaw), -1.18, 1.18);
      const lookUp = Math.atan2(ty - 1.62, horiz);
      const torsoPitch = out.hipsRot[0] + out.spineRot[0] + out.chestRot[0];
      const desiredPitch = MathUtils.clamp(lookUp - torsoPitch, -0.48, 0.95);
      const hl = 1 - Math.exp(-dt / 0.085);
      this.headYaw += (desiredYaw - this.headYaw) * hl;
      this.headPitch += (desiredPitch - this.headPitch) * hl;
      out.headRot = [
        MathUtils.lerp(out.headRot[0], this.headPitch, this.trackW),
        MathUtils.lerp(out.headRot[1], this.headYaw, this.trackW),
        out.headRot[2],
      ];
    }
    return out;
  }
}
