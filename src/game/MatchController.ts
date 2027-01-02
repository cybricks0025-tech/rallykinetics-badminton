import { MathUtils, Quaternion, Scene, Vector3 } from 'three';
import { type DrillMode, type ShotType, type TimingQuality } from '../config/constants.ts';
import {
  computeEffectiveImpactRacketSpeed,
  evaluateClosestRacketContact,
  measureRacketHeadTipSpeed,
  type ContactZone,
  type RacketContactInfo,
} from '../physics/RacketContact.ts';
import { classifyArmCategory, type ArmIKTarget } from '../character/ArmIKSolver.ts';
import { DynamicPostureLayer } from '../character/DynamicPosture.ts';
import { FootworkController, type StrokeFootworkContext } from '../character/FootworkSystem.ts';
import { GripController, type GripType } from '../character/GripSystem.ts';
import { HumanoidRig, type SkeletonPose } from '../character/HumanoidRig.ts';
import type { PlayerController, ShotIntent } from '../character/PlayerController.ts';
import { PoseInertializer } from '../character/PoseInertializer.ts';
import {
  createContactShadow,
  type ContactShadowHandle,
  type ICharacterRig,
  type LegIKFrame,
} from '../character/RigAdapter.ts';
import {
  PREP_POSES,
  READY_POSE,
  SERVE_BACKSWING_POSE,
  SERVE_READY_POSE,
  STROKE_IMPACT_OFFSETS,
  STROKE_LIBRARY,
  type StrokeSpec,
  blendPoses,
  blendUpperBody,
  sampleStrokePose,
} from '../character/StrokeKinematics.ts';
import { ShuttlePhysics } from '../physics/ShuttlePhysics.ts';
import { type ShotRealismContext, solveShotVelocity } from '../physics/TrajectorySolver.ts';
import {
  AI_DIFFICULTIES,
  AI_STYLES,
  pickWeightedShot,
  type AiDifficultyId,
  type AiProfileConfig,
  type AiStyleId,
} from './AiProfiles.ts';
import {
  BwfMatchRules,
  type BwfScoreSnapshot,
  type PointResult,
  type ServeBounds,
  type Side,
} from './BwfRules.ts';
import { StaminaController, type StaminaMetrics, type StaminaSnapshot } from './StaminaSystem.ts';

export type SideSwitchReason = 'new_match' | 'new_game' | 'deciding_interval';

export interface RallyHighlightCandidate {
  winner: Side;
  rallyShots: number;
  hadSuperSmash: boolean;
  peakKmh: number;
  reason: string;
  gameEnded: boolean;
  matchEnded: boolean;
  sideSwitched: boolean;
}

export class MatchController {
  public mode: DrillMode = 'clear';
  public rallyCount = 0;
  public readonly rules = new BwfMatchRules();

  private feedTimer = 1.05;
  private preSplitFired = false;
  private driveSideToggle = 1;
  private opponentActive = false;
  private rallyPointResolved = false;
  private isServeShot = false;
  private phaseTimer = 0;
  private lastPlayerShotType: ShotType | null = null;
  private rallyHadSuperSmash = false;
  private rallyPeakKmh = 0;
  private onRallyHighlightCandidate?: (info: RallyHighlightCandidate) => void;

  private opponentRig: ICharacterRig;
  private readonly builtInOpponentRig: HumanoidRig;
  private readonly opponentGrip = new GripController();
  private readonly opponentFootwork = new FootworkController();
  private readonly opponentStamina = new StaminaController();
  private readonly opponentPosture = new DynamicPostureLayer();
  private readonly opponentInertializer = new PoseInertializer();
  private readonly opponentShadow: ContactShadowHandle;
  private readonly opponentPos = new Vector3(0, 0, -4.1);
  private readonly opponentVel = new Vector3();
  private opponentPose: SkeletonPose = READY_POSE;
  private opponentPrepPose: SkeletonPose | null = null;
  private opponentPrepBlend = 0;
  private opponentServeBlend = 0;
  private opponentRecoilAngle = 0;
  private opponentRecoilVel = 0;
  private opponentStroke: StrokeSpec | null = null;
  private opponentStrokeU = 0;
  private opponentStrokeStartU = 0.2;
  private opponentStrokeDuration = 0.6;
  private opponentImpactPending = false;
  private readonly opponentPlannedImpact = new Vector3();
  private opponentTargetShot: ShotType = 'clear';
  private opponentLegIkBlend = 1.0;
  private opponentLastLegIK: LegIKFrame | undefined = undefined;
  private aiStyle: AiStyleId = 'aggressive';
  private aiDifficulty: AiDifficultyId = 'standard';
  private opponentIsJump = false;
  private aiReactionTimer = 0;
  private aiTrackedPlayerShot = false;
  private opponentIncomingSpeedKmh = 0;
  private opponentIsBackhandOverhead = false;
  private oppCtxLowDepth = 0;
  private oppCtxWideStretch = 0;
  private readonly oppPrevHeadPos = new Vector3();
  private readonly oppPrevHeadQuat = new Quaternion();
  private readonly oppCurrHeadPos = new Vector3();
  private readonly oppCurrHeadQuat = new Quaternion();
  private readonly oppPrevShuttlePos = new Vector3();
  private oppHasPrevHead = false;
  private oppHasPrevShuttle = false;
  private oppStrokePeakRacketSpeedMs = 0;

  private readonly onToast: (title: string, sub: string, kind?: 'info' | 'in' | 'out' | 'tape') => void;
  private readonly onPlayHit: (shotType: ShotType, speedKmh?: number, contactZone?: ContactZone) => void;
  private readonly onIncomingShot?: (targetPos: Vector3) => void;
  private readonly onScoreUpdate?: (snapshot: BwfScoreSnapshot, pointResult?: PointResult) => void;
  private readonly onPositionPlayer?: (x: number, z: number, serveBounds: ServeBounds | null) => void;
  private readonly onPointSound?: (playerWon: boolean, matchEnded: boolean) => void;
  private readonly onPlayerServeState?: (isServeReady: boolean) => void;
  private readonly onOpponentContact?: (contact: RacketContactInfo) => void;
  private readonly onOpponentShotVisual?: (
    pos: Vector3,
    shotType: ShotType,
    quality: TimingQuality,
    launchVel: Vector3,
    contactZone: ContactZone
  ) => void;
  private readonly onSideSwitch?: (endsSwapped: boolean, reason: SideSwitchReason) => void;

  constructor(
    scene: Scene,
    onToast: (title: string, sub: string, kind?: 'info' | 'in' | 'out' | 'tape') => void,
    onPlayHit: (shotType: ShotType, speedKmh?: number, contactZone?: ContactZone) => void,
    onIncomingShot?: (targetPos: Vector3) => void,
    onScoreUpdate?: (snapshot: BwfScoreSnapshot, pointResult?: PointResult) => void,
    onPositionPlayer?: (x: number, z: number, serveBounds: ServeBounds | null) => void,
    onPointSound?: (playerWon: boolean, matchEnded: boolean) => void,
    onPlayerServeState?: (isServeReady: boolean) => void,
    onOpponentContact?: (contact: RacketContactInfo) => void,
    onOpponentShotVisual?: (
      pos: Vector3,
      shotType: ShotType,
      quality: TimingQuality,
      launchVel: Vector3,
      contactZone: ContactZone
    ) => void,
    onSideSwitch?: (endsSwapped: boolean, reason: SideSwitchReason) => void
  ) {
    this.builtInOpponentRig = new HumanoidRig(scene, true);
    this.opponentRig = this.builtInOpponentRig;
    this.opponentRig.root.rotation.y = Math.PI; // face +Z toward player!
    this.opponentRig.root.position.copy(this.opponentPos);
    this.opponentRig.setVisible(false);
    this.opponentShadow = createContactShadow(scene);
    this.opponentShadow.update(this.opponentPos.x, this.opponentPos.z, 0, false);
    this.onToast = onToast;
    this.onPlayHit = onPlayHit;
    this.onIncomingShot = onIncomingShot;
    this.onScoreUpdate = onScoreUpdate;
    this.onPositionPlayer = onPositionPlayer;
    this.onPointSound = onPointSound;
    this.onPlayerServeState = onPlayerServeState;
    this.onOpponentContact = onOpponentContact;
    this.onOpponentShotVisual = onOpponentShotVisual;
    this.onSideSwitch = onSideSwitch;
    this.syncOpponentEnduranceScale();
  }

  private syncOpponentEnduranceScale(): void {
    const styleScale =
      this.aiStyle === 'defensive' ? 0.78 : this.aiStyle === 'net_control' ? 0.92 : 1.04;
    const diffScale =
      this.aiDifficulty === 'pro' ? 0.85 : this.aiDifficulty === 'easy' ? 1.15 : 1.0;
    this.opponentStamina.setDrainScale(styleScale * diffScale);
  }

  public getOpponentStaminaSnapshot(): StaminaSnapshot {
    return this.opponentStamina.getSnapshot();
  }

  public getOpponentStaminaMetrics(): StaminaMetrics {
    return this.opponentStamina.getMetrics();
  }

  public setOpponentRig(rig: ICharacterRig): void {
    if (this.opponentRig === rig) return;
    if (this.opponentRig !== this.builtInOpponentRig) {
      this.opponentRig.dispose();
    } else {
      this.builtInOpponentRig.setVisible(false);
    }
    this.opponentRig = rig;
    this.opponentRig.root.rotation.y = Math.PI;
    this.opponentRig.root.position.copy(this.opponentPos);
    this.opponentRig.setVisible(this.opponentActive);
    const gripState = this.opponentGrip.update(1.0, this.opponentPose.fingerSqueeze);
    this.opponentRig.applyPose(this.opponentPose, gripState, 0.016);
  }

  public restoreBuiltInOpponentRig(): void {
    this.setOpponentRig(this.builtInOpponentRig);
  }

  public setRallyHighlightCallback(
    cb: ((info: RallyHighlightCandidate) => void) | undefined
  ): void {
    this.onRallyHighlightCandidate = cb;
  }

  public setAiStyle(style: AiStyleId): void {
    this.aiStyle = style;
    this.syncOpponentEnduranceScale();
  }

  public setAiDifficulty(difficulty: AiDifficultyId): void {
    this.aiDifficulty = difficulty;
    this.syncOpponentEnduranceScale();
  }

  public setAiProfile(style: AiStyleId, difficulty: AiDifficultyId): void {
    this.aiStyle = style;
    this.aiDifficulty = difficulty;
    this.syncOpponentEnduranceScale();
  }

  public getAiProfile(): AiProfileConfig {
    return { style: this.aiStyle, difficulty: this.aiDifficulty };
  }

  public isWaitingForPlayerServe(): boolean {
    return this.mode === 'ai' && this.rules.phase === 'player_serve';
  }

  public getOpponentPosition(): Vector3 {
    return this.opponentPos;
  }

  public getOpponentRig(): ICharacterRig {
    return this.opponentRig;
  }

  public getOpponentReplayState(): {
    visible: boolean;
    pos: Vector3;
    pose: SkeletonPose;
    grip: GripType;
    vel: Vector3;
    mode: string;
    isStroking: boolean;
    legIK: LegIKFrame | undefined;
  } {
    return {
      visible: this.opponentActive,
      pos: this.opponentPos.clone(),
      pose: this.opponentPose,
      grip: this.opponentGrip.currentGrip,
      vel: this.opponentVel.clone(),
      mode: this.opponentFootwork.mode,
      isStroking: Boolean(this.opponentStroke),
      legIK: this.opponentLastLegIK,
    };
  }

  public resetOpponentLocomotionBlend(): void {
    this.opponentRig.resetLocomotionBlend?.();
  }

  public applyOpponentReplayFrame(
    visible: boolean,
    pos: Vector3,
    pose: SkeletonPose,
    gripType: GripType,
    fingerSqueeze: number,
    replayDt = 0.016,
    mode = 'idle',
    vel?: Vector3,
    isStroking = false,
    legIK?: LegIKFrame
  ): void {
    this.opponentRig.setVisible(visible);
    this.opponentShadow.update(pos.x, pos.z, pose.hipOffsetY, visible);
    if (!visible) return;
    this.opponentRig.root.position.copy(pos);
    this.opponentGrip.setTargetGrip(gripType);
    const gripState = this.opponentGrip.update(1.0, fingerSqueeze);
    const vx = vel ? vel.x : 0;
    const vz = vel ? vel.z : 0;
    this.opponentRig.updateLocomotion?.(mode, replayDt, isStroking, vx, vz, Math.hypot(vx, vz));
    this.opponentRig.applyPose(pose, gripState, replayDt, legIK);
  }

  public setMode(mode: DrillMode, shuttle: ShuttlePhysics): void {
    this.mode = mode;
    this.rallyCount = 0;
    this.opponentActive = mode === 'ai';
    this.opponentRig.setVisible(this.opponentActive);
    this.opponentShadow.update(0, -4.1, 0, this.opponentActive);
    this.opponentPos.set(0, 0, -4.1);
    this.opponentStroke = null;
    this.opponentImpactPending = false;
    this.opponentPrepPose = null;
    this.opponentPrepBlend = 0;
    this.opponentServeBlend = 0;
    this.opponentRecoilAngle = 0;
    this.opponentRecoilVel = 0;
    this.opponentLegIkBlend = 1.0;
    this.opponentIsJump = false;
    this.aiReactionTimer = 0;
    this.aiTrackedPlayerShot = false;
    this.oppStrokePeakRacketSpeedMs = 0;
    this.opponentStamina.reset(100);
    this.opponentFootwork.reset(this.opponentPos);
    this.opponentPosture.reset();
    this.opponentPose = this.opponentInertializer.snap(READY_POSE);
    this.preSplitFired = false;
    this.rallyPointResolved = false;
    this.isServeShot = false;
    this.lastPlayerShotType = null;
    this.rallyHadSuperSmash = false;
    this.rallyPeakKmh = 0;
    shuttle.stop();

    if (mode === 'ai') {
      this.resetMatch(shuttle);
    } else {
      this.onPlayerServeState?.(false);
      this.onPositionPlayer?.(0, 4.35, null);
      this.feedTimer = 0.75;
      this.onScoreUpdate?.(this.rules.getSnapshot());
    }
  }

  public resetMatch(shuttle: ShuttlePhysics): void {
    this.rules.resetMatch('player');
    this.opponentStamina.reset(100);
    this.rallyCount = 0;
    this.rallyPointResolved = false;
    this.isServeShot = false;
    this.lastPlayerShotType = null;
    this.rallyHadSuperSmash = false;
    this.rallyPeakKmh = 0;
    this.onSideSwitch?.(false, 'new_match');
    this.prepareServePositions(shuttle);
  }

  public reServeCurrentPoint(shuttle: ShuttlePhysics): void {
    if (this.mode !== 'ai') {
      this.triggerImmediateFeed(shuttle);
      return;
    }
    if (this.rules.phase === 'match_over') {
      this.resetMatch(shuttle);
      return;
    }
    if (this.rules.phase === 'game_over') {
      this.beginNextGameWithSwitch();
    }
    this.rules.phase = this.rules.server === 'player' ? 'player_serve' : 'opponent_serve';
    this.rallyCount = 0;
    this.rules.rallyCount = 0;
    this.rallyPointResolved = false;
    this.isServeShot = false;
    this.lastPlayerShotType = null;
    this.rallyHadSuperSmash = false;
    this.rallyPeakKmh = 0;
    this.prepareServePositions(shuttle);
  }

  private beginNextGameWithSwitch(): void {
    this.rules.startNextGame();
    this.opponentStamina.restoreFullForNewGame();
    this.onSideSwitch?.(this.rules.endsSwapped, 'new_game');
    this.onToast(
      '局間換邊 · CHANGE ENDS',
      `第 ${this.rules.gameNumber} 局 · 體力完全恢復`,
      'info'
    );
  }

  public prepareServePositions(shuttle: ShuttlePhysics): void {
    const svc = this.rules.getServicePositions(this.rules.server);
    this.opponentPos.set(svc.opponentPos.x, 0, svc.opponentPos.z);
    this.opponentVel.set(0, 0, 0);
    this.opponentStroke = null;
    this.opponentImpactPending = false;
    this.opponentPrepPose = null;
    this.opponentPrepBlend = 0;
    this.opponentServeBlend = 0;
    this.opponentRecoilAngle = 0;
    this.opponentRecoilVel = 0;
    this.opponentLegIkBlend = 1.0;
    this.opponentIsJump = false;
    this.aiReactionTimer = 0;
    this.aiTrackedPlayerShot = false;
    this.oppStrokePeakRacketSpeedMs = 0;
    this.opponentStamina.recoverBetweenPoints(24);
    this.opponentFootwork.reset(this.opponentPos);
    this.opponentFootwork.snapFeetAround(this.opponentPos, -1);
    this.opponentPosture.reset();
    const isOppServe = this.rules.server === 'opponent';
    this.opponentPose = this.opponentInertializer.snap(isOppServe ? SERVE_READY_POSE : READY_POSE);
    this.opponentRig.resetLocomotionBlend?.();
    this.opponentRig.root.position.copy(this.opponentPos);
    this.opponentShadow.update(this.opponentPos.x, this.opponentPos.z, this.opponentPose.hipOffsetY, this.opponentActive);

    this.onPositionPlayer?.(svc.playerPos.x, svc.playerPos.z, svc.playerServeBounds);

    this.rules.phase = this.rules.server === 'player' ? 'player_serve' : 'opponent_serve';
    this.onPlayerServeState?.(this.rules.phase === 'player_serve');
    this.rallyPointResolved = false;
    this.isServeShot = false;
    this.lastPlayerShotType = null;
    this.rallyHadSuperSmash = false;
    this.rallyPeakKmh = 0;
    this.phaseTimer = this.rules.phase === 'opponent_serve' ? 0.95 : 0;

    shuttle.stop();
    if (this.rules.phase === 'player_serve') {
      shuttle.setHeldPose(
        new Vector3(svc.playerPos.x + 0.16, 1.02, svc.playerPos.z - 0.40),
        new Vector3(0, -0.55, -0.84)
      );
    } else {
      shuttle.setHeldPose(
        new Vector3(this.opponentPos.x - 0.16, 1.02, this.opponentPos.z + 0.40),
        new Vector3(0, -0.55, 0.84)
      );
    }
    this.onScoreUpdate?.(this.rules.getSnapshot());
  }

  public handlePlayerServe(
    intent: ShotIntent,
    aimTarget: Vector3,
    player: PlayerController,
    shuttle: ShuttlePhysics
  ): boolean {
    if (!this.isWaitingForPlayerServe()) return false;
    const box = this.rules.getServeBox('player');
    const result = player.executeServe(intent, aimTarget, shuttle, box);
    this.rules.phase = 'rally';
    this.onPlayerServeState?.(false);
    this.isServeShot = true;
    this.rallyPointResolved = false;
    this.rallyCount = 1;
    this.rules.rallyCount = 1;
    this.lastPlayerShotType = result.shotType;
    this.rallyHadSuperSmash = false;
    this.rallyPeakKmh = result.speedKmh;
    this.rules.recordShot(result.speedKmh);
    if (result.contactInfo?.zone) {
      this.rules.recordContact('player', result.contactInfo.zone, false);
    }
    this.onScoreUpdate?.(this.rules.getSnapshot());
    return true;
  }

  public triggerImmediateFeed(shuttle: ShuttlePhysics): void {
    if (this.mode === 'ai') {
      this.reServeCurrentPoint(shuttle);
      return;
    }
    this.feedTimer = 0;
    this.launchFeed(shuttle);
  }

  public notifyPlayerShot(
    speedKmh?: number,
    shotType?: ShotType,
    contactZone?: ContactZone,
    isSuperSmash = false
  ): void {
    this.isServeShot = false;
    if (shotType) this.lastPlayerShotType = shotType;
    if (isSuperSmash) this.rallyHadSuperSmash = true;
    if (speedKmh && speedKmh > this.rallyPeakKmh) this.rallyPeakKmh = speedKmh;
    this.rallyCount++;
    if (this.mode === 'ai') {
      this.rules.rallyCount = this.rallyCount;
      this.rules.recordShot(speedKmh);
      if (contactZone) {
        this.rules.recordContact('player', contactZone, isSuperSmash);
      }
      this.onScoreUpdate?.(this.rules.getSnapshot());
    }
  }

  public notifyBounce(pos: Vector3, isIn: boolean, lastHitter: string): void {
    if (this.mode !== 'ai') {
      const label = isIn ? '界內 IN' : '出界 OUT';
      const who = lastHitter === 'player' ? '我方回球' : '來球落地';
      this.onToast(label, `${who} · (${pos.x.toFixed(2)}m, ${pos.z.toFixed(2)}m)`, isIn ? 'in' : 'out');
      this.rallyCount = 0;
      this.feedTimer = 1.25;
      return;
    }

    if (this.rallyPointResolved || this.rules.phase !== 'rally') return;
    this.rallyPointResolved = true;

    const hitter: Side = lastHitter === 'player' ? 'player' : 'opponent';
    const receiver: Side = hitter === 'player' ? 'opponent' : 'player';
    let winner: Side;
    let reason: string;
    let isAce = false;
    let isServiceFault = false;

    if (hitter === 'player' && pos.z > 0) {
      winner = 'opponent';
      reason = this.isServeShot ? '發球失誤 · 未過網' : '我方失誤 · 未過網';
      isServiceFault = this.isServeShot;
    } else if (hitter === 'opponent' && pos.z < 0) {
      winner = 'player';
      reason = this.isServeShot ? '對手發球失誤 · 未過網' : '對手失誤 · 未過網';
      isServiceFault = this.isServeShot;
    } else if (this.isServeShot) {
      const serveBox = this.rules.getServeBox(hitter);
      const legal = this.rules.isLegalServeLanding(pos.x, pos.z, hitter, serveBox);
      if (legal) {
        winner = hitter;
        reason = hitter === 'player' ? '發球直接得分 ACE!' : '對手發球得分 ACE';
        isAce = true;
      } else {
        winner = receiver;
        reason = hitter === 'player' ? '發球出界 FAULT' : '對手發球失誤 FAULT';
        isServiceFault = true;
      }
    } else if (isIn) {
      winner = hitter;
      reason = hitter === 'player' ? '界內得分 IN' : '對手界內得分 IN';
    } else {
      winner = receiver;
      reason = hitter === 'player' ? '我方出界 OUT' : '對手出界 OUT';
    }

    this.applyAwardedPoint(winner, reason, {
      isAce,
      isServiceFault,
      winningShotType: hitter === 'player' ? this.lastPlayerShotType : null,
      isOpponentError: winner === 'player' && hitter === 'opponent',
    });
  }

  public notifyNetHit(lastHitter: string = 'player'): void {
    if (this.mode !== 'ai') {
      this.onToast('掛網 NET', '過網高度不足，重新發球中', 'out');
      this.rallyCount = 0;
      this.feedTimer = 1.15;
      return;
    }

    if (this.rallyPointResolved || this.rules.phase !== 'rally') return;
    this.rallyPointResolved = true;

    const hitter: Side = lastHitter === 'player' ? 'player' : 'opponent';
    const winner: Side = hitter === 'player' ? 'opponent' : 'player';
    const reason = this.isServeShot
      ? hitter === 'player'
        ? '發球掛網 FAULT'
        : '對手發球掛網 FAULT'
      : hitter === 'player'
        ? '我方掛網失分'
        : '對手掛網得分';
    this.applyAwardedPoint(winner, reason, {
      isServiceFault: this.isServeShot,
      isOpponentError: winner === 'player',
    });
  }

  private applyAwardedPoint(
    winner: Side,
    reason: string,
    opts?: {
      isAce?: boolean;
      isServiceFault?: boolean;
      winningShotType?: ShotType | null;
      isOpponentError?: boolean;
    }
  ): void {
    const preResetShots = this.rallyCount;
    const preResetSuper = this.rallyHadSuperSmash;
    const preResetPeak = this.rallyPeakKmh;
    const res = this.rules.awardPoint(winner, reason, {
      isAce: opts?.isAce,
      isServiceFault: opts?.isServiceFault,
      rallyShots: preResetShots,
      winningShotType: opts?.winningShotType,
      isOpponentError: opts?.isOpponentError,
    });
    this.onRallyHighlightCandidate?.({
      winner,
      rallyShots: preResetShots,
      hadSuperSmash: preResetSuper,
      peakKmh: preResetPeak,
      reason,
      gameEnded: res.gameEnded,
      matchEnded: res.matchEnded,
      sideSwitched: res.sideSwitched,
    });
    this.rallyCount = 0;
    this.rallyHadSuperSmash = false;
    this.rallyPeakKmh = 0;
    this.isServeShot = false;
    this.lastPlayerShotType = null;
    this.phaseTimer = res.matchEnded ? 0 : res.gameEnded ? 2.2 : res.sideSwitched ? 2.1 : 1.35;

    if (res.sideSwitched) {
      this.opponentStamina.recoverBetweenPoints(40);
      this.onSideSwitch?.(this.rules.endsSwapped, 'deciding_interval');
    }

    this.onPointSound?.(winner === 'player', res.matchEnded);
    this.onScoreUpdate?.(this.rules.getSnapshot(), res);

    const scoreText = `${this.rules.playerPoints} - ${this.rules.opponentPoints}`;
    if (res.matchEnded) {
      this.onToast(
        winner === 'player' ? '比賽勝利！VICTORY' : '比賽結束 · DEFEAT',
        `局數 ${this.rules.playerGames} - ${this.rules.opponentGames} · ${reason}`,
        winner === 'player' ? 'in' : 'out'
      );
    } else if (res.gameEnded) {
      this.onToast(
        winner === 'player' ? '拿下此局！GAME' : '對手拿下此局',
        `${scoreText} · ${reason}`,
        winner === 'player' ? 'in' : 'out'
      );
    } else if (res.sideSwitched) {
      this.onToast(
        `決勝局 11 分換邊 · ${scoreText}`,
        'CHANGE ENDS · 雙方場地對調並短暫回氣',
        'info'
      );
    } else {
      const prefix = winner === 'player' ? '我方得分' : '對手得分';
      const calloutSuffix = res.callout ? ` · ${res.callout}` : '';
      this.onToast(`${prefix} · ${scoreText}`, `${reason}${calloutSuffix}`, winner === 'player' ? 'in' : 'out');
    }
  }

  public notifyNetTape(): void {
    this.onToast('擦網滾網！', '運氣球！羽球減速彈過網帶', 'tape');
  }

  private launchOpponentServe(shuttle: ShuttlePhysics): void {
    const styleSpec = AI_STYLES[this.aiStyle];
    const diffSpec = AI_DIFFICULTIES[this.aiDifficulty];
    const box = this.rules.getServeBox('opponent');
    // Legal diagonal target inside player's service court, kept fair on Easy/Standard to avoid cheap ACE loops
    const edgeMargin = MathUtils.clamp(diffSpec.sidelineMargin * 0.65, 0.08, 0.55);
    const xInner = MathUtils.clamp(0.38 + edgeMargin * 0.25, 0.38, 0.88);
    const xOuter = MathUtils.clamp(
      this.aiDifficulty === 'pro' ? 2.28 - edgeMargin * 0.72 : 1.95 - edgeMargin * 0.65,
      xInner + 0.35,
      2.28
    );
    const xMin = box === 'right' ? xInner : -xOuter;
    const xMax = box === 'right' ? xOuter : -xInner;
    const targetX = xMin + Math.random() * (xMax - xMin);

    const serveChoice = pickWeightedShot(styleSpec.serveWeights);
    let shotType: ShotType;
    let targetZ: number;
    if (serveChoice === 'lift') {
      shotType = 'lift';
      targetZ = this.aiDifficulty === 'easy'
        ? 4.95 + Math.random() * 0.55
        : this.aiDifficulty === 'standard'
          ? 5.25 + Math.random() * 0.55
          : 5.65 + Math.random() * 0.65;
    } else if (serveChoice === 'net') {
      shotType = 'net';
      targetZ = this.aiStyle === 'net_control'
        ? 2.22 + Math.random() * 0.24
        : 2.35 + Math.random() * 0.35;
    } else {
      shotType = 'drive';
      targetZ = this.aiDifficulty === 'pro'
        ? 4.95 + Math.random() * 0.6
        : 4.45 + Math.random() * 0.6;
    }

    const leftHand = this.opponentRig.getLeftHandWorldPosition();
    const origin = new Vector3(
      MathUtils.clamp(leftHand.x, this.opponentPos.x - 0.55, this.opponentPos.x + 0.55),
      MathUtils.clamp(leftHand.y, 0.88, 1.12),
      Math.min(-1.85, Math.max(this.opponentPos.z + 0.12, leftHand.z))
    );
    const target = new Vector3(targetX, 0, targetZ);
    const spec = shotType === 'net' ? STROKE_LIBRARY.fh_net : STROKE_LIBRARY.fh_lift;
    this.opponentStroke = spec;
    this.opponentStrokeU = Math.max(0.22, spec.impactU - 0.05);
    this.opponentStrokeStartU = this.opponentStrokeU;
    this.opponentStrokeDuration = spec.duration;
    this.opponentImpactPending = false;
    this.opponentServeBlend = 0;
    this.opponentGrip.setTargetGrip('forehand_v');

    const solved = solveShotVelocity(origin, target, shotType, 'perfect', false);
    shuttle.launch(origin, solved.velocity, 'opponent', shotType);
    this.opponentRecoilVel = -MathUtils.clamp(solved.speedKmh / 160, 0.45, 2.2) * 3.8;
    this.rules.phase = 'rally';
    this.isServeShot = true;
    this.rallyPointResolved = false;
    this.rallyCount = 1;
    this.rules.rallyCount = 1;
    this.rallyHadSuperSmash = false;
    this.rallyPeakKmh = solved.speedKmh;
    this.onScoreUpdate?.(this.rules.getSnapshot());
    this.onIncomingShot?.(target);
    this.onPlayHit(shotType, solved.speedKmh);
    this.onOpponentShotVisual?.(origin, shotType, 'perfect', solved.velocity, 'sweet');
  }

  private launchFeed(shuttle: ShuttlePhysics): void {
    let origin = new Vector3(0, 1.95, -5.6);
    let target = new Vector3(0, 0, 4.9);
    let shotType: ShotType = 'clear';

    if (this.mode === 'clear') {
      const tx = (Math.random() - 0.5) * 3.0;
      const tz = 4.65 + Math.random() * 1.1;
      origin.set(tx * 0.25, 2.25, -5.2);
      target.set(tx, 0, tz);
      shotType = 'clear';
    } else if (this.mode === 'net') {
      const tx = (Math.random() - 0.5) * 2.8;
      const tz = 0.72 + Math.random() * 0.65;
      origin.set(tx * 0.35, 2.35, -3.2);
      target.set(tx, 0, tz);
      shotType = 'drop';
    } else if (this.mode === 'drive') {
      this.driveSideToggle *= -1;
      const tx = this.driveSideToggle * (0.95 + Math.random() * 0.85);
      origin.set(tx * 0.4, 1.65, -4.4);
      target.set(tx, 0, 4.4);
      shotType = 'drive';
    } else if (this.mode === 'footwork') {
      const corner = Math.floor(Math.random() * 4);
      if (corner === 0) {
        target.set(1.9, 0, 5.5);
        shotType = 'clear';
        origin.set(0, 2.25, -5.2);
      } else if (corner === 1) {
        target.set(-1.9, 0, 5.5);
        shotType = 'clear';
        origin.set(0, 2.25, -5.2);
      } else if (corner === 2) {
        target.set(1.5, 0, 0.95);
        shotType = 'drop';
        origin.set(-0.4, 2.4, -3.4);
      } else {
        target.set(-1.5, 0, 0.95);
        shotType = 'drop';
        origin.set(0.4, 2.4, -3.4);
      }
    }

    const solved = solveShotVelocity(origin, target, shotType, 'perfect', false);
    shuttle.launch(origin, solved.velocity, 'feeder', shotType);
    this.preSplitFired = false;
    this.onIncomingShot?.(target);
    this.onPlayHit(shotType);
  }

  public update(
    dt: number,
    shuttle: ShuttlePhysics,
    playerPos?: Vector3,
    playerLeftHandPos?: Vector3
  ): void {
    // Handle drill auto-feed OR official 21-point match state machine
    if (this.mode !== 'ai') {
      if (!shuttle.active) {
        this.feedTimer -= dt;
        if (!this.preSplitFired && this.feedTimer <= 0.08 && this.feedTimer > 0) {
          this.preSplitFired = true;
          this.onIncomingShot?.(new Vector3(0, 0, 3.8));
        }
        if (this.feedTimer <= 0) {
          this.launchFeed(shuttle);
        }
      }
      return;
    }

    // Match state machine
    if (this.rules.phase === 'player_serve') {
      if (playerLeftHandPos) {
        shuttle.setHeldPose(playerLeftHandPos, new Vector3(0, -0.55, -0.84));
      } else {
        const px = playerPos ? playerPos.x : 1.05;
        const pz = playerPos ? playerPos.z : 2.65;
        shuttle.setHeldPose(new Vector3(px + 0.16, 1.02, pz - 0.40), new Vector3(0, -0.55, -0.84));
      }
    } else if (this.rules.phase === 'opponent_serve') {
      const oppLeftHand = this.opponentRig.getLeftHandWorldPosition();
      shuttle.setHeldPose(oppLeftHand, new Vector3(0, -0.55, 0.84));
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        this.launchOpponentServe(shuttle);
      }
    } else if (this.rules.phase === 'point_pause') {
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        this.prepareServePositions(shuttle);
      }
    } else if (this.rules.phase === 'game_over') {
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        this.beginNextGameWithSwitch();
        this.prepareServePositions(shuttle);
      }
    }

    if (!this.opponentActive) return;

    // Articulated AI opponent tracking & rallying driven by playstyle & difficulty
    const styleSpec = AI_STYLES[this.aiStyle];
    const diffSpec = AI_DIFFICULTIES[this.aiDifficulty];
    let targetX = this.opponentPos.x;
    let targetZ = this.opponentPos.z;
    const inRally = this.rules.phase === 'rally';
    const isOppServe = this.rules.phase === 'opponent_serve';

    if (inRally) {
      targetX = 0;
      targetZ = styleSpec.homeZ;
    }

    let desiredOppPrep: SkeletonPose | null = null;
    if (inRally && shuttle.active && shuttle.lastHitter === 'player' && shuttle.velocity.z < 0) {
      if (!this.aiTrackedPlayerShot) {
        this.aiTrackedPlayerShot = true;
        this.aiReactionTimer = diffSpec.reactionDelaySec;
      }
      this.aiReactionTimer = Math.max(0, this.aiReactionTimer - dt);

      const pred = shuttle.predictTrajectory(2.0);
      if (this.aiReactionTimer <= 0) {
        targetX = MathUtils.clamp(pred.landingPos.x, -2.6, 2.6);
        targetZ = MathUtils.clamp(pred.landingPos.z, -6.2, -0.75);
      }

      if (!this.opponentStroke) {
        const isBHPrep = pred.landingPos.x > this.opponentPos.x + 0.25;
        if (pred.landingPos.z > (this.aiStyle === 'net_control' ? -2.4 : -2.25)) {
          desiredOppPrep = isBHPrep ? PREP_POSES.bh_net : PREP_POSES.fh_net;
        } else if (shuttle.position.y > 1.95 || pred.points.some((p) => p.y > 2.6)) {
          desiredOppPrep = isBHPrep ? PREP_POSES.bh_overhead : PREP_POSES.fh_overhead;
        } else {
          desiredOppPrep = isBHPrep ? PREP_POSES.bh_drive : PREP_POSES.fh_drive;
        }
        this.opponentGrip.setTargetGrip(isBHPrep ? 'backhand_thumb' : 'forehand_v');
      }

      const predShort = shuttle.predictTrajectory(0.6);
      const predPt = predShort.points[Math.min(predShort.points.length - 1, 13)] ?? shuttle.position;
      const dist = Math.hypot(predPt.x - this.opponentPos.x, predPt.z - this.opponentPos.z);
      const incomingKmh = shuttle.getSpeedKmh();
      // High-speed smashes compress AI reactive reach; difficulty, style & fatigue scale recovery envelope
      const oppStamMods = this.opponentStamina.getModifiers();
      const baseReach = incomingKmh > 250 ? 1.04 : incomingKmh > 175 ? 1.18 : 1.30;
      const aiMaxReach =
        (baseReach * diffSpec.reachScale + (incomingKmh > 175 ? styleSpec.smashReachBonus : 0)) *
        MathUtils.lerp(1.0, 0.90, oppStamMods.fatiguePressure);

      if (
        !this.opponentStroke &&
        predPt.z < -0.25 &&
        predPt.y <= 2.75 &&
        dist < aiMaxReach
      ) {
        const isBH = predPt.x > this.opponentPos.x + 0.25; // opponent faces +Z!
        const nearNetThreshold = this.aiStyle === 'net_control' ? -2.35 : -2.15;
        const nearNet = this.opponentPos.z > nearNetThreshold;
        const playerZ = playerPos ? playerPos.z : 4.2;
        let strokeId: keyof typeof STROKE_LIBRARY = 'fh_clear';
        this.opponentIsJump = false;

        if (predPt.y > 2.02 && !isBH) {
          const baseW = this.opponentPos.z > -4.95
            ? styleSpec.midOverheadWeights
            : styleSpec.rearOverheadWeights;
          const weights = { ...baseW };
          if (styleSpec.tacticalFrontBackRead) {
            if (playerZ > 4.65) weights.drop += 0.18;
            else if (playerZ < 2.65) weights.clear += 0.18;
          }
          const choice = pickWeightedShot(weights);
          if (choice === 'smash') {
            this.opponentTargetShot = 'smash';
            const canJump =
              oppStamMods.canJumpSmash &&
              diffSpec.jumpSmashAllowed &&
              this.opponentPos.z > -4.85 &&
              predPt.y >= 2.18 &&
              Math.random() < styleSpec.jumpSmashBias * diffSpec.jumpSmashScale;
            strokeId = canJump ? 'fh_jump_smash' : 'fh_smash';
            this.opponentIsJump = canJump;
          } else if (choice === 'drop') {
            strokeId = 'fh_drop';
            this.opponentTargetShot = 'drop';
          } else {
            strokeId = 'fh_clear';
            this.opponentTargetShot = 'clear';
          }
        } else if (predPt.y > 2.02 && isBH) {
          const dropChance =
            styleSpec.tacticalFrontBackRead && playerZ > 4.65
              ? Math.min(0.85, styleSpec.bhDropChance + 0.14)
              : styleSpec.bhDropChance;
          strokeId = Math.random() < dropChance ? 'bh_drop' : 'bh_clear';
          this.opponentTargetShot = strokeId === 'bh_drop' ? 'drop' : 'clear';
        } else if (nearNet) {
          const minNetHeight = this.aiStyle === 'net_control' ? 0.95 : 1.25;
          if (predPt.y > minNetHeight && Math.random() < styleSpec.forecourtNetChance) {
            strokeId = isBH ? 'bh_net' : 'fh_net';
            this.opponentTargetShot = 'net';
          } else {
            strokeId = isBH ? 'bh_lift' : 'fh_lift';
            this.opponentTargetShot = 'lift';
          }
        } else {
          if (Math.random() < styleSpec.midCourtDriveChance) {
            strokeId = isBH ? 'bh_drive' : 'fh_drive';
            this.opponentTargetShot = 'drive';
          } else if (this.aiStyle === 'net_control' && predPt.y > 1.45) {
            strokeId = isBH ? 'bh_drop' : 'fh_drop';
            this.opponentTargetShot = 'drop';
          } else {
            strokeId = isBH ? 'bh_lift' : 'fh_lift';
            this.opponentTargetShot = 'lift';
          }
        }
        const spec = STROKE_LIBRARY[strokeId];
        const off = STROKE_IMPACT_OFFSETS[strokeId];
        // Mirror player-space offset for opponent rotated 180° around Y
        targetX = MathUtils.clamp(predPt.x + off.x, -2.6, 2.6);
        targetZ = MathUtils.clamp(predPt.z + off.z, -6.2, -0.75);
        this.opponentStroke = spec;
        this.opponentStrokeU = strokeId === 'fh_jump_smash' ? Math.min(0.16, spec.prepU) : spec.prepU;
        this.opponentStrokeStartU = this.opponentStrokeU;
        this.opponentStrokeDuration = MathUtils.clamp(0.22 / Math.max(0.1, spec.impactU - this.opponentStrokeU), spec.duration * 0.65, spec.duration * 1.25);
        this.opponentPlannedImpact.copy(predPt);
        this.opponentIncomingSpeedKmh = incomingKmh;
        this.opponentIsBackhandOverhead = isBH && predPt.y > 2.02;
        this.opponentImpactPending = true;
        this.oppStrokePeakRacketSpeedMs = 0;
        this.opponentStamina.consumeBurst(
          strokeId === 'fh_jump_smash'
            ? 'jump_smash'
            : this.opponentTargetShot === 'drop' || this.opponentTargetShot === 'net'
              ? 'soft_stroke'
              : 'heavy_stroke'
        );
        this.opponentInertializer.triggerTransition(0.10);
        this.opponentGrip.setTargetGrip(spec.grip);
      }
    } else {
      this.aiTrackedPlayerShot = false;
      this.aiReactionTimer = 0;
      if (!this.opponentStroke && !isOppServe) {
        this.opponentGrip.setTargetGrip('relaxed_ready');
      }
    }

    if (desiredOppPrep) {
      this.opponentPrepPose = desiredOppPrep;
      this.opponentPrepBlend = Math.min(1, this.opponentPrepBlend + dt * 5.2);
    } else {
      this.opponentPrepBlend = Math.max(0, this.opponentPrepBlend - dt * 4.5);
    }

    // Move opponent smoothly and drive authentic directional footwork!
    const prevOppX = this.opponentPos.x;
    const prevOppZ = this.opponentPos.z;
    const oppStamNow = this.opponentStamina.getModifiers();
    const moveSpeed = inRally ? diffSpec.moveSpeed * styleSpec.speedMul * oppStamNow.speedScale : 0;
    if (moveSpeed > 0) {
      this.opponentPos.x = MathUtils.lerp(this.opponentPos.x, targetX, Math.min(1, moveSpeed * dt * 0.9));
      this.opponentPos.z = MathUtils.lerp(this.opponentPos.z, targetZ, Math.min(1, moveSpeed * dt * 0.9));
    }

    const safeDt = Math.max(1e-4, dt);
    // Transform world velocity into opponent's local frame (opponent faces +Z => rotate 180°)
    const oppLocalVx = -(this.opponentPos.x - prevOppX) / safeDt;
    const oppLocalVz = -(this.opponentPos.z - prevOppZ) / safeDt;
    this.opponentVel.set(oppLocalVx, 0, oppLocalVz);
    const oppStrokeCtx: StrokeFootworkContext | undefined = this.opponentStroke
      ? {
          strokeId: this.opponentStroke.id,
          strokeU: this.opponentStrokeU,
          impactU: this.opponentStroke.impactU,
          prepU: this.opponentStroke.prepU,
          contactWorldPos: this.opponentPlannedImpact,
          isAirborne: this.opponentStroke.id === 'fh_jump_smash',
        }
      : undefined;
    const oppFw = this.opponentFootwork.update(
      dt,
      this.opponentPos,
      oppLocalVx,
      oppLocalVz,
      Math.hypot(oppLocalVx, oppLocalVz) > 0.4,
      -1,
      oppStrokeCtx
    );

    let desiredPose: SkeletonPose = oppFw.pose;
    let shouldFireImpact = false;
    if (this.opponentStroke) {
      this.opponentServeBlend = 0;
      const spec = this.opponentStroke;
      this.opponentStrokeU += dt / Math.max(0.12, this.opponentStrokeDuration);
      if (this.opponentImpactPending && this.opponentStrokeU >= spec.impactU) {
        shouldFireImpact = true;
      }
      if (this.opponentStrokeU >= 1.0) {
        this.opponentStroke = null;
        this.opponentIsJump = false;
        this.opponentInertializer.triggerTransition(0.22);
        this.opponentLegIkBlend = 1.0;
      } else {
        desiredPose = sampleStrokePose(spec, this.opponentStrokeU);
        if (spec.id === 'fh_jump_smash') {
          this.opponentLegIkBlend = Math.max(0, this.opponentLegIkBlend - dt / 0.09);
          this.opponentFootwork.syncFeetNear(this.opponentPos, -1, dt);
        } else {
          // Keep AI feet world-locked throughout all grounded strokes
          this.opponentLegIkBlend = 1.0;
        }
      }
    } else if (isOppServe) {
      this.opponentGrip.setTargetGrip('forehand_v');
      this.opponentServeBlend = Math.min(1, this.opponentServeBlend + dt * 7.5);
      const backswingT = this.phaseTimer < 0.24 ? MathUtils.clamp(1 - this.phaseTimer / 0.24, 0, 1) : 0;
      const serveTarget = blendPoses(SERVE_READY_POSE, SERVE_BACKSWING_POSE, backswingT * backswingT);
      desiredPose = blendPoses(oppFw.pose, serveTarget, this.opponentServeBlend);
      this.opponentLegIkBlend = Math.min(1, this.opponentLegIkBlend + dt / 0.18);
    } else if (this.opponentPrepPose && this.opponentPrepBlend > 0.01) {
      this.opponentServeBlend = 0;
      desiredPose = blendUpperBody(oppFw.pose, this.opponentPrepPose, this.opponentPrepBlend);
      this.opponentLegIkBlend = Math.min(1, this.opponentLegIkBlend + dt / 0.18);
    } else {
      this.opponentServeBlend = 0;
      this.opponentLegIkBlend = Math.min(1, this.opponentLegIkBlend + dt / 0.18);
    }

    // Integrate opponent post-impact damped wrist/racket recoil spring
    const kRec = 420;
    const cRec = 2 * Math.sqrt(kRec) * 0.62;
    const recDt = Math.min(dt, 1 / 60);
    this.opponentRecoilVel += (-kRec * this.opponentRecoilAngle - cRec * this.opponentRecoilVel) * recDt;
    this.opponentRecoilAngle = MathUtils.clamp(
      this.opponentRecoilAngle + this.opponentRecoilVel * recDt,
      -0.22,
      0.14
    );
    if (Math.abs(this.opponentRecoilAngle) > 1e-4) {
      desiredPose = {
        ...desiredPose,
        rWristRot: [
          desiredPose.rWristRot[0] + this.opponentRecoilAngle,
          desiredPose.rWristRot[1],
          desiredPose.rWristRot[2],
        ],
      };
    }

    // Gentle context modulation for AI opponent low/wide saves (mirrored 180° local frame)
    let oppRawLow = 0;
    let oppRawWide = 0;
    let oppSideSign = 1;
    const oppIsOverhead = Boolean(
      this.opponentStroke &&
        (this.opponentStroke.id === 'fh_clear' ||
          this.opponentStroke.id === 'fh_smash' ||
          this.opponentStroke.id === 'fh_drop' ||
          this.opponentStroke.id === 'bh_clear' ||
          this.opponentStroke.id === 'bh_drop')
    );
    if (this.opponentStroke && this.opponentImpactPending) {
      const oppDxLocal = -(this.opponentPlannedImpact.x - this.opponentPos.x);
      oppSideSign = oppDxLocal >= 0 ? 1 : -1;
      oppRawLow = oppIsOverhead ? 0 : MathUtils.clamp((1.22 - this.opponentPlannedImpact.y) / 0.72, 0, 1);
      oppRawWide = MathUtils.clamp((Math.abs(oppDxLocal) - 0.38) / 0.68, 0, 1);
    }
    const oppCtxLerp = 1 - Math.exp(-safeDt / 0.065);
    this.oppCtxLowDepth += (oppRawLow - this.oppCtxLowDepth) * oppCtxLerp;
    this.oppCtxWideStretch += (oppRawWide - this.oppCtxWideStretch) * oppCtxLerp;
    if (this.oppCtxLowDepth > 0.01 || this.oppCtxWideStretch > 0.01) {
      desiredPose = {
        ...desiredPose,
        hipOffsetY: desiredPose.hipOffsetY - (oppIsOverhead ? 0 : 0.09 * this.oppCtxLowDepth),
        hipOffsetX: desiredPose.hipOffsetX + oppSideSign * 0.048 * this.oppCtxWideStretch,
        spineRot: [
          desiredPose.spineRot[0] - 0.12 * this.oppCtxLowDepth,
          desiredPose.spineRot[1],
          desiredPose.spineRot[2] - oppSideSign * 0.09 * this.oppCtxWideStretch,
        ],
        chestRot: [
          desiredPose.chestRot[0],
          desiredPose.chestRot[1],
          desiredPose.chestRot[2] - oppSideSign * 0.07 * this.oppCtxWideStretch,
        ],
      };
    }

    // Mirror shuttle position & velocity into opponent local -Z/+X frame for DynamicPostureLayer head/eye tracking
    const mirroredShuttle =
      !isOppServe && shuttle.active
        ? new Vector3(
            2 * this.opponentPos.x - shuttle.position.x,
            shuttle.position.y,
            2 * this.opponentPos.z - shuttle.position.z
          )
        : new Vector3(this.opponentPos.x, 1.55, this.opponentPos.z - 4.0);
    const mirroredShuttleVel =
      !isOppServe && shuttle.active
        ? new Vector3(-shuttle.velocity.x, shuttle.velocity.y, -shuttle.velocity.z)
        : null;

    desiredPose = this.opponentPosture.apply(desiredPose, {
      dt,
      playerPos: this.opponentPos,
      velocity: this.opponentVel,
      isStroking: Boolean(this.opponentStroke),
      shuttlePos: isOppServe ? null : mirroredShuttle,
      shuttleVelocity: isOppServe ? null : mirroredShuttleVel,
      isServeReady: isOppServe,
    });

    const oppLegIK = { ...oppFw.legIK, weight: this.opponentLegIkBlend };
    this.opponentLastLegIK = oppLegIK;

    this.opponentPose = this.opponentInertializer.update(desiredPose, dt, this.opponentStroke ? 32 : 18);

    // Exact analytical 2-Bone Right-Arm IK for AI opponent contact
    let oppArmIK: ArmIKTarget | undefined = undefined;
    if (this.opponentStroke && this.opponentImpactPending) {
      const impactTarget = this.opponentStroke.impactU;
      const span = Math.max(0.04, impactTarget - this.opponentStrokeStartU);
      const t = MathUtils.clamp((this.opponentStrokeU - this.opponentStrokeStartU) / span, 0, 1);
      const aimW = t * t * (3 - 2 * t);
      if (aimW > 0.05) {
        const liveTarget = shuttle.active
          ? this.opponentPlannedImpact.clone().lerp(shuttle.position, aimW)
          : this.opponentPlannedImpact.clone();
        oppArmIK = {
          contactWorldPos: liveTarget,
          weight: aimW,
          category: classifyArmCategory(this.opponentStroke.id),
          forearmTwist: this.opponentPose.rForearmTwist,
        };
      }
    }

    const gripState = this.opponentGrip.update(dt, this.opponentPose.fingerSqueeze);
    const oppSpeed = Math.hypot(oppLocalVx, oppLocalVz);
    this.opponentStamina.update(dt, oppSpeed, inRally, this.rallyCount);
    this.opponentRig.root.position.copy(this.opponentPos);
    this.opponentRig.updateLocomotion?.(
      this.opponentFootwork.mode,
      dt,
      Boolean(this.opponentStroke),
      oppLocalVx,
      oppLocalVz,
      oppSpeed
    );
    this.opponentRig.applyPose(this.opponentPose, gripState, dt, oppLegIK, oppArmIK);
    this.opponentRig.getRacketHeadWorldTransform(this.oppCurrHeadPos, this.oppCurrHeadQuat);

    if (this.opponentStroke && this.opponentImpactPending && this.oppHasPrevHead && dt > 0.0005) {
      const oppTipSpd = measureRacketHeadTipSpeed(
        this.oppPrevHeadPos,
        this.oppPrevHeadQuat,
        this.oppCurrHeadPos,
        this.oppCurrHeadQuat,
        dt
      );
      if (oppTipSpd > this.oppStrokePeakRacketSpeedMs) {
        this.oppStrokePeakRacketSpeedMs = oppTipSpd;
      }
    }

    if (shouldFireImpact && this.opponentImpactPending) {
      this.opponentImpactPending = false;
      const oppHead = this.opponentRig.getRacketHeadWorldPosition();
      if (!shuttle.active || shuttle.position.distanceTo(oppHead) > 1.15) {
        // Authentic AI whiff/miss when overwhelmed by speed or angle
        this.oppPrevHeadPos.copy(this.oppCurrHeadPos);
        this.oppPrevHeadQuat.copy(this.oppCurrHeadQuat);
        this.oppHasPrevHead = true;
        return;
      }

      const stretchDist = Math.hypot(shuttle.position.x - this.opponentPos.x, shuttle.position.z - this.opponentPos.z);
      const start = shuttle.position.clone().lerp(oppHead, 0.50);
      start.z = Math.min(-0.25, start.z);
      start.y = MathUtils.clamp(start.y, 0.45, 2.75);

      const incomingKmh = Math.max(this.opponentIncomingSpeedKmh, shuttle.getSpeedKmh());
      const stretchCap = this.aiDifficulty === 'easy' ? 0.86 : this.aiStyle === 'defensive' ? 1.04 : 0.96;
      const lateCap = this.aiDifficulty === 'easy' ? 0.68 : this.aiStyle === 'defensive' ? 0.86 : 0.78;
      let aiQuality: TimingQuality = 'perfect';
      if (stretchDist > stretchCap || start.y < 0.58 || (incomingKmh > 215 && stretchDist > 0.68)) {
        aiQuality = 'stretch';
      } else if (stretchDist > lateCap || incomingKmh > 235) {
        aiQuality = 'late';
      } else if (Math.random() < diffSpec.unforcedErrorRate) {
        aiQuality = Math.random() < 0.55 ? 'late' : 'early';
      }

      const oppPrevSample = this.oppHasPrevHead
        ? { center: this.oppPrevHeadPos, quat: this.oppPrevHeadQuat }
        : { center: this.oppCurrHeadPos, quat: this.oppCurrHeadQuat };
      const oppPrevBall = this.oppHasPrevShuttle ? this.oppPrevShuttlePos : shuttle.position;
      const oppContact = evaluateClosestRacketContact(
        oppPrevSample,
        { center: this.oppCurrHeadPos, quat: this.oppCurrHeadQuat },
        oppPrevBall,
        shuttle.position,
        dt,
        1,
        {
          quality: aiQuality,
          reachDistXZ: stretchDist,
          incomingSpeedKmh: incomingKmh,
          isBackhandOverhead: this.opponentIsBackhandOverhead,
        }
      );

      // Tactical placement governed by AI difficulty & playstyle
      const px = playerPos ? playerPos.x : 0;
      const aimAwayProb = Math.min(0.94, diffSpec.aimAwayChance + styleSpec.aimAwayBonus);
      const maxX = Math.max(1.15, 2.58 - diffSpec.sidelineMargin);
      const minCornerX = Math.max(0.65, maxX - 0.85);
      const aimAway = Math.random() < aimAwayProb;
      let aimX: number;
      if (aimAway) {
        const targetSide = px >= 0 ? -1 : 1;
        aimX = targetSide * (minCornerX + Math.random() * (maxX - minCornerX));
      } else {
        aimX = (Math.random() - 0.5) * 2 * maxX;
      }

      let aimZ: number;
      if (this.opponentTargetShot === 'net') {
        aimZ = this.aiStyle === 'net_control'
          ? 0.60 + Math.random() * 0.38
          : 0.72 + Math.random() * 0.46;
      } else if (this.opponentTargetShot === 'drop') {
        aimZ = this.aiDifficulty === 'easy'
          ? 1.55 + Math.random() * 0.70
          : this.aiStyle === 'net_control' || this.aiStyle === 'defensive'
            ? 1.05 + Math.random() * 0.70
            : 1.15 + Math.random() * 0.85;
      } else if (this.opponentTargetShot === 'smash') {
        aimZ = this.aiStyle === 'aggressive'
          ? 2.55 + Math.random() * 1.80
          : 2.90 + Math.random() * 2.05;
      } else if (this.opponentTargetShot === 'drive') {
        aimZ = 4.0 + Math.random() * 1.25;
      } else {
        // When stretched or winded, AI occasionally floats a shorter half-court chance lift for rewarding jump-smash finishes!
        const underPressure = stretchDist > 0.72 || oppStamNow.fatiguePressure > 0.14;
        const chanceProb =
          this.aiDifficulty === 'easy' ? 0.65 : this.aiDifficulty === 'standard' ? 0.45 : stretchDist > 0.88 ? 0.22 : 0;
        if (underPressure && Math.random() < chanceProb) {
          aimZ = 3.35 + Math.random() * 1.00;
        } else if (incomingKmh > 220 && this.opponentTargetShot === 'lift') {
          aimZ = 3.90 + Math.random() * 1.20;
        } else {
          aimZ = this.aiDifficulty === 'easy'
            ? 4.55 + Math.random() * 1.00
            : this.aiDifficulty === 'pro' || this.aiStyle === 'defensive'
              ? 5.45 + Math.random() * 0.83
              : 5.05 + Math.random() * 1.05;
        }
      }

      const aimVec = new Vector3(aimX, 0, aimZ);
      const oppRealism: ShotRealismContext = {
        incomingSpeedKmh: incomingKmh,
        playerSpeedMs: Math.hypot(oppLocalVx, oppLocalVz),
        isBackhandOverhead: this.opponentIsBackhandOverhead,
        reachDistXZ: stretchDist,
        contactZone: oppContact.zone,
        contactU: oppContact.u,
        contactV: oppContact.v,
        fatigue01: oppStamNow.fatiguePressure,
      };
      const isJumpSmashShot = this.opponentIsJump && this.opponentTargetShot === 'smash';
      const solved = solveShotVelocity(
        start,
        aimVec,
        this.opponentTargetShot,
        aiQuality,
        isJumpSmashShot,
        oppRealism
      );
      oppContact.racketSpeedMs = computeEffectiveImpactRacketSpeed(
        Math.max(this.oppStrokePeakRacketSpeedMs, oppContact.racketSpeedMs),
        solved.speedKmh,
        oppContact.restitution
      );
      this.opponentIsJump = false;
      shuttle.launch(start, solved.velocity, 'opponent', this.opponentTargetShot);
      this.opponentRecoilVel = -MathUtils.clamp(solved.speedKmh / 160, 0.45, 2.2) * 3.8;
      this.isServeShot = false;
      if (solved.speedKmh > this.rallyPeakKmh) this.rallyPeakKmh = solved.speedKmh;
      this.rallyCount++;
      this.rules.rallyCount = this.rallyCount;
      this.rules.recordShot(solved.speedKmh);
      this.rules.recordContact('opponent', oppContact.zone, false);
      this.onScoreUpdate?.(this.rules.getSnapshot());
      this.onIncomingShot?.(aimVec);
      this.onPlayHit(this.opponentTargetShot, solved.speedKmh, oppContact.zone);
      this.onOpponentContact?.(oppContact);
      this.onOpponentShotVisual?.(
        start,
        this.opponentTargetShot,
        aiQuality,
        solved.velocity,
        oppContact.zone
      );
    }

    this.oppPrevHeadPos.copy(this.oppCurrHeadPos);
    this.oppPrevHeadQuat.copy(this.oppCurrHeadQuat);
    this.oppHasPrevHead = true;
    if (shuttle.active) {
      this.oppPrevShuttlePos.copy(shuttle.position);
      this.oppHasPrevShuttle = true;
    } else {
      this.oppHasPrevShuttle = false;
    }

    this.opponentShadow.update(this.opponentPos.x, this.opponentPos.z, this.opponentPose.hipOffsetY, true);
  }
}
