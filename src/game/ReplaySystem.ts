import { Quaternion, Vector3 } from 'three';
import type { GripType } from '../character/GripSystem.ts';
import type { SkeletonPose } from '../character/HumanoidRig.ts';
import type { LegIKFrame } from '../character/RigAdapter.ts';

export type ReplaySpeed = 0.1 | 0.25 | 0.5;
export type ReplayFocus = 'player' | 'opponent' | 'court';
export type ReplayMode = 'manual' | 'highlight';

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
  playerRacketHeadPos?: Vector3;
  playerPhaseLabel?: string;
  opponentVisible: boolean;
  opponentPos: Vector3;
  opponentPose: SkeletonPose;
  opponentGrip: GripType;
  opponentVel: Vector3;
  opponentMode: string;
  opponentStroking: boolean;
  opponentLegIK?: LegIKFrame;
  opponentRacketHeadPos?: Vector3;
  opponentPhaseLabel?: string;
}

export interface ReplayStateInfo {
  active: boolean;
  mode: ReplayMode;
  paused: boolean;
  index: number;
  total: number;
  timeSec: number;
  totalSec: number;
  speed: ReplaySpeed;
  focus: ReplayFocus;
  highlightProgress01: number;
  highlightRemainingSec: number;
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
  private readonly seqs: number[] = [];
  private frameSeq = 0;
  private active = false;
  private mode: ReplayMode = 'manual';
  private recordAccum = 0;
  private playbackCursor = 0;
  private ordered: ReplaySnapshot[] = [];
  private speed: ReplaySpeed = 0.25;
  private paused = false;
  private focus: ReplayFocus = 'player';
  private highlightDurationSec = 2.2;
  private highlightElapsedSec = 0;
  private rallyClimaxSeq: number | null = null;
  private rallyClimaxFocus: ReplayFocus = 'player';
  private rallyClimaxPriority = 0;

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
      playerRacketHeadPos: snapshot.playerRacketHeadPos?.clone(),
      playerPhaseLabel: snapshot.playerPhaseLabel,
      opponentVisible: snapshot.opponentVisible,
      opponentPos: snapshot.opponentPos.clone(),
      opponentPose: clonePose(snapshot.opponentPose),
      opponentGrip: snapshot.opponentGrip,
      opponentVel: snapshot.opponentVel.clone(),
      opponentMode: snapshot.opponentMode,
      opponentStroking: snapshot.opponentStroking,
      opponentLegIK: cloneLegIK(snapshot.opponentLegIK),
      opponentRacketHeadPos: snapshot.opponentRacketHeadPos?.clone(),
      opponentPhaseLabel: snapshot.opponentPhaseLabel,
    };

    if (this.buffer.length >= MAX_FRAMES) {
      this.buffer.shift();
      this.seqs.shift();
    }
    this.buffer.push(copy);
    this.seqs.push(++this.frameSeq);
  }

  public resetRallyMarkers(): void {
    this.rallyClimaxSeq = null;
    this.rallyClimaxPriority = 0;
    this.rallyClimaxFocus = 'player';
  }

  public markClimax(focus: ReplayFocus, priority = 1): void {
    if (this.active || this.seqs.length === 0) return;
    if (priority >= this.rallyClimaxPriority) {
      this.rallyClimaxSeq = this.seqs[this.seqs.length - 1];
      this.rallyClimaxFocus = focus;
      this.rallyClimaxPriority = priority;
    }
  }

  public canReplay(): boolean {
    return this.buffer.length >= 20;
  }

  public isActive(): boolean {
    return this.active;
  }

  public isHighlightMode(): boolean {
    return this.active && this.mode === 'highlight';
  }

  public start(): boolean {
    if (!this.canReplay()) return false;
    this.ordered = this.buffer.slice();
    this.playbackCursor = Math.max(0, this.ordered.length - 180);
    this.speed = 0.25;
    this.paused = false;
    this.focus = 'player';
    this.mode = 'manual';
    this.highlightElapsedSec = 0;
    this.active = true;
    return true;
  }

  public startHighlight(opts?: {
    durationSec?: number;
    focus?: ReplayFocus;
    speed?: ReplaySpeed;
  }): boolean {
    if (!this.canReplay()) return false;
    this.ordered = this.buffer.slice();
    const orderedSeqs = this.seqs.slice();
    this.mode = 'highlight';
    this.highlightDurationSec = Math.max(0.4, opts?.durationSec ?? 2.2);
    this.highlightElapsedSec = 0;
    this.speed = opts?.speed ?? 0.25;
    this.paused = false;
    this.focus = opts?.focus ?? this.rallyClimaxFocus ?? 'player';

    let climaxIdx = -1;
    if (this.rallyClimaxSeq !== null) {
      climaxIdx = orderedSeqs.indexOf(this.rallyClimaxSeq);
    }
    if (climaxIdx >= 0) {
      this.playbackCursor = Math.max(0, Math.min(this.ordered.length - 14, climaxIdx - 24));
    } else {
      this.playbackCursor = Math.max(0, this.ordered.length - 76);
    }
    this.active = true;
    return true;
  }

  public promoteToManual(): void {
    if (!this.active) return;
    this.mode = 'manual';
    this.highlightElapsedSec = 0;
    this.paused = false;
  }

  public stop(): void {
    this.active = false;
    this.mode = 'manual';
    this.highlightElapsedSec = 0;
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

  public getRacketTrail(focus: ReplayFocus, maxPoints = 42): Vector3[] {
    if (!this.active || this.ordered.length === 0 || focus === 'court') return [];
    const currIdx = Math.min(this.ordered.length - 1, Math.max(0, Math.floor(this.playbackCursor)));
    const startIdx = Math.max(0, currIdx - Math.max(1, maxPoints) + 1);
    const out: Vector3[] = [];
    for (let i = startIdx; i <= currIdx; i++) {
      const f = this.ordered[i];
      const pt = focus === 'opponent' ? f.opponentRacketHeadPos : f.playerRacketHeadPos;
      if (pt) out.push(pt);
    }
    return out;
  }

  public getState(): ReplayStateInfo {
    const total = this.ordered.length;
    const maxIdx = Math.max(0, total - 1);
    const index = total > 0 ? Math.min(maxIdx, Math.max(0, Math.floor(this.playbackCursor))) : 0;
    const highlightProgress01 =
      this.mode === 'highlight'
        ? Math.min(1, this.highlightElapsedSec / Math.max(0.1, this.highlightDurationSec))
        : 0;
    const highlightRemainingSec =
      this.mode === 'highlight' ? Math.max(0, this.highlightDurationSec - this.highlightElapsedSec) : 0;
    return {
      active: this.active,
      mode: this.mode,
      paused: this.paused,
      index,
      total,
      timeSec: index / 60,
      totalSec: maxIdx / 60,
      speed: this.speed,
      focus: this.focus,
      highlightProgress01,
      highlightRemainingSec,
    };
  }

  public step(realDt: number): { frame: ReplaySnapshot; progress01: number; done: boolean } | null {
    if (!this.active || this.ordered.length === 0) return null;
    const maxIdx = this.ordered.length - 1;
    if (this.mode === 'highlight') {
      this.highlightElapsedSec += realDt;
      this.playbackCursor = Math.min(maxIdx, this.playbackCursor + realDt * 60 * this.speed);
      const idx = Math.min(maxIdx, Math.max(0, Math.floor(this.playbackCursor)));
      const progress01 = Math.min(1, this.highlightElapsedSec / Math.max(0.1, this.highlightDurationSec));
      const done = this.highlightElapsedSec >= this.highlightDurationSec;
      return { frame: this.ordered[idx], progress01, done };
    }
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
