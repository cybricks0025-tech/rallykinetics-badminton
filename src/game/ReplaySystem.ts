import { Quaternion, Vector3 } from 'three';
import type { GripType } from '../character/GripSystem.ts';
import type { SkeletonPose } from '../character/HumanoidRig.ts';
import type { LegIKFrame } from '../character/RigAdapter.ts';

export type ReplaySpeed = 0.1 | 0.25 | 0.5;
export type ReplayFocus = 'player' | 'opponent' | 'court';

export interface ReplaySnapshot {
  shuttlePos: Vector3;
  shuttleQuat: Quaternion;
  shuttleActive: boolean;
  shuttleSpeedKmh: number;
  playerPos: Vector3;
  playerPose: SkeletonPose;
  playerGrip: GripType;
  playerVel: Vector3;
  playerMode: string;
  playerStroking: boolean;
  playerLegIK?: LegIKFrame;
  opponentVisible: boolean;
  opponentPos: Vector3;
  opponentPose: SkeletonPose;
  opponentGrip: GripType;
  opponentVel: Vector3;
  opponentMode: string;
  opponentStroking: boolean;
  opponentLegIK?: LegIKFrame;
}

export interface ReplayStateInfo {
  active: boolean;
  paused: boolean;
  index: number;
  total: number;
  timeSec: number;
  totalSec: number;
  speed: ReplaySpeed;
  focus: ReplayFocus;
}

const MAX_FRAMES = 600; // 10.0s @ 60fps
const SAMPLE_INTERVAL = 1 / 60;

function clonePose(p: SkeletonPose): SkeletonPose {
  return {
    ...p,
    hipsRot: [p.hipsRot[0], p.hipsRot[1], p.hipsRot[2]],
    spineRot: [p.spineRot[0], p.spineRot[1], p.spineRot[2]],
    chestRot: [p.chestRot[0], p.chestRot[1], p.chestRot[2]],
    headRot: [p.headRot[0], p.headRot[1], p.headRot[2]],
    rShoulderRot: [p.rShoulderRot[0], p.rShoulderRot[1], p.rShoulderRot[2]],
    rWristRot: [p.rWristRot[0], p.rWristRot[1], p.rWristRot[2]],
    lShoulderRot: [p.lShoulderRot[0], p.lShoulderRot[1], p.lShoulderRot[2]],
    lWristRot: [p.lWristRot[0], p.lWristRot[1], p.lWristRot[2]],
    rHipRot: [p.rHipRot[0], p.rHipRot[1], p.rHipRot[2]],
    lHipRot: [p.lHipRot[0], p.lHipRot[1], p.lHipRot[2]],
  };
}

function cloneLegIK(ik?: LegIKFrame): LegIKFrame | undefined {
  if (!ik) return undefined;
  return {
    weight: ik.weight,
    left: {
      worldPos: ik.left.worldPos.clone(),
      footYaw: ik.left.footYaw,
      footPitch: ik.left.footPitch,
      kneeOutBias: ik.left.kneeOutBias,
    },
    right: {
      worldPos: ik.right.worldPos.clone(),
      footYaw: ik.right.footYaw,
      footPitch: ik.right.footPitch,
      kneeOutBias: ik.right.kneeOutBias,
    },
  };
}

/** Ring-buffer 360° slow-mo & frame-stepping highlight replay recorder (10s @ 60fps). */
export class ReplaySystem {
  private readonly buffer: ReplaySnapshot[] = [];
  private active = false;
  private recordAccum = 0;
  private playbackCursor = 0;
  private ordered: ReplaySnapshot[] = [];
  private speed: ReplaySpeed = 0.25;
  private paused = false;
  private focus: ReplayFocus = 'player';

  public record(dt: number, snapshot: ReplaySnapshot): void {
    if (this.active) return;
    this.recordAccum += dt;
    if (this.recordAccum < SAMPLE_INTERVAL) return;
    this.recordAccum %= SAMPLE_INTERVAL;

    const copy: ReplaySnapshot = {
      shuttlePos: snapshot.shuttlePos.clone(),
      shuttleQuat: snapshot.shuttleQuat.clone(),
      shuttleActive: snapshot.shuttleActive,
      shuttleSpeedKmh: snapshot.shuttleSpeedKmh,
      playerPos: snapshot.playerPos.clone(),
      playerPose: clonePose(snapshot.playerPose),
      playerGrip: snapshot.playerGrip,
      playerVel: snapshot.playerVel.clone(),
      playerMode: snapshot.playerMode,
      playerStroking: snapshot.playerStroking,
      playerLegIK: cloneLegIK(snapshot.playerLegIK),
      opponentVisible: snapshot.opponentVisible,
      opponentPos: snapshot.opponentPos.clone(),
      opponentPose: clonePose(snapshot.opponentPose),
      opponentGrip: snapshot.opponentGrip,
      opponentVel: snapshot.opponentVel.clone(),
      opponentMode: snapshot.opponentMode,
      opponentStroking: snapshot.opponentStroking,
      opponentLegIK: cloneLegIK(snapshot.opponentLegIK),
    };

    if (this.buffer.length >= MAX_FRAMES) {
      this.buffer.shift();
    }
    this.buffer.push(copy);
  }

  public canReplay(): boolean {
    return this.buffer.length >= 20;
  }

  public isActive(): boolean {
    return this.active;
  }

  public start(): boolean {
    if (!this.canReplay()) return false;
    this.ordered = this.buffer.slice();
    this.playbackCursor = Math.max(0, this.ordered.length - 180);
    this.speed = 0.25;
    this.paused = false;
    this.focus = 'player';
    this.active = true;
    return true;
  }

  public stop(): void {
    this.active = false;
    this.ordered = [];
    this.playbackCursor = 0;
    this.paused = false;
  }

  public cycleSpeed(): ReplaySpeed {
    this.speed = this.speed === 0.25 ? 0.5 : this.speed === 0.5 ? 0.1 : 0.25;
    return this.speed;
  }

  public cycleFocus(): ReplayFocus {
    this.focus =
      this.focus === 'player' ? 'opponent' : this.focus === 'opponent' ? 'court' : 'player';
    return this.focus;
  }

  public togglePause(): boolean {
    if (!this.active || this.ordered.length === 0) return false;
    const maxIdx = this.ordered.length - 1;
    if (this.paused && this.playbackCursor >= maxIdx) {
      this.playbackCursor = 0;
    }
    this.paused = !this.paused;
    return this.paused;
  }

  public setPaused(p: boolean): void {
    this.paused = p;
  }

  public stepFrame(delta: number): ReplaySnapshot | null {
    if (!this.active || this.ordered.length === 0) return null;
    this.paused = true;
    const maxIdx = this.ordered.length - 1;
    this.playbackCursor = Math.min(maxIdx, Math.max(0, Math.round(this.playbackCursor) + delta));
    return this.ordered[this.playbackCursor];
  }

  public seekTo(index: number): ReplaySnapshot | null {
    if (!this.active || this.ordered.length === 0) return null;
    this.paused = true;
    const maxIdx = this.ordered.length - 1;
    this.playbackCursor = Math.min(maxIdx, Math.max(0, Math.round(index)));
    return this.ordered[this.playbackCursor];
  }

  public getCurrentFrame(): ReplaySnapshot | null {
    if (!this.active || this.ordered.length === 0) return null;
    const idx = Math.min(this.ordered.length - 1, Math.max(0, Math.floor(this.playbackCursor)));
    return this.ordered[idx];
  }

  public getState(): ReplayStateInfo {
    const total = this.ordered.length;
    const maxIdx = Math.max(0, total - 1);
    const index = total > 0 ? Math.min(maxIdx, Math.max(0, Math.floor(this.playbackCursor))) : 0;
    return {
      active: this.active,
      paused: this.paused,
      index,
      total,
      timeSec: index / 60,
      totalSec: maxIdx / 60,
      speed: this.speed,
      focus: this.focus,
    };
  }

  public step(realDt: number): { frame: ReplaySnapshot; progress01: number; done: boolean } | null {
    if (!this.active || this.ordered.length === 0) return null;
    const maxIdx = this.ordered.length - 1;
    if (!this.paused) {
      this.playbackCursor += realDt * 60 * this.speed;
      if (this.playbackCursor >= maxIdx) {
        this.playbackCursor = maxIdx;
        this.paused = true;
      }
    }
    const idx = Math.min(maxIdx, Math.max(0, Math.floor(this.playbackCursor)));
    const progress01 = maxIdx > 0 ? Math.min(1, this.playbackCursor / maxIdx) : 1;
    return { frame: this.ordered[idx], progress01, done: idx >= maxIdx };
  }
}
