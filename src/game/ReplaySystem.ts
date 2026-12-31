import { Quaternion, Vector3 } from 'three';
import type { GripType } from '../character/GripSystem.ts';
import type { SkeletonPose } from '../character/HumanoidRig.ts';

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
  opponentVisible: boolean;
  opponentPos: Vector3;
  opponentPose: SkeletonPose;
  opponentGrip: GripType;
  opponentVel: Vector3;
  opponentMode: string;
  opponentStroking: boolean;
}

const MAX_FRAMES = 300; // 5.0s @ 60fps
const SAMPLE_INTERVAL = 1 / 60;
const PLAYBACK_SPEED = 0.45;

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

/** Ring-buffer highlight replay recorder (5s @ 60fps played back at 0.45x slow-mo). */
export class ReplaySystem {
  private readonly buffer: ReplaySnapshot[] = [];
  private active = false;
  private recordAccum = 0;
  private playbackCursor = 0;
  private ordered: ReplaySnapshot[] = [];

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
      opponentVisible: snapshot.opponentVisible,
      opponentPos: snapshot.opponentPos.clone(),
      opponentPose: clonePose(snapshot.opponentPose),
      opponentGrip: snapshot.opponentGrip,
      opponentVel: snapshot.opponentVel.clone(),
      opponentMode: snapshot.opponentMode,
      opponentStroking: snapshot.opponentStroking,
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
    this.playbackCursor = 0;
    this.active = true;
    return true;
  }

  public stop(): void {
    this.active = false;
    this.ordered = [];
    this.playbackCursor = 0;
  }

  public step(realDt: number): { frame: ReplaySnapshot; progress01: number; done: boolean } | null {
    if (!this.active || this.ordered.length === 0) return null;
    this.playbackCursor += realDt * 60 * PLAYBACK_SPEED;
    const maxIdx = this.ordered.length - 1;
    const done = this.playbackCursor >= maxIdx;
    const idx = Math.min(maxIdx, Math.max(0, Math.floor(this.playbackCursor)));
    const progress01 = maxIdx > 0 ? Math.min(1, this.playbackCursor / maxIdx) : 1;
    return { frame: this.ordered[idx], progress01, done };
  }
}
