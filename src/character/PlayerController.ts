import { MathUtils, Quaternion, Scene, Vector3 } from 'three';
import {
  COURT,
  PLAYER,
  SHOT_PROFILES,
  type ShotType,
  TIMING_LABELS,
  type TimingQuality,
} from '../config/constants.ts';
import {
  computeEffectiveImpactRacketSpeed,
  evaluateClosestRacketContact,
  measureRacketHeadTipSpeed,
  sweepRacketContact,
  type RacketContactInfo,
} from '../physics/RacketContact.ts';
import { ShuttlePhysics } from '../physics/ShuttlePhysics.ts';
import { type ShotRealismContext, solveShotVelocity } from '../physics/TrajectorySolver.ts';
import { classifyArmCategory, type ArmIKTarget } from './ArmIKSolver.ts';
import { getCourtZoneLabel } from './BiomechanicsOverlay.ts';
import {
  FootworkController,
  type FootworkPreviewKind,
  type StrokeFootworkContext,
} from './FootworkSystem.ts';
import { DynamicPostureLayer } from './DynamicPosture.ts';
import { GlbHumanoidRig } from './GlbHumanoidRig.ts';
import { GripController, type GripInfo, type GripType } from './GripSystem.ts';
import { HumanoidRig, type SkeletonPose } from './HumanoidRig.ts';
import { PoseInertializer } from './PoseInertializer.ts';
import {
  createContactShadow,
  type ContactShadowHandle,
  type ICharacterRig,
  type LegIKFrame,
  type LocomotionMocapBinding,
  type LocomotionSlot,
  type MocapBinding,
  type RecordedPoseClip,
} from './RigAdapter.ts';
import { sampleRecordedPoseClip } from './VideoPoseTracker.ts';
import type { ServeBounds, ServeBox } from '../game/BwfRules.ts';
import {
  PLAYER_ARCHETYPES,
  type PlayerArchetypeId,
  type PlayerArchetypeSpec,
} from '../game/PlayerArchetypes.ts';
import { StaminaController } from '../game/StaminaSystem.ts';
import {
  PREP_POSES,
  READY_POSE,
  SERVE_READY_POSE,
  STROKE_IMPACT_OFFSETS,
  STROKE_LIBRARY,
  type StrokeId,
  type StrokeSpec,
  blendPoses,
  blendUpperBody,
  getStrokePhaseLabel,
  sampleStrokePose,
} from './StrokeKinematics.ts';

export type ShotIntent = 'clear_lift' | 'smash_drive' | 'drop_net' | 'smart_hit';

export type FootworkAssistMode = 'off' | 'smart' | 'auto_move';

export type ShotContextMode = 'idle' | 'smash_chance' | 'drive_chance' | 'net_chance' | 'defense';

export interface ShotContextReadout {
  mode: ShotContextMode;
  charging: boolean;
  chargeIntent: ShotIntent | null;
  charge01: number;
  inSweetWindow: boolean;
  timingProgress01: number;
  timingDeltaSec: number | null;
  sweetSpotState: 'off' | 'approaching' | 'sweet_spot' | 'super_smash' | 'late';
  isStroking: boolean;
  phaseLabel: string;
  courtZone: string;
}

export interface SweetSpotReadout {
  active: boolean;
  landingPos: Vector3;
  isInBounds: boolean;
  /** 0 = far away, 1 = exact optimal sweet-spot strike moment, >1 = passing/late */
  ringProgress: number;
  /** Signed seconds: >0 early, 0 = dead-center sweet spot, <0 late */
  timingDeltaSec: number;
  state: 'approaching' | 'sweet_spot' | 'super_smash' | 'late';
  optimalPoint: Vector3;
}

export interface PlayerShotResult {
  strokeLabel: string;
  shotType: ShotType;
  gripInfo: GripInfo;
  speedKmh: number;
  quality: TimingQuality;
  qualityLabel: string;
  netClearance: number;
  contactPos: Vector3;
  launchVel: Vector3;
  isJump: boolean;
  isSuperSmash: boolean;
  contactInfo?: RacketContactInfo;
}

export class PlayerController {
  public rig: ICharacterRig;
  private readonly builtInRig: HumanoidRig;
  public readonly grip = new GripController();
  public readonly footwork = new FootworkController();
  public readonly stamina = new StaminaController();
  private readonly posture = new DynamicPostureLayer();
  private readonly inertializer = new PoseInertializer();
  private readonly contactShadow: ContactShadowHandle;
  public readonly mocapBindings = new Map<StrokeId, MocapBinding>();
  public readonly locomotionBindings = new Map<LocomotionSlot, LocomotionMocapBinding>();
  public readonly videoClips = new Map<string, RecordedPoseClip>();
  public readonly position = new Vector3(PLAYER.READY_HOME_X, 0, PLAYER.READY_HOME_Z);
  public readonly velocity = new Vector3(0, 0, 0);

  private activeStroke: StrokeSpec | null = null;
  private strokeU = 0;
  private activeStrokeDuration = 0.6;
  private activeStrokeStartU = 0.2;
  private readonly plannedImpactTarget = new Vector3();
  private hasPlannedImpact = false;
  private activeMocapDuration: number | null = null;
  private activeMocapImpactU: number | null = null;
  private activeVideoClip: RecordedPoseClip | null = null;
  private lastLegIK: LegIKFrame | undefined = undefined;
  private legIkBlend = 1.0;
  private impactPending = false;
  private whooshPending = false;
  private pendingIntent: ShotIntent = 'clear_lift';
  private pendingAim = new Vector3(0, 0, -5.2);
  private pendingShotType: ShotType = 'clear';
  private pendingQuality: TimingQuality = 'perfect';
  private pendingIsJump = false;
  private pendingIsSuperSmash = false;
  private pendingTimingOffsetSec = 0;
  private pendingIncomingSpeedKmh = 0;
  private pendingPlayerSpeedMs = 0;
  private pendingReachDistXZ = 0;
  private pendingIsBackhandOverhead = false;
  private sweetSpotEnabled = true;
  private assistMode: FootworkAssistMode = 'smart';
  private chargeIntent: ShotIntent | null = null;
  private chargeSec = 0;
  private guideStepSpeed = 5.4;

  // RallyKinetics state: intercept guidance, diving saves & off-balance recovery
  private lastFootworkMode = 'idle';
  private guideActive = false;
  private readonly guideTarget = new Vector3();
  private readonly diveSlideVel = new Vector3();
  private isDiving = false;
  private diveSlideScuffPending = false;
  private recoveryTimer = 0;
  private serveBounds: ServeBounds | null = null;
  private isServeReady = false;
  private serveBlend = 0;

  // Post-impact damped wrist/racket recoil spring + torsional frame-mishit twist spring
  private recoilAngle = 0;
  private recoilVel = 0;
  private torsionRecoilAngle = 0;
  private torsionRecoilVel = 0;

  // Context-driven continuous body modulation (low lunge, wide stretch, arrival urgency)
  private ctxLowDepth = 0;
  private ctxWideStretch = 0;
  private ctxUrgency = 0;

  // Swept 3D racket-plane contact tracking + peak head speed during swing
  private readonly prevHeadPos = new Vector3();
  private readonly prevHeadQuat = new Quaternion();
  private readonly currHeadPos = new Vector3();
  private readonly currHeadQuat = new Quaternion();
  private readonly prevShuttlePos = new Vector3();
  private hasPrevHead = false;
  private hasPrevShuttle = false;
  private strokePeakRacketSpeedMs = 0;
  private rallyActive = true;
  private rallyShotCount = 0;
  private archetype: PlayerArchetypeSpec | null = null;

  private squeakCooldown = 0;
  private currentPrepPose: SkeletonPose | null = null;
  private prepBlend = 0;
  private currentPose: SkeletonPose = READY_POSE;

  private readonly onShotFired: (result: PlayerShotResult) => void;
  private readonly onShoeSqueak: () => void;
  private readonly onSwingWhoosh?: (shotType: ShotType) => void;
  private readonly onSwingMiss?: (reason: string) => void;

  constructor(
    scene: Scene,
    onShotFired: (result: PlayerShotResult) => void,
    onShoeSqueak: () => void,
    onSwingWhoosh?: (shotType: ShotType) => void,
    onSwingMiss?: (reason: string) => void
  ) {
    this.builtInRig = new HumanoidRig(scene, false);
    this.rig = this.builtInRig;
    this.rig.root.position.copy(this.position);
    this.contactShadow = createContactShadow(scene);
    this.contactShadow.update(this.position.x, this.position.z, this.currentPose.hipOffsetY, true);
    this.onShotFired = onShotFired;
    this.onShoeSqueak = onShoeSqueak;
    this.onSwingWhoosh = onSwingWhoosh;
    this.onSwingMiss = onSwingMiss;
  }

  public setRig(newRig: ICharacterRig): void {
    if (this.rig === newRig) return;
    if (this.rig !== this.builtInRig) {
      this.rig.dispose();
    } else {
      this.builtInRig.setVisible(false);
    }
    this.rig = newRig;
    this.rig.setVisible(true);
    this.rig.root.position.copy(this.position);
    if (this.rig instanceof GlbHumanoidRig) {
      for (const b of this.locomotionBindings.values()) {
        this.rig.bindLocomotionClip(b.slot, b.clipName, b.speedScale);
      }
    }
    if (this.archetype) {
      this.rig.setAppearance?.(this.archetype.appearance);
    }
    const gripState = this.grip.update(1.0, this.currentPose.fingerSqueeze);
    this.rig.applyPose(this.currentPose, gripState, 0.016);
  }

  public setArchetype(id: PlayerArchetypeId): void {
    const spec = PLAYER_ARCHETYPES[id];
    this.archetype = spec;
    this.stamina.setDrainScale(spec.staminaDrainScale);
    this.rig.setAppearance?.(spec.appearance);
  }

  public getArchetype(): PlayerArchetypeSpec | null {
    return this.archetype;
  }

  public restoreBuiltInRig(): void {
    this.setRig(this.builtInRig);
  }

  public isUsingGlbRig(): boolean {
    return this.rig instanceof GlbHumanoidRig;
  }

  public bindMocapClip(binding: MocapBinding): void {
    this.mocapBindings.set(binding.strokeId, binding);
  }

  public clearMocapBindings(): void {
    this.mocapBindings.clear();
  }

  public getMocapBindings(): MocapBinding[] {
    return Array.from(this.mocapBindings.values());
  }

  public bindLocomotionClip(slot: LocomotionSlot, clipName: string, speedScale = 1.0): boolean {
    if (this.rig instanceof GlbHumanoidRig) {
      if (!this.rig.bindLocomotionClip(slot, clipName, speedScale)) return false;
      this.locomotionBindings.set(slot, { slot, clipName, speedScale: Math.max(0.2, speedScale) });
      return true;
    }
    return false;
  }

  public clearLocomotionBindings(): void {
    this.locomotionBindings.clear();
    if (this.rig instanceof GlbHumanoidRig) {
      this.rig.clearLocomotionBindings();
    }
  }

  public getLocomotionBindings(): LocomotionMocapBinding[] {
    if (this.rig instanceof GlbHumanoidRig) {
      return this.rig.getLocomotionBindings();
    }
    return Array.from(this.locomotionBindings.values());
  }

  public addVideoClip(clip: RecordedPoseClip): void {
    this.videoClips.set(clip.name, clip);
  }

  public getVideoClipNames(): string[] {
    return Array.from(this.videoClips.keys());
  }

  public getAllAvailableClipNames(): string[] {
    const glbNames = this.rig instanceof GlbHumanoidRig ? this.rig.getClipNames() : [];
    return [...this.getVideoClipNames(), ...glbNames];
  }

  public previewMocapClip(clipName: string, u01: number): boolean {
    const vClip = this.videoClips.get(clipName);
    if (vClip) {
      this.activeStroke = null;
      this.impactPending = false;
      this.lastLegIK = undefined;
      this.rig.resetLocomotionBlend?.();
      this.currentPose = this.inertializer.snap(sampleRecordedPoseClip(vClip, u01));
      const gripState = this.grip.update(1.0, this.currentPose.fingerSqueeze);
      this.rig.root.position.copy(this.position);
      this.rig.applyPose(this.currentPose, gripState, 0.016, undefined);
      this.contactShadow.update(this.position.x, this.position.z, this.currentPose.hipOffsetY, true);
      return true;
    }
    if (!(this.rig instanceof GlbHumanoidRig)) return false;
    this.activeStroke = null;
    this.impactPending = false;
    return this.rig.sampleClipAt(clipName, u01);
  }

  public getCurrentPose(): SkeletonPose {
    return this.currentPose;
  }

  public getLastLegIK(): LegIKFrame | undefined {
    return this.lastLegIK;
  }

  public setDebugPose(strokeId: StrokeId | 'ready', u: number, gripOverride?: GripType): void {
    this.activeStroke = null;
    this.impactPending = false;
    this.prepBlend = 0;
    this.footwork.reset(this.position);
    this.rig.resetLocomotionBlend?.();
    if (strokeId === 'ready') {
      const readyFw = this.footwork.samplePreview('split', 0.99, this.position);
      this.currentPose = READY_POSE;
      this.lastLegIK = readyFw.legIK;
      this.grip.manualOverrideGrip = gripOverride ?? null;
      this.grip.setTargetGrip(gripOverride ?? 'relaxed_ready');
    } else {
      const spec = STROKE_LIBRARY[strokeId];
      this.currentPose = sampleStrokePose(spec, u);
      this.lastLegIK = undefined;
      const targetGrip = gripOverride ?? spec.grip;
      this.grip.manualOverrideGrip = targetGrip;
      this.grip.setTargetGrip(targetGrip);
    }
    this.currentPose = this.inertializer.snap(this.currentPose);
    const gripState = this.grip.update(1.0, this.currentPose.fingerSqueeze);
    this.rig.root.position.copy(this.position);
    this.rig.applyPose(this.currentPose, gripState, 0.016, this.lastLegIK);
    const isLowDive = this.currentPose.hipOffsetY < -0.35;
    this.contactShadow.update(
      this.position.x + (isLowDive ? this.currentPose.hipOffsetX : 0),
      this.position.z + (isLowDive ? this.currentPose.hipOffsetZ : 0),
      this.currentPose.hipOffsetY,
      true,
      isLowDive ? 1.55 : 1.0
    );
  }

  public setDebugFootwork(kind: FootworkPreviewKind, u: number): void {
    this.activeStroke = null;
    this.impactPending = false;
    this.prepBlend = 0;
    this.rig.resetLocomotionBlend?.();
    const fw = this.footwork.samplePreview(kind, u, this.position);
    this.currentPose = this.inertializer.snap(fw.pose);
    this.lastLegIK = fw.legIK;
    this.grip.manualOverrideGrip = null;
    this.grip.setTargetGrip('relaxed_ready');
    const gripState = this.grip.update(1.0, this.currentPose.fingerSqueeze);
    this.rig.root.position.copy(this.position);
    this.rig.applyPose(this.currentPose, gripState, 0.016, this.lastLegIK);
    this.contactShadow.update(this.position.x, this.position.z, this.currentPose.hipOffsetY, true);
  }

  public triggerDebugDive(side: 'fh' | 'bh'): void {
    const strokeId: StrokeId = side === 'fh' ? 'fh_dive_save' : 'bh_dive_save';
    const spec = STROKE_LIBRARY[strokeId];
    this.activeStroke = spec;
    this.strokeU = 0;
    this.activeStrokeStartU = 0;
    this.activeStrokeDuration = spec.duration;
    this.impactPending = false;
    this.whooshPending = true;
    this.isDiving = true;
    this.diveSlideScuffPending = true;
    this.guideActive = false;
    this.pendingShotType = 'lift';
    this.pendingQuality = 'stretch';
    this.pendingIsJump = false;
    this.diveSlideVel.set(side === 'fh' ? 4.4 : -4.4, 0, -0.6);
    this.inertializer.triggerTransition(0.10);
    this.grip.setTargetGrip(spec.grip);
    this.onShoeSqueak();
  }

  public getReplayState(): {
    pos: Vector3;
    pose: SkeletonPose;
    grip: GripType;
    vel: Vector3;
    mode: string;
    isStroking: boolean;
    legIK: LegIKFrame | undefined;
  } {
    return {
      pos: this.position,
      pose: this.currentPose,
      grip: this.grip.currentGrip,
      vel: this.velocity,
      mode: this.footwork.mode,
      isStroking: Boolean(this.activeStroke),
      legIK: this.lastLegIK,
    };
  }

  public applyReplayFrame(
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
    this.rig.root.position.copy(pos);
    this.grip.setTargetGrip(gripType);
    const gripState = this.grip.update(1.0, fingerSqueeze);
    const vx = vel ? vel.x : 0;
    const vz = vel ? vel.z : 0;
    this.rig.updateLocomotion?.(mode, replayDt, isStroking, vx, vz, Math.hypot(vx, vz));
    this.rig.applyPose(pose, gripState, replayDt, legIK);
    const isLowDive = pose.hipOffsetY < -0.35;
    this.contactShadow.update(
      pos.x + (isLowDive ? pose.hipOffsetX : 0),
      pos.z + (isLowDive ? pose.hipOffsetZ : 0),
      pose.hipOffsetY,
      true,
      isLowDive ? 1.55 : 1.0
    );
  }

  public getPhaseLabel(): string {
    if (this.activeStroke) {
      return getStrokePhaseLabel(this.activeStroke, this.strokeU, false, false);
    }
    if (this.footwork.isSplitStepping() || this.footwork.isLunging()) {
      return this.footwork.getModeLabel();
    }
    if (this.prepBlend > 0.45 && this.footwork.mode === 'idle') {
      return '側身架拍預備 (Preparation)';
    }
    return this.footwork.getModeLabel();
  }

  /** Automatic split-step fired as opponent/feeder strikes the shuttle (no key required!) */
  public triggerAutoSplitStep(targetX = 0): void {
    if (this.activeStroke || this.footwork.isLunging()) return;
    const biasX = MathUtils.clamp((targetX - this.position.x) * 0.5, -1, 1);
    this.footwork.triggerAutoSplitStep(biasX);
    this.stamina.consumeBurst('split_step');
  }

  /** Active burst lunge bound to Space / Gamepad LB/RB for wide saves & net drops */
  public triggerBurstLunge(moveX = 0, moveZ = 0): void {
    if (this.activeStroke) return;
    let dx = moveX;
    let dz = moveZ;
    if (Math.hypot(dx, dz) < 0.15) {
      dx = 0;
      dz = -1; // default forward lunge toward net
    } else {
      const len = Math.hypot(dx, dz);
      dx /= len;
      dz /= len;
    }
    const mods = this.stamina.getModifiers();
    const archLunge = this.archetype?.lungeSpeedScale ?? 1.0;
    this.stamina.consumeBurst('lunge');
    this.footwork.triggerBurstLunge(dx, dz);
    this.velocity.x = dx * PLAYER.LUNGE_SPEED * 1.12 * mods.lungeSpeedScale * archLunge;
    this.velocity.z = dz * PLAYER.LUNGE_SPEED * 1.12 * mods.lungeSpeedScale * archLunge;
    if (this.squeakCooldown <= 0) {
      this.onShoeSqueak();
      this.squeakCooldown = 0.55;
    }
  }

  public setRallyContext(inRally: boolean, rallyShots: number): void {
    this.rallyActive = inRally;
    this.rallyShotCount = rallyShots;
  }

  public recoverBetweenPoints(boost = 24): void {
    this.stamina.recoverBetweenPoints(boost);
  }

  public setServeBounds(bounds: ServeBounds | null): void {
    this.serveBounds = bounds;
  }

  public setSweetSpotEnabled(enabled: boolean): void {
    this.sweetSpotEnabled = enabled;
    if (!enabled) {
      this.pendingIsSuperSmash = false;
    }
  }

  public isSweetSpotEnabled(): boolean {
    return this.sweetSpotEnabled;
  }

  public setSmartAssistEnabled(enabled: boolean): void {
    this.setAssistMode(enabled ? 'smart' : 'off');
  }

  public isSmartAssistEnabled(): boolean {
    return this.assistMode !== 'off';
  }

  public setAssistMode(mode: FootworkAssistMode): void {
    this.assistMode = mode;
    if (mode === 'off') {
      this.chargeIntent = null;
      this.chargeSec = 0;
    }
  }

  public getAssistMode(): FootworkAssistMode {
    return this.assistMode;
  }

  public cycleAssistMode(): FootworkAssistMode {
    const next: FootworkAssistMode =
      this.assistMode === 'smart'
        ? 'auto_move'
        : this.assistMode === 'auto_move'
          ? 'off'
          : 'smart';
    this.setAssistMode(next);
    return next;
  }

  public resolveSmartIntent(
    shuttle: ShuttlePhysics,
    opponentPos?: Vector3
  ): { intent: 'clear_lift' | 'smash_drive' | 'drop_net'; smartAimX: number | null } {
    const ss = this.evaluateIncomingSweetSpot(shuttle);
    if (!ss) {
      return { intent: 'clear_lift', smartAimX: null };
    }
    const opt = ss.optimalPoint;
    const dx = opt.x - this.position.x;
    const oppX = opponentPos ? opponentPos.x : 0;
    const oppZ = opponentPos ? opponentPos.z : -4.0;
    const smartAimX = oppX >= 0 ? -1.55 : 1.55;

    if (opt.y >= 2.02 && dx >= -0.22 && this.position.z < 5.35) {
      return { intent: 'smash_drive', smartAimX };
    }
    if (opt.z < 2.25) {
      if (opt.y >= 1.48) return { intent: 'smash_drive', smartAimX };
      if (oppZ < -3.6) return { intent: 'drop_net', smartAimX };
      return { intent: 'clear_lift', smartAimX };
    }
    if (opt.y >= 1.32 && opt.y < 2.02) {
      return { intent: 'smash_drive', smartAimX };
    }
    return { intent: 'clear_lift', smartAimX };
  }

  public evaluateShotContext(shuttle: ShuttlePhysics): ShotContextReadout {
    const charging = this.chargeIntent !== null;
    const charge01 = MathUtils.clamp(this.chargeSec / 0.34, 0, 1);
    const isStroking = Boolean(this.activeStroke);
    const phaseLabel = this.getPhaseLabel();
    const courtZone = getCourtZoneLabel(this.position, 1);
    if (!shuttle.active || shuttle.lastHitter === 'player') {
      return {
        mode: 'idle',
        charging,
        chargeIntent: this.chargeIntent,
        charge01,
        inSweetWindow: false,
        timingProgress01: 0,
        timingDeltaSec: null,
        sweetSpotState: this.sweetSpotEnabled ? 'approaching' : 'off',
        isStroking,
        phaseLabel,
        courtZone,
      };
    }
    const ss = this.evaluateIncomingSweetSpot(shuttle);
    if (!ss) {
      return {
        mode: 'defense',
        charging,
        chargeIntent: this.chargeIntent,
        charge01,
        inSweetWindow: false,
        timingProgress01: 0,
        timingDeltaSec: null,
        sweetSpotState: this.sweetSpotEnabled ? 'approaching' : 'off',
        isStroking,
        phaseLabel,
        courtZone,
      };
    }
    const opt = ss.optimalPoint;
    const dx = opt.x - this.position.x;
    const distXZ = Math.hypot(dx, opt.z - this.position.z);
    let mode: ShotContextMode = 'defense';
    if (
      opt.y >= 2.02 &&
      dx >= -0.24 &&
      this.position.z < 5.75 &&
      distXZ <= 2.25 &&
      ss.timingDeltaSec > -0.09
    ) {
      mode = 'smash_chance';
    } else if (opt.z < 2.25 && distXZ <= 2.6) {
      mode = 'net_chance';
    } else if (opt.y >= 1.30 && opt.y < 2.02 && opt.z >= 2.25) {
      mode = 'drive_chance';
    }
    return {
      mode,
      charging,
      chargeIntent: this.chargeIntent,
      charge01,
      inSweetWindow: ss.state === 'sweet_spot' || ss.state === 'super_smash',
      timingProgress01: MathUtils.clamp(ss.ringProgress, 0, 1),
      timingDeltaSec: ss.timingDeltaSec,
      sweetSpotState: this.sweetSpotEnabled ? ss.state : 'off',
      isStroking,
      phaseLabel,
      courtZone,
    };
  }

  /** Smooth footwork intercept magnetism when charging, gliding, or in CourtLab-style auto_move mode. */
  public computeAssistMove(
    shuttle: ShuttlePhysics,
    rawMoveX: number,
    rawMoveZ: number
  ): { moveX: number; moveZ: number } {
    if (this.assistMode === 'off' || this.activeStroke) {
      return { moveX: rawMoveX, moveZ: rawMoveZ };
    }
    const inputLen = Math.hypot(rawMoveX, rawMoveZ);

    // CourtLab-style auto_move: automatically glides to intercept pocket when ball is incoming,
    // and smoothly recovers toward ready base after striking, while manual stick input overrides smoothly.
    if (this.assistMode === 'auto_move') {
      if (!shuttle.active || shuttle.lastHitter === 'player') {
        if (inputLen > 0.25) return { moveX: rawMoveX, moveZ: rawMoveZ };
        const hx = PLAYER.READY_HOME_X - this.position.x;
        const hz = Math.min(4.15, PLAYER.READY_HOME_Z) - this.position.z;
        const hDist = Math.hypot(hx, hz);
        if (hDist <= 0.25) return { moveX: rawMoveX, moveZ: rawMoveZ };
        const mag = Math.min(0.78, hDist / 0.55);
        return { moveX: (hx / hDist) * mag, moveZ: (hz / hDist) * mag };
      }
    } else if (!shuttle.active || shuttle.lastHitter === 'player') {
      return { moveX: rawMoveX, moveZ: rawMoveZ };
    }

    const ss = this.evaluateIncomingSweetSpot(shuttle);
    if (!ss) return { moveX: rawMoveX, moveZ: rawMoveZ };

    const opt = ss.optimalPoint;
    const isBh = opt.x - this.position.x < -0.22;
    const pocketX = MathUtils.clamp(opt.x + (isBh ? 0.18 : -0.18), -PLAYER.BOUNDS_X + 0.1, PLAYER.BOUNDS_X - 0.1);
    const pocketZ = MathUtils.clamp(opt.z + 0.15, PLAYER.BOUNDS_Z_MIN + 0.08, PLAYER.BOUNDS_Z_MAX - 0.1);
    const dx = pocketX - this.position.x;
    const dz = pocketZ - this.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.08) return { moveX: rawMoveX, moveZ: rawMoveZ };

    const dirX = dx / dist;
    const dirZ = dz / dist;
    const dot = inputLen > 0.1 ? (rawMoveX * dirX + rawMoveZ * dirZ) / inputLen : 0;

    let blend = 0;
    if (this.assistMode === 'auto_move') {
      if (inputLen <= 0.35) {
        const mag = Math.min(1, dist / 0.32);
        return { moveX: dirX * mag, moveZ: dirZ * mag };
      }
      if (dot >= -0.2) blend = 0.45;
    } else if (this.chargeIntent !== null && dist <= 3.6 && dot >= -0.35) {
      blend = inputLen < 0.15 ? 0.92 : 0.72;
    } else if (inputLen > 0.15 && dist <= 1.55 && dot > 0.25) {
      blend = 0.26;
    }
    if (blend <= 0) return { moveX: rawMoveX, moveZ: rawMoveZ };

    const steerMag = Math.min(1, dist / 0.45);
    const outX = MathUtils.lerp(rawMoveX, dirX * steerMag, blend);
    const outZ = MathUtils.lerp(rawMoveZ, dirZ * steerMag, blend);
    const outLen = Math.hypot(outX, outZ);
    if (outLen > 1) {
      return { moveX: outX / outLen, moveZ: outZ / outLen };
    }
    return { moveX: outX, moveZ: outZ };
  }

  /**
   * Hold-to-charge wind-up controller:
   * - Coils immediately when player holds a shot button before arrival (no whiff penalty!)
   * - Auto-strikes right inside the optimal arrival window if still held
   * - Releases cleanly into a stroke with charge bonus when player lets go
   */
  public updateHoldCharge(
    dt: number,
    heldIntent: ShotIntent | null,
    released: { intent: ShotIntent; heldSec: number } | null,
    aimTarget: Vector3,
    shuttle: ShuttlePhysics,
    opponentPos?: Vector3
  ): boolean {
    const incomingLive = shuttle.active && shuttle.lastHitter !== 'player';
    if (released && !this.activeStroke && incomingLive) {
      const bonus = MathUtils.clamp(released.heldSec / 0.34, 0, 1);
      const fired = this.tryRequestShot(released.intent, aimTarget, shuttle, opponentPos, bonus);
      this.chargeIntent = null;
      this.chargeSec = 0;
      return fired;
    }

    if (heldIntent && !this.activeStroke && incomingLive) {
      this.chargeIntent = heldIntent;
      this.chargeSec = Math.min(1.2, this.chargeSec + dt);
      const ss = this.evaluateIncomingSweetSpot(shuttle);
      if (ss && ss.timingDeltaSec <= 0.028 && ss.timingDeltaSec >= -0.10) {
        const bonus = MathUtils.clamp(this.chargeSec / 0.34, 0, 1);
        const fired = this.tryRequestShot(heldIntent, aimTarget, shuttle, opponentPos, bonus);
        if (fired) {
          this.chargeIntent = null;
          this.chargeSec = 0;
          return true;
        }
      }
      return false;
    }

    this.chargeIntent = null;
    this.chargeSec = 0;
    return false;
  }

  /**
   * Single-source-of-truth sweet-spot timing readout shared by the on-court concentric ring
   * and tryRequestShot() so visual feedback always matches actual contact mechanics.
   */
  public evaluateIncomingSweetSpot(shuttle: ShuttlePhysics): SweetSpotReadout | null {
    if (!shuttle.active || shuttle.lastHitter === 'player') return null;

    const pred = shuttle.predictTrajectory(2.2);
    const dtSample = 1 / 60;
    let optimalPoint: Vector3 | null = null;
    let tOpt = pred.timeToLand;
    let hasOverhead = false;
    let bestScore = Infinity;

    for (let i = 0; i < pred.points.length; i++) {
      const pt = pred.points[i];
      const t = i * dtSample;
      if (pt.z < 0.30 || pt.y < 0.32 || pt.y > 2.74) continue;
      const dist = Math.hypot(pt.x - this.position.x, pt.z - this.position.z);
      if (pt.y >= 2.02) {
        const score = Math.abs(pt.y - 2.28) + dist * 0.25;
        if (!hasOverhead || score < bestScore) {
          hasOverhead = true;
          bestScore = score;
          optimalPoint = pt;
          tOpt = t;
        }
      } else if (!hasOverhead) {
        const score = -pt.y * 0.65 + dist * 0.35;
        if (score < bestScore) {
          bestScore = score;
          optimalPoint = pt;
          tOpt = t;
        }
      }
    }

    if (!optimalPoint) {
      optimalPoint = pred.landingPos;
      tOpt = pred.timeToLand;
    }

    const idealLead = 0.14;
    const timingDeltaSec = tOpt - idealLead;
    const distToOpt = Math.hypot(optimalPoint.x - this.position.x, optimalPoint.z - this.position.z);
    const ringProgress = MathUtils.clamp(1 - timingDeltaSec / 0.95, 0, 1.25);

    let state: SweetSpotReadout['state'] = 'approaching';
    const sweetWin = 0.068 * (this.archetype?.sweetSpotWindowScale ?? 1.0);
    if (timingDeltaSec < -Math.max(0.075, sweetWin + 0.008)) {
      state = 'late';
    } else if (Math.abs(timingDeltaSec) <= sweetWin && distToOpt <= 1.15) {
      const isForehandOverhead =
        optimalPoint.y >= 2.02 && optimalPoint.x - this.position.x >= -0.22;
      state = isForehandOverhead ? 'super_smash' : 'sweet_spot';
    }

    const isInBounds =
      Math.abs(pred.landingPos.x) <= COURT.HALF_SINGLES_WIDTH &&
      Math.abs(pred.landingPos.z) <= COURT.HALF_LENGTH;

    return {
      active: true,
      landingPos: pred.landingPos.clone(),
      isInBounds,
      ringProgress,
      timingDeltaSec,
      state,
      optimalPoint: optimalPoint.clone(),
    };
  }

  public triggerEarlyWhiffSwing(intent: ShotIntent): void {
    if (this.activeStroke) return;
    this.startShadowSwing(intent, null);
    this.recoveryTimer = 0.22;
    this.onSwingMiss?.('過早揮拍 · 揮空失誤');
  }

  public setServeReady(active: boolean): void {
    if (this.isServeReady === active) return;
    this.isServeReady = active;
    if (!active) {
      this.serveBlend = 0;
    } else {
      this.grip.setTargetGrip('forehand_v');
      this.inertializer.triggerTransition(0.14);
    }
  }

  private triggerImpactRecoil(
    speedKmh: number,
    contact?: RacketContactInfo,
    isSuperSmash = false
  ): void {
    const intensity = MathUtils.clamp(speedKmh / 155, 0.45, 2.35);
    if (contact?.zone === 'frame' && !isSuperSmash) {
      this.recoilVel = -intensity * 2.4;
      const twistSign = contact.u >= 0 ? 1 : -1;
      this.torsionRecoilVel = twistSign * MathUtils.clamp(4.6 + intensity * 1.4, 4.5, 7.5);
    } else if (contact?.zone === 'off_center' && !isSuperSmash) {
      this.recoilVel = -intensity * 3.2;
      this.torsionRecoilVel = MathUtils.clamp(contact.u, -1, 1) * 2.6;
    } else {
      this.recoilVel = -intensity * (isSuperSmash ? 4.8 : 4.2);
      this.torsionRecoilVel = 0;
    }
  }

  public getRecoilState() {
    return {
      recoilAngle: this.recoilAngle,
      recoilVel: this.recoilVel,
      torsionRecoilAngle: this.torsionRecoilAngle,
      torsionRecoilVel: this.torsionRecoilVel,
    };
  }

  public placeAt(x: number, z: number): void {
    this.position.set(x, 0, z);
    this.velocity.set(0, 0, 0);
    this.activeStroke = null;
    this.chargeIntent = null;
    this.chargeSec = 0;
    this.hasPlannedImpact = false;
    this.impactPending = false;
    this.whooshPending = false;
    this.activeMocapDuration = null;
    this.activeMocapImpactU = null;
    this.activeVideoClip = null;
    this.currentPrepPose = null;
    this.prepBlend = 0;
    this.guideActive = false;
    this.isDiving = false;
    this.diveSlideScuffPending = false;
    this.diveSlideVel.set(0, 0, 0);
    this.recoveryTimer = 0;
    this.recoilAngle = 0;
    this.recoilVel = 0;
    this.torsionRecoilAngle = 0;
    this.torsionRecoilVel = 0;
    this.legIkBlend = 1.0;
    this.ctxLowDepth = 0;
    this.ctxWideStretch = 0;
    this.ctxUrgency = 0;
    this.hasPrevHead = false;
    this.hasPrevShuttle = false;
    this.strokePeakRacketSpeedMs = 0;
    this.lastFootworkMode = 'idle';
    this.footwork.reset(this.position);
    this.posture.reset();
    this.currentPose = this.inertializer.snap(READY_POSE);
    if (this.rig instanceof GlbHumanoidRig) {
      this.rig.stopClip();
    }
    this.rig.resetLocomotionBlend?.();
    this.grip.setTargetGrip('forehand_v');
    this.rig.root.position.copy(this.position);
    this.contactShadow.update(this.position.x, this.position.z, this.currentPose.hipOffsetY, true);
  }

  public executeServe(
    intent: ShotIntent,
    aimTarget: Vector3,
    shuttle: ShuttlePhysics,
    serveBox: ServeBox
  ): PlayerShotResult {
    // Legal diagonal opponent singles service box
    const xMin = serveBox === 'right' ? -2.25 : 0.32;
    const xMax = serveBox === 'right' ? -0.32 : 2.25;
    const targetX = MathUtils.clamp(aimTarget.x, xMin, xMax);

    let shotType: ShotType;
    let targetZ: number;
    let strokeId: StrokeId;
    let label: string;

    if (intent === 'drop_net') {
      shotType = 'net';
      targetZ = -2.42;
      strokeId = 'fh_net';
      label = '網前短球發球';
    } else if (intent === 'smash_drive') {
      shotType = 'drive';
      targetZ = -5.35;
      strokeId = 'fh_lift';
      label = '平快偷襲發球';
    } else {
      shotType = 'lift';
      targetZ = -6.05;
      strokeId = 'fh_lift';
      label = '高遠發球';
    }

    const spec = STROKE_LIBRARY[strokeId];
    this.activeStroke = spec;
    this.strokeU = Math.max(0.22, spec.impactU - 0.05);
    this.activeStrokeStartU = this.strokeU;
    this.activeStrokeDuration = spec.duration;
    this.strokePeakRacketSpeedMs = 0;
    this.activeVideoClip = null;
    this.activeMocapDuration = null;
    this.activeMocapImpactU = null;
    this.hasPlannedImpact = false;
    this.impactPending = false;
    this.whooshPending = true;
    this.strokePeakRacketSpeedMs = 0;
    this.isDiving = false;
    this.guideActive = false;
    this.serveBounds = null;
    this.isServeReady = false;
    this.serveBlend = 0;
    this.pendingShotType = shotType;
    this.pendingQuality = 'perfect';
    this.pendingIsJump = false;
    this.inertializer.triggerTransition(0.08);
    this.grip.setTargetGrip('forehand_v');

    // Legal BWF underhand serve contact height (~0.88-1.12m, strictly <= 1.15m), anchored to server's left hand
    const leftHand = this.rig.getLeftHandWorldPosition();
    const origin = new Vector3(
      MathUtils.clamp(leftHand.x, this.position.x - 0.55, this.position.x + 0.55),
      MathUtils.clamp(leftHand.y, 0.88, 1.12),
      Math.max(1.85, Math.min(this.position.z - 0.12, leftHand.z))
    );
    const aimVec = new Vector3(targetX, 0, targetZ);
    const solved = solveShotVelocity(origin, aimVec, shotType, 'perfect', false);
    shuttle.launch(origin, solved.velocity, 'player', shotType);
    this.triggerImpactRecoil(solved.speedKmh);

    const result: PlayerShotResult = {
      strokeLabel: label,
      shotType,
      gripInfo: this.grip.getInfo(),
      speedKmh: solved.speedKmh,
      quality: 'perfect',
      qualityLabel: `發球 · ${SHOT_PROFILES[shotType].label}`,
      netClearance: solved.netClearance,
      contactPos: origin.clone(),
      launchVel: solved.velocity.clone(),
      isJump: false,
      isSuperSmash: false,
    };
    this.onShotFired(result);
    return result;
  }

  public resetHome(): void {
    this.serveBounds = null;
    this.isServeReady = false;
    this.serveBlend = 0;
    this.recoilAngle = 0;
    this.recoilVel = 0;
    this.torsionRecoilAngle = 0;
    this.torsionRecoilVel = 0;
    this.strokePeakRacketSpeedMs = 0;
    this.chargeIntent = null;
    this.chargeSec = 0;
    this.stamina.reset(100);
    this.position.set(PLAYER.READY_HOME_X, 0, PLAYER.READY_HOME_Z);
    this.velocity.set(0, 0, 0);
    this.activeStroke = null;
    this.chargeIntent = null;
    this.chargeSec = 0;
    this.hasPlannedImpact = false;
    this.impactPending = false;
    this.whooshPending = false;
    this.activeMocapDuration = null;
    this.activeMocapImpactU = null;
    this.activeVideoClip = null;
    this.currentPrepPose = null;
    this.prepBlend = 0;
    this.guideActive = false;
    this.isDiving = false;
    this.diveSlideScuffPending = false;
    this.diveSlideVel.set(0, 0, 0);
    this.recoveryTimer = 0;
    this.legIkBlend = 1.0;
    this.ctxLowDepth = 0;
    this.ctxWideStretch = 0;
    this.ctxUrgency = 0;
    this.hasPrevHead = false;
    this.hasPrevShuttle = false;
    this.strokePeakRacketSpeedMs = 0;
    this.lastFootworkMode = 'idle';
    this.footwork.reset(this.position);
    this.posture.reset();
    this.currentPose = this.inertializer.snap(READY_POSE);
    if (this.rig instanceof GlbHumanoidRig) {
      this.rig.stopClip();
    }
    this.rig.resetLocomotionBlend?.();
    this.grip.setTargetGrip('relaxed_ready');
    this.rig.root.position.copy(this.position);
    this.contactShadow.update(this.position.x, this.position.z, this.currentPose.hipOffsetY, true);
  }

  public tryRequestShot(
    intent: ShotIntent,
    aimTarget: Vector3,
    shuttle: ShuttlePhysics,
    opponentPos?: Vector3,
    chargeBonus01 = 0
  ): boolean {
    if (this.activeStroke && this.impactPending) return false;
    if (!shuttle.active || shuttle.lastHitter === 'player') {
      // Allow shadow swing practice when no incoming ball!
      this.startShadowSwing(intent === 'smart_hit' ? 'clear_lift' : intent, shuttle);
      return false;
    }

    // Resolve contextual Smart Hit intent & open-court steering
    let resolvedIntent: 'clear_lift' | 'smash_drive' | 'drop_net' =
      intent === 'smart_hit' ? 'clear_lift' : intent;
    let effectiveAim = aimTarget.clone();
    if (intent === 'smart_hit') {
      const smart = this.resolveSmartIntent(shuttle, opponentPos);
      resolvedIntent = smart.intent;
      if (smart.smartAimX !== null) {
        effectiveAim.x = MathUtils.lerp(aimTarget.x, smart.smartAimX, 0.65);
      }
    }
    const chargeClamped = MathUtils.clamp(chargeBonus01, 0, 1);

    const predicted = shuttle.predictTrajectory(0.8);
    // ShuttlePhysics.predictTrajectory samples every 2nd 1/120s step = exact 1/60s per point
    const dtSample = 1 / 60;

    // Search predicted shuttle points over [0..0.34s] strictly on player's reachable court side
    let bestPoint = shuttle.position.clone();
    let bestTime = 0.05;
    let bestDist = Math.hypot(shuttle.position.x - this.position.x, shuttle.position.z - this.position.z);
    let bestScore = Infinity;
    let foundIntercept = false;

    const maxIdx = Math.min(predicted.points.length - 1, 20);
    for (let i = 0; i <= maxIdx; i++) {
      const pt = predicted.points[i];
      const t = i * dtSample;
      // Strict physical reach: on player's side (z >= 0.30) and within true racket overhead height (<= 2.74m)
      if (pt.z < 0.30 || pt.y < 0.28 || pt.y > 2.74) continue;
      const d = Math.hypot(pt.x - this.position.x, pt.z - this.position.z);
      // Prefer comfortable anticipation window [0.08..0.24s] and higher contact point
      const timePenalty = t < 0.06 ? 0.20 : t > 0.26 ? (t - 0.26) * 1.6 : 0;
      const heightBonus = pt.y >= 1.92 ? -0.14 : 0;
      const score = d + timePenalty + heightBonus;
      if (score < bestScore) {
        bestScore = score;
        bestPoint = pt.clone();
        bestTime = Math.max(0.03, t);
        bestDist = d;
        foundIntercept = true;
      }
    }

    const dx = bestPoint.x - this.position.x;
    const dz = bestPoint.z - this.position.z;
    const distXZ = Math.hypot(dx, dz);
    const incomingSpeedKmh = shuttle.getSpeedKmh();
    const playerSpeedMs = Math.hypot(this.velocity.x, this.velocity.z);
    // High-speed incoming smashes/drives compress reactive horizontal reach
    const speedReachPenalty = MathUtils.clamp((incomingSpeedKmh - 150) / 220, 0, 0.24);
    const chargeReachBonus = chargeClamped >= 0.25 ? 0.14 : 0;
    const effectiveMaxReach = Math.min(1.66, Math.max(1.18, PLAYER.REACH_RADIUS + 0.34 - speedReachPenalty) + chargeReachBonus);

    // Case 1: Full-Stretch Diving Save only after shuttle crosses the net, is already falling low, and is wide beyond normal reach
    if (
      foundIntercept &&
      shuttle.position.z >= 0.05 &&
      shuttle.position.y <= 1.65 &&
      distXZ > effectiveMaxReach - 0.08 &&
      distXZ <= 2.25 &&
      Math.abs(dx) > 1.15 &&
      bestPoint.z >= 0.35 &&
      bestPoint.y <= 1.18 &&
      bestTime <= 0.34
    ) {
      const diveRight = dx >= 0;
      const strokeId: StrokeId = diveRight ? 'fh_dive_save' : 'bh_dive_save';
      const spec = STROKE_LIBRARY[strokeId];
      this.activeStroke = spec;
      this.activeVideoClip = null;
      this.activeMocapDuration = null;
      this.activeMocapImpactU = null;
      this.strokeU = 0;
      this.activeStrokeStartU = 0;
      const idealDur = bestTime / Math.max(0.08, spec.impactU);
      this.activeStrokeDuration = MathUtils.clamp(idealDur, spec.duration * 0.65, spec.duration * 1.25);
      this.plannedImpactTarget.copy(bestPoint);
      this.hasPlannedImpact = true;
      this.impactPending = true;
      this.whooshPending = true;
      this.isDiving = true;
      this.diveSlideScuffPending = true;
      this.guideActive = false;
      this.strokePeakRacketSpeedMs = 0;
      this.stamina.consumeBurst('dive');
      this.pendingIntent = 'clear_lift';
      this.pendingShotType = 'lift';
      this.pendingQuality = 'stretch';
      this.pendingIsJump = false;
      this.pendingIncomingSpeedKmh = incomingSpeedKmh;
      this.pendingPlayerSpeedMs = playerSpeedMs;
      this.pendingReachDistXZ = distXZ;
      this.pendingIsBackhandOverhead = false;

      const invLen = 1 / Math.max(0.01, distXZ);
      const speed = Math.min(5.6, distXZ * 2.45);
      this.diveSlideVel.set(dx * invLen * speed, 0, dz * invLen * speed);

      const clampedX = MathUtils.clamp(aimTarget.x, -COURT.HALF_SINGLES_WIDTH + 0.18, COURT.HALF_SINGLES_WIDTH - 0.18);
      this.pendingAim.set(clampedX * 0.65, 0, -5.65);

      this.inertializer.triggerTransition(0.10);
      this.grip.setTargetGrip(spec.grip);
      this.onShoeSqueak();
      return true;
    }

    // Case 2: Normal / Tight Adjustment-Step Reach
    if (!foundIntercept || bestDist > effectiveMaxReach) {
      return false;
    }

    const isBackhand = dx < -0.22;
    const heightY = bestPoint.y;
    const nearNet = this.position.z < 2.25 || bestPoint.z < 2.15;
    const inFront = this.position.z - bestPoint.z; // + = shuttle cleanly in front of torso
    const ss = this.evaluateIncomingSweetSpot(shuttle);
    const timingDeltaSec = ss ? ss.timingDeltaSec : bestTime - 0.14;
    const inVisualSweetSpot =
      this.sweetSpotEnabled &&
      Boolean(ss && (ss.state === 'sweet_spot' || ss.state === 'super_smash'));

    // Evaluate true biomechanical contact quality (single source of truth with on-court timing ring!)
    let quality: TimingQuality = 'perfect';
    if (
      distXZ > (inVisualSweetSpot ? 1.15 : 1.02) ||
      bestPoint.y < 0.65 ||
      (incomingSpeedKmh > 195 && distXZ > 0.78) ||
      playerSpeedMs > 4.6
    ) {
      quality = 'stretch';
    } else if (inVisualSweetSpot) {
      quality = 'perfect';
    } else if (inFront < -0.14 || (isBackhand && inFront < 0.06)) {
      quality = 'late';
    } else if (inFront > 0.56 || bestTime > 0.22) {
      quality = 'early';
    }

    if (this.sweetSpotEnabled && quality === 'perfect' && !inVisualSweetSpot) {
      if (timingDeltaSec > 0.085) {
        quality = 'early';
      } else if (timingDeltaSec < -0.075) {
        quality = 'late';
      }
    }

    // Pick authentic stroke & shot type from context
    let strokeId: StrokeId;
    let shotType: ShotType;
    let isJump = false;

    if (heightY >= 1.92) {
      // Overhead zone
      if (isBackhand) {
        if (resolvedIntent === 'drop_net') {
          strokeId = 'bh_drop';
          shotType = 'drop';
        } else {
          strokeId = 'bh_clear';
          shotType = 'clear';
        }
      } else if (resolvedIntent === 'smash_drive') {
        shotType = 'smash';
        isJump =
          this.stamina.getModifiers().canJumpSmash &&
          heightY >= 2.05 &&
          this.position.z < 6.2 &&
          (quality === 'perfect' || quality === 'early');
        strokeId = isJump ? 'fh_jump_smash' : 'fh_smash';
      } else if (resolvedIntent === 'drop_net') {
        strokeId = 'fh_drop';
        shotType = 'drop';
      } else {
        strokeId = 'fh_clear';
        shotType = 'clear';
      }
    } else if (nearNet && heightY <= 1.72) {
      // Forecourt net zone → deep right-leg lunge
      if (resolvedIntent === 'clear_lift') {
        strokeId = isBackhand ? 'bh_lift' : 'fh_lift';
        shotType = 'lift';
      } else if (resolvedIntent === 'smash_drive' && heightY > 1.38) {
        strokeId = isBackhand ? 'bh_drive' : 'fh_drive';
        shotType = 'drive';
      } else {
        strokeId = isBackhand ? 'bh_net' : 'fh_net';
        shotType = 'net';
      }
    } else {
      // Mid-height drive / defense zone
      if (resolvedIntent === 'smash_drive') {
        strokeId = isBackhand ? 'bh_drive' : 'fh_drive';
        shotType = 'drive';
      } else if (resolvedIntent === 'drop_net') {
        strokeId = isBackhand ? 'bh_net' : 'fh_net';
        shotType = heightY < 1.35 ? 'net' : 'drop';
      } else {
        strokeId = isBackhand ? 'bh_lift' : 'fh_lift';
        shotType = 'lift';
      }
    }

    // Super Smash promotion when striking a forehand overhead smash inside the golden sweet-spot window
    let isSuperSmash = false;
    const sweetWin = 0.068 * (this.archetype?.sweetSpotWindowScale ?? 1.0) + 0.022 * chargeClamped;
    if (
      this.sweetSpotEnabled &&
      shotType === 'smash' &&
      !isBackhand &&
      (heightY >= 2.02 || ss?.state === 'super_smash') &&
      quality === 'perfect' &&
      Math.abs(timingDeltaSec) <= sweetWin &&
      distXZ <= 1.15 &&
      playerSpeedMs <= 4.1
    ) {
      isSuperSmash = true;
      // Match jump vs standing smash height to the actual shuttle height (and gate jump on stamina!)
      isJump =
        this.stamina.getModifiers().canJumpSmash &&
        this.position.z < 6.15 &&
        Math.max(ss?.optimalPoint.y ?? 0, heightY) >= 2.05;
      strokeId = isJump ? 'fh_jump_smash' : 'fh_smash';
    }

    const spec = STROKE_LIBRARY[strokeId];
    // Reject premature swings when the shuttle is still too far away in time for a natural swing tempo!
    const baseStartU = strokeId === 'fh_jump_smash' ? 0.14 : Math.max(0.18, spec.prepU);
    const maxSwingLeadTime = (spec.impactU - baseStartU) * spec.duration * 1.28;
    if (bestTime > maxSwingLeadTime) {
      return false;
    }
    this.activeStroke = spec;
    this.isDiving = false;

    // Exact Stroke-Offset Root Alignment (compact 0.34m normally, up to 0.62m when coiled with charge!)
    const guideCap = chargeClamped >= 0.25 ? 0.62 : 0.34;
    this.guideStepSpeed = chargeClamped >= 0.25 ? 6.8 : 5.4;
    const off = STROKE_IMPACT_OFFSETS[strokeId];
    const pocketX = bestPoint.x - off.x;
    const pocketZ = bestPoint.z - off.z;
    let gx = pocketX - this.position.x;
    let gz = pocketZ - this.position.z;
    const gLen = Math.hypot(gx, gz);
    if (gLen > guideCap) {
      const s = guideCap / gLen;
      gx *= s;
      gz *= s;
    }
    this.guideActive = gLen > 0.03;
    this.guideTarget.set(
      MathUtils.clamp(this.position.x + gx, -PLAYER.BOUNDS_X, PLAYER.BOUNDS_X),
      0,
      MathUtils.clamp(this.position.z + gz, PLAYER.BOUNDS_Z_MIN, PLAYER.BOUNDS_Z_MAX)
    );

    // Check if user bound either a Video-tracked clip OR a .glb mocap clip to this stroke
    const binding = this.mocapBindings.get(strokeId);
    const vClip = binding ? this.videoClips.get(binding.clipName) : undefined;
    if (binding && vClip) {
      this.activeVideoClip = vClip;
      this.activeMocapDuration = Math.min(1.4, Math.max(0.38, vClip.duration / Math.max(0.2, binding.speedScale)));
      this.activeMocapImpactU = binding.impactU;
      this.strokeU = 0;
      this.activeStrokeStartU = 0;
      this.activeStrokeDuration = this.activeMocapDuration;
    } else if (binding && this.rig instanceof GlbHumanoidRig) {
      this.activeVideoClip = null;
      const dur = this.rig.playClip(binding.clipName, binding.speedScale);
      this.activeMocapDuration = dur;
      this.activeMocapImpactU = binding.impactU;
      this.strokeU = 0;
      this.activeStrokeStartU = 0;
      this.activeStrokeDuration = dur ?? spec.duration;
    } else {
      this.activeVideoClip = null;
      this.activeMocapDuration = null;
      this.activeMocapImpactU = null;
      // Time-sync swing startU & duration so impactU arrives right on shuttle intercept!
      let startU = strokeId === 'fh_jump_smash' ? 0.14 : Math.max(0.18, spec.prepU);
      if (bestTime < 0.20) {
        startU = Math.max(startU, Math.min(spec.impactU - 0.09, spec.impactU - bestTime / (spec.duration * 0.68)));
      }
      this.activeStrokeStartU = startU;
      const idealDur = bestTime / Math.max(0.07, spec.impactU - startU);
      this.activeStrokeDuration = MathUtils.clamp(idealDur, spec.duration * 0.56, spec.duration * 1.38);
      this.strokeU = startU;

      // Re-index predicted trajectory at the exact scheduled impact time so racket meets the real shuttle!
      const actualImpactDelay = (spec.impactU - startU) * this.activeStrokeDuration;
      const exactIdx = Math.min(
        predicted.points.length - 1,
        Math.max(0, Math.round(actualImpactDelay / dtSample))
      );
      const exactPt = predicted.points[exactIdx];
      if (exactPt && exactPt.z >= 0.28 && exactPt.y >= 0.28 && exactPt.y <= 2.76) {
        bestPoint = exactPt.clone();
        const exPocketX = bestPoint.x - off.x;
        const exPocketZ = bestPoint.z - off.z;
        let egx = exPocketX - this.position.x;
        let egz = exPocketZ - this.position.z;
        const egLen = Math.hypot(egx, egz);
        if (egLen > guideCap) {
          const s = guideCap / egLen;
          egx *= s;
          egz *= s;
        }
        this.guideActive = egLen > 0.03;
        this.guideTarget.set(
          MathUtils.clamp(this.position.x + egx, -PLAYER.BOUNDS_X, PLAYER.BOUNDS_X),
          0,
          MathUtils.clamp(this.position.z + egz, PLAYER.BOUNDS_Z_MIN, PLAYER.BOUNDS_Z_MAX)
        );
      }
    }
    this.plannedImpactTarget.copy(bestPoint);
    this.hasPlannedImpact = true;
    this.impactPending = true;
    this.whooshPending = true;
    this.strokePeakRacketSpeedMs = 0;
    this.stamina.consumeBurst(
      isJump
        ? 'jump_smash'
        : shotType === 'drop' || shotType === 'net'
          ? 'soft_stroke'
          : 'heavy_stroke'
    );
    this.pendingIntent = resolvedIntent;
    this.pendingShotType = shotType;
    this.pendingQuality = quality;
    this.pendingIsJump = isJump;
    this.pendingIsSuperSmash = isSuperSmash;
    this.pendingTimingOffsetSec = timingDeltaSec;
    this.pendingIncomingSpeedKmh = incomingSpeedKmh;
    this.pendingPlayerSpeedMs = playerSpeedMs;
    this.pendingReachDistXZ = distXZ;
    this.pendingIsBackhandOverhead = isBackhand && heightY >= 1.92;
    this.inertializer.triggerTransition(0.09);

    // Shape aim target closer to singles lines (higher reward, real OUT risk when timing isn't perfect)
    const clampedX = MathUtils.clamp(effectiveAim.x, -COURT.HALF_SINGLES_WIDTH + 0.18, COURT.HALF_SINGLES_WIDTH - 0.18);
    let targetZ = effectiveAim.z;
    if (shotType === 'clear' || shotType === 'lift') {
      targetZ = MathUtils.clamp(effectiveAim.z < -4.2 ? effectiveAim.z : -5.95, -6.48, -5.05);
    } else if (shotType === 'smash') {
      targetZ = MathUtils.clamp(effectiveAim.z, -5.2, -2.1);
    } else if (shotType === 'drop') {
      targetZ = MathUtils.clamp(effectiveAim.z > -3.0 ? effectiveAim.z : -2.1, -2.9, -1.25);
    } else if (shotType === 'net') {
      targetZ = MathUtils.clamp(effectiveAim.z > -1.4 ? effectiveAim.z : -0.82, -1.35, -0.58);
    } else {
      targetZ = MathUtils.clamp(effectiveAim.z, -5.5, -2.8);
    }
    this.pendingAim.set(clampedX, 0, targetZ);

    // Switch grip immediately for crisp biomechanical feedback
    this.grip.setTargetGrip(nearNet && heightY > 1.56 && resolvedIntent === 'smash_drive' ? 'panhandle_kill' : spec.grip);
    return true;
  }

  private startShadowSwing(intent: ShotIntent, _shuttle: ShuttlePhysics | null): void {
    const strokeId: StrokeId =
      intent === 'smash_drive'
        ? this.grip.currentGrip === 'backhand_thumb'
          ? 'bh_drive'
          : 'fh_smash'
        : intent === 'drop_net'
          ? this.grip.currentGrip === 'backhand_thumb'
            ? 'bh_net'
            : 'fh_net'
          : this.grip.currentGrip === 'backhand_thumb'
            ? 'bh_clear'
            : 'fh_clear';
    this.activeStroke = STROKE_LIBRARY[strokeId];
    this.strokeU = 0.0;
    this.activeStrokeStartU = 0.0;
    this.activeStrokeDuration = this.activeStroke.duration;
    this.hasPlannedImpact = false;
    this.impactPending = false;
    this.whooshPending = true;
    this.strokePeakRacketSpeedMs = 0;
    this.isDiving = false;
    this.guideActive = false;
    this.inertializer.triggerTransition(0.10);
    this.pendingShotType =
      intent === 'smash_drive'
        ? this.grip.currentGrip === 'backhand_thumb'
          ? 'drive'
          : 'smash'
        : intent === 'drop_net'
          ? 'net'
          : 'clear';
    this.grip.setTargetGrip(this.activeStroke.grip);
  }

  public update(
    dt: number,
    moveX: number,
    moveZ: number,
    shuttle: ShuttlePhysics
  ): void {
    this.squeakCooldown = Math.max(0, this.squeakCooldown - dt);
    this.recoveryTimer = Math.max(0, this.recoveryTimer - dt);

    // Movement with realistic acceleration & auto split-step SSC first-step boost
    const inputLen = Math.hypot(moveX, moveZ);
    const normX = inputLen > 1 ? moveX / inputLen : moveX;
    const normZ = inputLen > 1 ? moveZ / inputLen : moveZ;

    const stamMods = this.stamina.getModifiers();
    const archSpeed = this.archetype?.speedScale ?? 1.0;
    const archAccel = this.archetype?.accelScale ?? 1.0;
    const recoveryFactor = this.recoveryTimer > 0 ? MathUtils.lerp(1.0, 0.68, this.recoveryTimer / 0.24) : 1.0;
    const maxSpeed =
      (this.footwork.hasSplitBoost() || this.footwork.isLunging()
        ? PLAYER.LUNGE_SPEED
        : PLAYER.BASE_SPEED) *
      (this.activeStroke ? 0.55 : 1.0) *
      recoveryFactor *
      stamMods.speedScale *
      archSpeed;
    const pulse =
      inputLen > 0.05 && !this.activeStroke && !this.footwork.isLunging()
        ? this.footwork.getSpeedPulseMultiplier()
        : 1.0;
    const targetVx = normX * maxSpeed * pulse;
    const targetVz = normZ * maxSpeed * pulse;

    const prevVx = this.velocity.x;
    const prevVz = this.velocity.z;
    const accelRate = this.footwork.isLunging()
      ? 6.5 // carry burst lunge momentum briefly into braking plant
      : inputLen > 0.05
        ? PLAYER.ACCEL * stamMods.accelScale * archAccel
        : PLAYER.DECEL;
    this.velocity.x = MathUtils.lerp(this.velocity.x, targetVx, Math.min(1, accelRate * dt));
    this.velocity.z = MathUtils.lerp(this.velocity.z, targetVz, Math.min(1, accelRate * dt));
    this.stamina.update(dt, Math.hypot(this.velocity.x, this.velocity.z), this.rallyActive, this.rallyShotCount);

    // Shoe squeak on sudden direction reversal (authentic court feel!)
    if (
      this.squeakCooldown <= 0 &&
      Math.hypot(prevVx - this.velocity.x, prevVz - this.velocity.z) > 3.6 &&
      Math.hypot(prevVx, prevVz) > 2.2
    ) {
      this.onShoeSqueak();
      this.squeakCooldown = 0.85;
    }

    if (this.isDiving && this.activeStroke) {
      if (this.diveSlideScuffPending && this.strokeU >= 0.46) {
        this.diveSlideScuffPending = false;
        this.onShoeSqueak();
      }
      if (this.strokeU >= 0.44) {
        this.diveSlideVel.multiplyScalar(Math.exp(-7.5 * dt));
      }
      this.position.x = MathUtils.clamp(this.position.x + this.diveSlideVel.x * dt, -PLAYER.BOUNDS_X, PLAYER.BOUNDS_X);
      this.position.z = MathUtils.clamp(this.position.z + this.diveSlideVel.z * dt, PLAYER.BOUNDS_Z_MIN, PLAYER.BOUNDS_Z_MAX);
      this.velocity.copy(this.diveSlideVel);
    } else if (this.guideActive && this.activeStroke && this.impactPending) {
      const impactTarget = this.activeMocapImpactU ?? this.activeStroke.impactU;
      if (this.strokeU >= impactTarget - 0.04) {
        this.guideActive = false;
      } else {
        const gx = this.guideTarget.x - this.position.x;
        const gz = this.guideTarget.z - this.position.z;
        const gDist = Math.hypot(gx, gz);
        if (gDist < 0.04) {
          this.guideActive = false;
        } else {
          const step = Math.min(gDist, this.guideStepSpeed * dt);
          this.position.x = MathUtils.clamp(this.position.x + (gx / gDist) * step, -PLAYER.BOUNDS_X, PLAYER.BOUNDS_X);
          this.position.z = MathUtils.clamp(this.position.z + (gz / gDist) * step, PLAYER.BOUNDS_Z_MIN, PLAYER.BOUNDS_Z_MAX);
        }
      }
    } else {
      const minX = this.serveBounds ? this.serveBounds.minX : -PLAYER.BOUNDS_X;
      const maxX = this.serveBounds ? this.serveBounds.maxX : PLAYER.BOUNDS_X;
      const minZ = this.serveBounds ? this.serveBounds.minZ : PLAYER.BOUNDS_Z_MIN;
      const maxZ = this.serveBounds ? this.serveBounds.maxZ : PLAYER.BOUNDS_Z_MAX;
      const nextX = this.position.x + this.velocity.x * dt;
      const nextZ = this.position.z + this.velocity.z * dt;
      if (nextX >= maxX) {
        this.position.x = maxX;
        if (this.velocity.x > 0) this.velocity.x = 0;
      } else if (nextX <= minX) {
        this.position.x = minX;
        if (this.velocity.x < 0) this.velocity.x = 0;
      } else {
        this.position.x = nextX;
      }
      if (nextZ >= maxZ) {
        this.position.z = maxZ;
        if (this.velocity.z > 0) this.velocity.z = 0;
      } else if (nextZ <= minZ) {
        this.position.z = minZ;
        if (this.velocity.z < 0) this.velocity.z = 0;
      } else {
        this.position.z = nextZ;
      }
    }

    // Auto-preparation & intelligent grip switching when shuttle approaches player
    let desiredPrep: SkeletonPose | null = null;
    if (!this.activeStroke && !this.grip.manualOverrideGrip) {
      if (shuttle.active && shuttle.velocity.z > 0.25 && shuttle.lastHitter !== 'player') {
        const pred = shuttle.predictTrajectory(2.0);
        const targetPos = pred.landingPos;
        const sideDx = targetPos.x - this.position.x;
        const isBH = sideDx < -0.25;
        let autoGrip: GripType = isBH ? 'backhand_thumb' : 'forehand_v';

        if (this.chargeIntent === 'drop_net') {
          desiredPrep = isBH ? PREP_POSES.bh_net : PREP_POSES.fh_net;
        } else if (
          this.chargeIntent === 'smash_drive' &&
          (shuttle.position.y > 1.75 || pred.points.some((p) => p.y > 2.3))
        ) {
          desiredPrep = isBH ? PREP_POSES.bh_overhead : PREP_POSES.fh_overhead;
        } else if (targetPos.z < 2.25) {
          desiredPrep = isBH ? PREP_POSES.bh_net : PREP_POSES.fh_net;
        } else if (shuttle.position.y > 1.95 || pred.points.some((p) => p.y > 2.6)) {
          desiredPrep = isBH ? PREP_POSES.bh_overhead : PREP_POSES.fh_overhead;
        } else {
          desiredPrep = isBH ? PREP_POSES.bh_drive : PREP_POSES.fh_drive;
        }
        this.grip.setTargetGrip(autoGrip);
      } else {
        this.grip.setTargetGrip('relaxed_ready');
      }
    }

    if (desiredPrep) {
      this.currentPrepPose = desiredPrep;
      const rampRate = this.chargeIntent !== null ? 8.5 : 5.2;
      this.prepBlend = Math.min(1, this.prepBlend + dt * rampRate);
    } else {
      this.prepBlend = Math.max(0, this.prepBlend - dt * 4.5);
    }

    // Build stroke footwork context so grounded strokes stay world-locked with real scissor-kick & lunge plants
    const strokeIsAirborne = Boolean(
      this.activeStroke && (this.isDiving || this.activeStroke.id === 'fh_jump_smash')
    );
    const strokeFootworkCtx: StrokeFootworkContext | undefined =
      this.activeStroke && !this.activeVideoClip
        ? {
            strokeId: this.activeStroke.id,
            strokeU: this.strokeU,
            impactU: this.activeMocapImpactU ?? this.activeStroke.impactU,
            prepU: this.activeStroke.prepU,
            contactWorldPos: this.hasPlannedImpact ? this.plannedImpactTarget : null,
            isAirborne: strokeIsAirborne,
          }
        : undefined;

    // Compute authentic world-space foot-locking IK badminton footwork!
    const fwOut = this.footwork.update(
      dt,
      this.position,
      this.velocity.x,
      this.velocity.z,
      inputLen > 0.08,
      1,
      strokeFootworkCtx
    );
    const locoPose: SkeletonPose = fwOut.pose;
    if (this.footwork.mode !== this.lastFootworkMode) {
      this.lastFootworkMode = this.footwork.mode;
      if (!this.activeStroke) {
        this.inertializer.triggerTransition(0.15);
      }
    }

    // Advance active stroke & fire shuttle physics right at impactU (or mocap/video binding impactU)!
    let targetPose: SkeletonPose;
    if (this.activeStroke) {
      this.serveBlend = 0;
      const spec = this.activeStroke;
      const clipDuration = this.activeMocapDuration ?? this.activeStrokeDuration;
      const impactTarget = this.activeMocapImpactU ?? spec.impactU;
      const effectiveDur =
        !this.activeMocapDuration && spec.id === 'fh_jump_smash' && this.strokeU > impactTarget
          ? Math.max(clipDuration, spec.duration * 0.92)
          : clipDuration;
      this.strokeU += dt / Math.max(0.12, effectiveDur);

      const canWhoosh = this.impactPending || !this.hasPlannedImpact;
      if (this.whooshPending && canWhoosh && this.strokeU >= Math.max(0.18, impactTarget - 0.11)) {
        this.whooshPending = false;
        this.onSwingWhoosh?.(this.pendingShotType);
      }

      if (this.strokeU >= 1.0) {
        this.inertializer.triggerTransition(this.isDiving ? 0.28 : 0.22);
        if (this.isDiving || this.pendingQuality === 'stretch' || this.pendingIsJump) {
          this.recoveryTimer = 0.24;
        }
        this.isDiving = false;
        this.guideActive = false;
        this.hasPlannedImpact = false;
        this.activeStroke = null;
        this.activeVideoClip = null;
        this.activeMocapDuration = null;
        this.activeMocapImpactU = null;
        this.strokeU = 0;
        this.legIkBlend = Math.min(1, this.legIkBlend + dt / 0.18);
        targetPose = locoPose;
      } else if (this.activeVideoClip) {
        targetPose = sampleRecordedPoseClip(this.activeVideoClip, this.strokeU);
        this.legIkBlend = 0;
      } else {
        targetPose = sampleStrokePose(spec, this.strokeU);
        const nowAirborne = this.isDiving || spec.id === 'fh_jump_smash';
        if (nowAirborne) {
          this.legIkBlend = Math.max(0, this.legIkBlend - dt / 0.09);
          this.footwork.syncFeetNear(this.position, 1, dt);
        } else {
          // Keep feet cleanly world-locked throughout ALL grounded strokes!
          this.legIkBlend = 1.0;
        }
      }
    } else if (this.isServeReady) {
      this.serveBlend = Math.min(1, this.serveBlend + dt * 7.5);
      this.grip.setTargetGrip('forehand_v');
      if (inputLen < 0.08) {
        this.legIkBlend = Math.min(1, this.legIkBlend + dt / 0.18);
        targetPose = blendPoses(locoPose, SERVE_READY_POSE, this.serveBlend);
      } else {
        this.legIkBlend = Math.min(1, this.legIkBlend + dt / 0.18);
        targetPose = blendUpperBody(locoPose, SERVE_READY_POSE, this.serveBlend * 0.92);
      }
    } else if (this.currentPrepPose && this.prepBlend > 0.01) {
      this.serveBlend = 0;
      this.legIkBlend = Math.min(1, this.legIkBlend + dt / 0.18);
      targetPose = blendUpperBody(locoPose, this.currentPrepPose, this.prepBlend);
    } else {
      this.serveBlend = 0;
      this.legIkBlend = Math.min(1, this.legIkBlend + dt / 0.18);
      targetPose = locoPose;
    }

    const activeLegIK: LegIKFrame | undefined =
      this.legIkBlend > 0.01 ? { ...fwOut.legIK, weight: this.legIkBlend } : undefined;

    // Integrate post-impact damped wrist/racket recoil spring + torsional frame-mishit spring
    const kRec = 420;
    const cRec = 2 * Math.sqrt(kRec) * 0.62;
    const recDt = Math.min(dt, 1 / 60);
    this.recoilVel += (-kRec * this.recoilAngle - cRec * this.recoilVel) * recDt;
    this.recoilAngle = MathUtils.clamp(this.recoilAngle + this.recoilVel * recDt, -0.22, 0.14);

    const kTor = 360;
    const cTor = 2 * Math.sqrt(kTor) * 0.52;
    this.torsionRecoilVel += (-kTor * this.torsionRecoilAngle - cTor * this.torsionRecoilVel) * recDt;
    this.torsionRecoilAngle = MathUtils.clamp(
      this.torsionRecoilAngle + this.torsionRecoilVel * recDt,
      -0.26,
      0.26
    );

    if (Math.abs(this.recoilAngle) > 1e-4 || Math.abs(this.torsionRecoilAngle) > 1e-4) {
      targetPose = {
        ...targetPose,
        rForearmTwist: targetPose.rForearmTwist + this.torsionRecoilAngle,
        rWristRot: [
          targetPose.rWristRot[0] + this.recoilAngle,
          targetPose.rWristRot[1],
          targetPose.rWristRot[2] + this.torsionRecoilAngle * 0.48,
        ],
      };
    }

    // Context-driven continuous body modulation (low lunge depth, wide reach tilt, arrival urgency)
    let rawLow = 0;
    let rawWide = 0;
    let rawUrg = 0;
    let sideSign = 1;
    const isOverheadStroke = Boolean(
      this.activeStroke &&
        (this.activeStroke.id === 'fh_clear' ||
          this.activeStroke.id === 'fh_smash' ||
          this.activeStroke.id === 'fh_jump_smash' ||
          this.activeStroke.id === 'fh_drop' ||
          this.activeStroke.id === 'bh_clear' ||
          this.activeStroke.id === 'bh_drop')
    );
    if (!this.activeVideoClip && !this.isDiving) {
      let refPos: Vector3 | null = null;
      if (this.activeStroke && this.hasPlannedImpact) {
        refPos = this.plannedImpactTarget;
      } else if (this.prepBlend > 0.1 && shuttle.active && shuttle.lastHitter !== 'player') {
        refPos = shuttle.position;
      }
      if (refPos) {
        const dxRef = refPos.x - this.position.x;
        const distXZ = Math.hypot(dxRef, refPos.z - this.position.z);
        sideSign = dxRef >= 0 ? 1 : -1;
        rawLow = isOverheadStroke ? 0 : MathUtils.clamp((1.22 - refPos.y) / 0.72, 0, 1);
        rawWide = MathUtils.clamp((Math.abs(dxRef) - 0.38) / 0.68, 0, 1);
        rawUrg = MathUtils.clamp(
          (distXZ - 0.52) / 0.62 + MathUtils.clamp((shuttle.getSpeedKmh() - 160) / 180, 0, 0.5),
          0,
          1
        );
      }
    }
    const ctxLerp = 1 - Math.exp(-Math.max(1e-4, dt) / 0.065);
    this.ctxLowDepth += (rawLow - this.ctxLowDepth) * ctxLerp;
    this.ctxWideStretch += (rawWide - this.ctxWideStretch) * ctxLerp;
    this.ctxUrgency += (rawUrg - this.ctxUrgency) * ctxLerp;

    if (!this.activeVideoClip && !this.isDiving && (this.ctxLowDepth > 0.01 || this.ctxWideStretch > 0.01 || this.ctxUrgency > 0.01)) {
      const modDrop = isOverheadStroke ? 0 : 0.055 * this.ctxLowDepth + 0.03 * this.ctxUrgency;
      targetPose = {
        ...targetPose,
        hipOffsetY: targetPose.hipOffsetY - modDrop,
        hipOffsetX: targetPose.hipOffsetX + sideSign * 0.055 * this.ctxWideStretch,
        spineRot: [
          targetPose.spineRot[0] - 0.13 * this.ctxLowDepth,
          targetPose.spineRot[1],
          targetPose.spineRot[2] - sideSign * 0.10 * this.ctxWideStretch,
        ],
        chestRot: [
          targetPose.chestRot[0],
          targetPose.chestRot[1],
          targetPose.chestRot[2] - sideSign * 0.08 * this.ctxWideStretch,
        ],
        headRot: [
          targetPose.headRot[0] + 0.15 * this.ctxLowDepth,
          targetPose.headRot[1],
          targetPose.headRot[2],
        ],
        lShoulderRot: [
          targetPose.lShoulderRot[0] - 0.22 * this.ctxLowDepth,
          targetPose.lShoulderRot[1],
          targetPose.lShoulderRot[2] - 0.24 * this.ctxLowDepth,
        ],
      };
    }

    if (!this.activeVideoClip && !this.isDiving) {
      targetPose = this.posture.apply(targetPose, {
        dt,
        playerPos: this.position,
        velocity: this.velocity,
        isStroking: Boolean(this.activeStroke),
        shuttlePos: this.isServeReady ? null : shuttle.active ? shuttle.position : null,
        shuttleVelocity: this.isServeReady ? null : shuttle.active ? shuttle.velocity : null,
        isServeReady: this.isServeReady,
      });
    }

    // C1-continuous Pose Inertialization (zero velocity pops between run/lunge/smash/dive/recover!)
    let omega = 18;
    if (this.activeStroke) {
      const impU = this.activeMocapImpactU ?? this.activeStroke.impactU;
      const inWhipWindow = this.strokeU >= impU - 0.16 && this.strokeU <= impU + 0.14;
      omega = inWhipWindow ? 54 : 36;
    }
    this.currentPose = this.inertializer.update(targetPose, dt, omega);
    this.lastLegIK = activeLegIK;

    // Build exact analytical 2-Bone Right-Arm IK target during live strokes
    let armIK: ArmIKTarget | undefined = undefined;
    if (this.activeStroke && this.hasPlannedImpact && !this.activeVideoClip && !this.isDiving) {
      const impactTarget = this.activeMocapImpactU ?? this.activeStroke.impactU;
      let aimW = 0;
      if (this.strokeU <= impactTarget) {
        const span = Math.max(0.04, impactTarget - this.activeStrokeStartU);
        const t = MathUtils.clamp((this.strokeU - this.activeStrokeStartU) / span, 0, 1);
        aimW = t * t * (3 - 2 * t);
      } else {
        const t = MathUtils.clamp((this.strokeU - impactTarget) / 0.15, 0, 1);
        aimW = 1 - t * t * (3 - 2 * t);
      }
      if (aimW > 0.02) {
        const liveTarget = this.impactPending && shuttle.active
          ? this.plannedImpactTarget.clone().lerp(shuttle.position, aimW)
          : this.plannedImpactTarget.clone();
        const shotDir = this.pendingAim.clone().sub(liveTarget);
        if (shotDir.lengthSq() > 1e-4) shotDir.normalize();
        armIK = {
          contactWorldPos: liveTarget,
          weight: aimW,
          category: classifyArmCategory(this.activeStroke.id),
          shotDirWorld: shotDir,
          forearmTwist: this.currentPose.rForearmTwist,
        };
      }
    }

    const gripState = this.grip.update(dt, this.currentPose.fingerSqueeze);
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    this.rig.root.position.copy(this.position);
    this.rig.updateLocomotion?.(
      this.footwork.mode,
      dt,
      Boolean(this.activeStroke),
      this.velocity.x,
      this.velocity.z,
      speed
    );
    this.rig.applyPose(this.currentPose, gripState, dt, activeLegIK, armIK);
    this.rig.getRacketHeadWorldTransform(this.currHeadPos, this.currHeadQuat);

    if (this.activeStroke && this.impactPending && this.hasPrevHead && dt > 0.0005) {
      const tipSpd = measureRacketHeadTipSpeed(
        this.prevHeadPos,
        this.prevHeadQuat,
        this.currHeadPos,
        this.currHeadQuat,
        dt
      );
      if (tipSpd > this.strokePeakRacketSpeedMs) {
        this.strokePeakRacketSpeedMs = tipSpd;
      }
    }

    // Swept 3D elliptical stringbed + frame contact detection
    if (this.activeStroke && this.impactPending) {
      const impactTarget = this.activeMocapImpactU ?? this.activeStroke.impactU;
      if (
        !this.isDiving &&
        !this.pendingIsSuperSmash &&
        shuttle.active &&
        this.hasPrevHead &&
        this.hasPrevShuttle &&
        this.strokeU >= impactTarget - 0.045 &&
        this.strokeU < impactTarget
      ) {
        const swept = sweepRacketContact(
          { center: this.prevHeadPos, quat: this.prevHeadQuat },
          { center: this.currHeadPos, quat: this.currHeadQuat },
          this.prevShuttlePos,
          shuttle.position,
          dt,
          -1,
          this.archetype?.sweetSpotRadiusScale ?? 1.0
        );
        if (swept) {
          this.strokeU = Math.max(this.strokeU, impactTarget - 0.012);
          this.whooshPending = false;
          this.impactPending = false;
          this.guideActive = false;
          this.fireShuttleAtImpact(shuttle, this.activeStroke, swept);
        }
      }

      if (this.impactPending && this.strokeU >= impactTarget) {
        const prevSample = this.hasPrevHead
          ? { center: this.prevHeadPos, quat: this.prevHeadQuat }
          : { center: this.currHeadPos, quat: this.currHeadQuat };
        const prevBall = this.hasPrevShuttle ? this.prevShuttlePos : shuttle.position;
        const contact = evaluateClosestRacketContact(
          prevSample,
          { center: this.currHeadPos, quat: this.currHeadQuat },
          prevBall,
          shuttle.position,
          dt,
          -1,
          {
            timingOffsetSec: this.pendingTimingOffsetSec,
            quality: this.pendingQuality,
            reachDistXZ: this.pendingReachDistXZ,
            incomingSpeedKmh: this.pendingIncomingSpeedKmh,
            isSuperSmash: this.pendingIsSuperSmash,
            isBackhandOverhead: this.pendingIsBackhandOverhead,
            isDiving: this.isDiving,
            sweetRhoScale: this.archetype?.sweetSpotRadiusScale ?? 1.0,
          }
        );
        this.impactPending = false;
        this.guideActive = false;
        this.fireShuttleAtImpact(shuttle, this.activeStroke, contact);
      }
    }

    this.prevHeadPos.copy(this.currHeadPos);
    this.prevHeadQuat.copy(this.currHeadQuat);
    this.hasPrevHead = true;
    if (shuttle.active) {
      this.prevShuttlePos.copy(shuttle.position);
      this.hasPrevShuttle = true;
    } else {
      this.hasPrevShuttle = false;
    }

    const isLowDive = this.currentPose.hipOffsetY < -0.35;
    this.contactShadow.update(
      this.position.x + (isLowDive ? this.currentPose.hipOffsetX : 0),
      this.position.z + (isLowDive ? this.currentPose.hipOffsetZ : 0),
      this.currentPose.hipOffsetY,
      true,
      isLowDive ? 1.55 : 1.0
    );
  }

  private fireShuttleAtImpact(
    shuttle: ShuttlePhysics,
    spec: StrokeSpec,
    contact?: RacketContactInfo
  ): void {
    // True whiff check: never revive dead shuttles or teleport out-of-range shuttles onto the racket!
    if (!shuttle.active) {
      this.onSwingMiss?.('出拍過慢 · 羽球已落地');
      return;
    }

    const headPos = this.rig.getRacketHeadWorldPosition();
    const liveGap = shuttle.position.distanceTo(headPos);
    const missThreshold = this.isDiving ? 1.35 : 1.08;
    if (liveGap > missThreshold) {
      this.onSwingMiss?.('揮空失誤 · 距離或時機偏差');
      return;
    }

    // Anchor contact strictly within 0.14m of the racket head sweet spot (zero mid-air teleports!)
    this.plannedImpactTarget.copy(headPos);
    const contactPos = contact?.wasSweptHit
      ? contact.point.clone().lerp(headPos, 0.35)
      : shuttle.position.clone().lerp(headPos, 0.55);

    if (contactPos.distanceTo(headPos) > 0.14) {
      const dir = contactPos.clone().sub(headPos).normalize();
      contactPos.copy(headPos).addScaledVector(dir, 0.14);
    }

    contactPos.y = MathUtils.clamp(contactPos.y, 0.36, this.pendingIsJump ? 2.95 : 2.75);
    contactPos.z = Math.max(0.22, contactPos.z);

    const realism: ShotRealismContext = {
      incomingSpeedKmh: Math.max(this.pendingIncomingSpeedKmh, shuttle.getSpeedKmh()),
      playerSpeedMs: Math.max(this.pendingPlayerSpeedMs, Math.hypot(this.velocity.x, this.velocity.z)),
      isBackhandOverhead: this.pendingIsBackhandOverhead,
      isDiving: this.isDiving,
      reachDistXZ: this.pendingReachDistXZ,
      isSuperSmash: this.pendingIsSuperSmash,
      timingOffsetSec: this.pendingTimingOffsetSec,
      contactZone: contact?.zone,
      contactU: contact?.u,
      contactV: contact?.v,
      fatigue01: this.stamina.getModifiers().fatiguePressure,
      smashPowerScale: this.archetype?.smashPowerScale,
    };

    const solved = solveShotVelocity(
      contactPos,
      this.pendingAim,
      this.pendingShotType,
      this.pendingQuality,
      this.pendingIsJump,
      realism
    );

    if (contact) {
      contact.racketSpeedMs = computeEffectiveImpactRacketSpeed(
        Math.max(this.strokePeakRacketSpeedMs, contact.racketSpeedMs),
        solved.speedKmh,
        contact.restitution
      );
    }

    shuttle.launch(contactPos, solved.velocity, 'player', this.pendingShotType);
    this.triggerImpactRecoil(solved.speedKmh, contact, this.pendingIsSuperSmash);

    const qualityLabel = this.pendingIsSuperSmash
      ? '甜蜜點完美重扣'
      : contact?.zone === 'frame'
        ? '拍框擦框 · 球路失控側偏'
        : contact?.zone === 'off_center'
          ? `${TIMING_LABELS[this.pendingQuality]} · 拍面偏心`
          : `${TIMING_LABELS[this.pendingQuality]} · ${solved.errorReason ?? SHOT_PROFILES[this.pendingShotType].label}`;

    this.onShotFired({
      strokeLabel: this.pendingIsSuperSmash ? '超級殺球 SUPER SMASH' : `${spec.label}`,
      shotType: this.pendingShotType,
      gripInfo: this.grip.getInfo(),
      speedKmh: solved.speedKmh,
      quality: this.pendingQuality,
      qualityLabel,
      netClearance: solved.netClearance,
      contactPos: contactPos.clone(),
      launchVel: solved.velocity.clone(),
      isJump: this.pendingIsJump,
      isSuperSmash: this.pendingIsSuperSmash,
      contactInfo: contact,
    });
    this.pendingIsSuperSmash = false;

    // Keep unused intent lint-clean (available for future spin/slice modifiers)
    void this.pendingIntent;
  }
}
