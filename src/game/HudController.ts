import {
  CAMERA_MODE_LABELS,
  type CameraMode,
  type DrillMode,
} from '../config/constants.ts';
import type { JointAnglesReadout } from '../character/BiomechanicsOverlay.ts';
import { type GripInfo } from '../character/GripSystem.ts';
import type { FootworkAssistMode, ShotContextReadout } from '../character/PlayerController.ts';
import { type LocomotionMocapBinding, type LocomotionSlot, type MocapBinding } from '../character/RigAdapter.ts';
import { STROKE_LIBRARY, type StrokeId } from '../character/StrokeKinematics.ts';
import type { RacketContactInfo } from '../physics/RacketContact.ts';
import { AI_DIFFICULTIES, AI_STYLES, type AiDifficultyId, type AiStyleId } from './AiProfiles.ts';
import type { BwfScoreSnapshot } from './BwfRules.ts';
import { PLAYER_ARCHETYPES, type PlayerArchetypeId } from './PlayerArchetypes.ts';
import type { ReplayFocus, ReplayMode, ReplayStateInfo } from './ReplaySystem.ts';
import type { StaminaMetrics, StaminaSnapshot } from './StaminaSystem.ts';

export type PoseLabCamPreset = 'side' | 'front' | 'grip';
export type PoseLabSelection = StrokeId | 'ready' | 'fw_split' | 'fw_chasse' | 'fw_rear' | 'fw_lunge' | 'fw_bh_lunge';

export interface HudCallbacks {
  onSelectMode: (mode: DrillMode) => void;
  onCycleCamera: () => void;
  onCycleSlowMo: () => void;
  onTogglePause: () => void;
  onCycleGripPreview: () => void;
  onToggleHelpers: () => void;
  onToggleSweetSpot?: () => void;
  onToggleSmartAssist?: () => void;
  onCycleAssistMode?: () => void;
  onToggleHalfSpeed?: () => void;
  onToggleBioSkeleton?: () => void;
  onToggleBioAngles?: () => void;
  onToggleBioTrail?: () => void;
  onMobileWelcomeSelect?: (choice: 'manual' | 'assist' | 'demo') => void;
  onInstallPwa?: () => void;
  onToggleAutoHighlight?: () => void;
  onHighlightSkip?: () => void;
  onHighlightInspect?: () => void;
  onResetFeed: () => void;
  onToggleReplay: () => void;
  onToggleAudio: () => void;
  onToggleTouchMode?: () => void;
  onVolumeChange: (vol01: number) => void;
  onVolumeCommit?: () => void;
  onTogglePoseLab: () => void;
  onClosePoseLab: () => void;
  onPoseLabSelectStroke: (stroke: PoseLabSelection) => void;
  onPoseLabPhaseChange: (u: number) => void;
  onPoseLabTogglePlay: () => void;
  onPoseLabCamPreset: (preset: PoseLabCamPreset) => void;
  onToggleMocapPanel: () => void;
  onCloseMocapPanel: () => void;
  onSelectPreset: (preset: 'male' | 'female') => void;
  onImportGlbModel: (file: File) => void;
  onRestoreBuiltInRig: () => void;
  onFlipRigFacing: () => void;
  onImportGlbAnim: (file: File) => void;
  onBindMocapClip: (clipName: string, strokeId: StrokeId, impactU: number) => void;
  onPreviewMocapClip: (clipName: string, impactU: number) => void;
  onClearMocapBindings: () => void;
  onBindLocomotionClip: (slot: LocomotionSlot, clipName: string) => void;
  onClearLocomotionBindings: () => void;
  onTrackVideoFile: (file: File, previewCanvas: HTMLCanvasElement) => void;
  onExportVideoJson: (clipName: string) => void;
  onImportVideoJson: (file: File) => void;
  onRematch?: () => void;
  onSwitchToDrills?: () => void;
  onToggleAutoDemo?: () => void;
  onToggleDynamicCam?: () => void;
  onReplayTogglePlay?: () => void;
  onReplayStepFrame?: (delta: number) => void;
  onReplaySeek?: (index: number) => void;
  onReplayCycleSpeed?: () => void;
  onReplayCycleFocus?: () => void;
  onReplayExit?: () => void;
  onSelectAiStyle?: (style: AiStyleId) => void;
  onSelectAiDifficulty?: (difficulty: AiDifficultyId) => void;
  onSelectPlayerArchetype?: (id: PlayerArchetypeId) => void;
  onSelectRigPreset?: (preset: 'male' | 'female' | 'builtin') => void;
  onToggleMatchStats?: () => void;
  onCloseMatchStats?: () => void;
}

export class HudController {
  private readonly gripEl = document.getElementById('hud-grip')!;
  private readonly gripDescEl = document.getElementById('hud-grip-desc')!;
  private readonly phaseEl = document.getElementById('hud-phase')!;
  private readonly launchSpeedEl = document.getElementById('hud-launch-speed')!;
  private readonly liveSpeedEl = document.getElementById('hud-live-speed')!;
  private readonly apexEl = document.getElementById('hud-apex')!;
  private readonly rallyEl = document.getElementById('hud-rally')!;
  private readonly staminaLabEl = document.getElementById('hud-stamina')!;
  private readonly bwfStamP = document.getElementById('bwf-stam-p')!;
  private readonly bwfStamO = document.getElementById('bwf-stam-o')!;
  private readonly bwfTiredP = document.getElementById('bwf-tired-p')!;
  private readonly bwfTiredO = document.getElementById('bwf-tired-o')!;
  private readonly toastEl = document.getElementById('hud-toast')!;
  private readonly toastTitleEl = document.getElementById('hud-toast-title')!;
  private readonly toastSubEl = document.getElementById('hud-toast-sub')!;
  private readonly orbitHintEl = document.getElementById('hud-orbit-hint')!;
  private readonly gamepadDotEl = document.getElementById('hud-gamepad-dot')!;
  private readonly gamepadTextEl = document.getElementById('hud-gamepad-text')!;

  private readonly btnCamera = document.getElementById('btn-camera')!;
  private readonly btnSlowMo = document.getElementById('btn-slowmo')!;
  private readonly btnPause = document.getElementById('btn-pause')!;
  private readonly btnGrip = document.getElementById('btn-grip')!;
  private readonly btnHelpers = document.getElementById('btn-helpers')!;
  private readonly btnSweetSpot = document.getElementById('btn-sweetspot')!;
  private readonly btnSmartAssist = document.getElementById('btn-smart-assist')!;
  private readonly btnMobileAssist = document.getElementById('btn-mobile-assist')!;
  private readonly btnMobileSpeed = document.getElementById('btn-mobile-speed')!;
  private readonly btnAutoHighlight = document.getElementById('btn-auto-highlight')!;
  private readonly highlightBannerEl = document.getElementById('hud-highlight-banner')!;
  private readonly hlMetaEl = document.getElementById('hl-meta')!;
  private readonly hlProgressFillEl = document.getElementById('hl-progress-fill')!;
  private readonly btnHlInspect = document.getElementById('btn-hl-inspect')!;
  private readonly btnHlSkip = document.getElementById('btn-hl-skip')!;
  private readonly chargeMeterEl = document.getElementById('hud-charge-meter')!;
  private readonly chargeLabelEl = document.getElementById('hud-charge-label')!;
  private readonly chargeTimerEl = document.getElementById('hud-charge-timer')!;
  private readonly chargeTrackEl = document.getElementById('hud-charge-track')!;
  private readonly chargeFillEl = document.getElementById('hud-charge-fill')!;
  private readonly replayBioToolsEl = document.getElementById('replay-bio-tools')!;
  private readonly btnBioSkeleton = document.getElementById('btn-bio-skeleton')!;
  private readonly btnBioAngles = document.getElementById('btn-bio-angles')!;
  private readonly btnBioTrail = document.getElementById('btn-bio-trail')!;
  private readonly replayAnglesPillEl = document.getElementById('replay-angles-pill')!;
  private readonly replayZoneLabelEl = document.getElementById('replay-zone-label')!;
  private readonly mobileWelcomeEl = document.getElementById('mobile-welcome-overlay')!;
  private readonly btnMwManual = document.getElementById('btn-mw-manual')!;
  private readonly btnMwAssist = document.getElementById('btn-mw-assist')!;
  private readonly btnMwDemo = document.getElementById('btn-mw-demo')!;
  private readonly btnMwInstall = document.getElementById('btn-mw-install')!;
  private readonly btnPwaInstall = document.getElementById('btn-pwa-install')!;
  private readonly btnFeed = document.getElementById('btn-feed')!;
  private readonly btnAutoDemo = document.getElementById('btn-auto-demo')!;
  private readonly btnDynamicCam = document.getElementById('btn-dynamic-cam')!;
  private readonly btnReplay = document.getElementById('btn-replay')!;
  private readonly btnAudio = document.getElementById('btn-audio')!;
  private readonly btnTouchMode = document.getElementById('btn-touch-mode')!;
  private readonly sliderVolume = document.getElementById('slider-volume') as HTMLInputElement;
  private readonly replayBadgeEl = document.getElementById('hud-replay-badge')!;
  private readonly demoPillEl = document.getElementById('hud-demo-pill')!;
  private readonly btnDemoTakeover = document.getElementById('btn-demo-takeover')!;
  private readonly replayDeckEl = document.getElementById('replay-deck')!;
  private readonly replaySeekEl = document.getElementById('replay-seek') as HTMLInputElement;
  private readonly replayTimeEl = document.getElementById('replay-time')!;
  private readonly btnReplayPlay = document.getElementById('btn-replay-play')!;
  private readonly btnReplayPrev = document.getElementById('btn-replay-prev')!;
  private readonly btnReplayNext = document.getElementById('btn-replay-next')!;
  private readonly btnReplaySpeed = document.getElementById('btn-replay-speed')!;
  private readonly btnReplayFocus = document.getElementById('btn-replay-focus')!;
  private readonly btnReplayExit = document.getElementById('btn-replay-exit')!;
  private readonly btnPoseLab = document.getElementById('btn-poselab')!;
  private readonly poseLabPanel = document.getElementById('pose-lab-panel')!;
  private readonly btnPoseLabClose = document.getElementById('btn-poselab-close')!;
  private readonly btnPoseLabPlay = document.getElementById('btn-poselab-play')!;
  private readonly btnMocap = document.getElementById('btn-mocap')!;
  private readonly mocapPanel = document.getElementById('mocap-panel')!;
  private readonly btnMocapClose = document.getElementById('btn-mocap-close')!;
  private readonly btnPresetMale = document.getElementById('btn-preset-male')!;
  private readonly btnPresetFemale = document.getElementById('btn-preset-female')!;
  private readonly inputGlbModel = document.getElementById('input-glb-model') as HTMLInputElement;
  private readonly inputGlbAnim = document.getElementById('input-glb-anim') as HTMLInputElement;
  private readonly inputVideoTrack = document.getElementById('input-video-track') as HTMLInputElement;
  private readonly inputPoseJson = document.getElementById('input-pose-json') as HTMLInputElement;
  private readonly btnExportJson = document.getElementById('btn-export-json')!;
  private readonly videoTrackCanvas = document.getElementById('video-track-canvas') as HTMLCanvasElement;
  private readonly videoTrackStatus = document.getElementById('video-track-status')!;
  private readonly btnRestoreRig = document.getElementById('btn-restore-rig')!;
  private readonly btnFlipRig = document.getElementById('btn-flip-rig')!;
  private readonly btnClearBindings = document.getElementById('btn-clear-bindings')!;
  private readonly mocapRigStatus = document.getElementById('mocap-rig-status')!;
  private readonly selectMocapClip = document.getElementById('select-mocap-clip') as HTMLSelectElement;
  private readonly selectMocapStroke = document.getElementById('select-mocap-stroke') as HTMLSelectElement;
  private readonly inputMocapImpact = document.getElementById('input-mocap-impact') as HTMLInputElement;
  private readonly btnBindClip = document.getElementById('btn-bind-clip')!;
  private readonly btnPreviewClip = document.getElementById('btn-preview-clip')!;
  private readonly mocapBindingsList = document.getElementById('mocap-bindings-list')!;
  private readonly selectLocoSlot = document.getElementById('select-loco-slot') as HTMLSelectElement;
  private readonly btnBindLoco = document.getElementById('btn-bind-loco')!;
  private readonly btnClearLoco = document.getElementById('btn-clear-loco')!;
  private readonly locoBindingsList = document.getElementById('loco-bindings-list')!;
  private readonly posePhaseSlider = document.getElementById('pose-phase-slider') as HTMLInputElement;
  private readonly posePhasePct = document.getElementById('pose-phase-pct')!;
  private readonly posePhaseName = document.getElementById('pose-phase-name')!;
  private readonly poseStrokeButtons = Array.from(
    document.querySelectorAll('#poselab-strokes button, #poselab-footwork button')
  );
  private readonly poseQuickButtons = Array.from(document.querySelectorAll('.poselab-quick button'));
  private readonly poseCamButtons = Array.from(document.querySelectorAll('.poselab-cams button'));
  private readonly modeButtons = Array.from(document.querySelectorAll('#mode-buttons button'));

  // BWF Broadcast Scoreboard, Drawer, Service Prompt & Match Result Modal
  private readonly bwfScoreboard = document.getElementById('bwf-scoreboard')!;
  private readonly bwfGameLabel = document.getElementById('bwf-game-label')!;
  private readonly bwfEndBadge = document.getElementById('bwf-end-badge')!;
  private readonly bwfCallout = document.getElementById('bwf-callout')!;
  private readonly bwfRally = document.getElementById('bwf-rally')!;
  private readonly bwfServeP = document.getElementById('bwf-serve-p')!;
  private readonly bwfServeO = document.getElementById('bwf-serve-o')!;
  private readonly bwfHistP = document.getElementById('bwf-hist-p')!;
  private readonly bwfHistO = document.getElementById('bwf-hist-o')!;
  private readonly bwfGamesP = document.getElementById('bwf-games-p')!;
  private readonly bwfGamesO = document.getElementById('bwf-games-o')!;
  private readonly bwfPtsP = document.getElementById('bwf-pts-p')!;
  private readonly bwfPtsO = document.getElementById('bwf-pts-o')!;
  private readonly labTelemetryPanel = document.getElementById('lab-telemetry-panel')!;
  private readonly btnMatchMode = document.getElementById('btn-match-mode')!;
  private readonly btnPlayerArchetype = document.getElementById('btn-player-archetype')!;
  private readonly bwfPlayerArch = document.getElementById('bwf-player-arch')!;
  private readonly radarSweetEllipse = document.getElementById('radar-sweet-ellipse');
  private readonly btnAiProfile = document.getElementById('btn-ai-profile')!;
  private readonly panelTr = document.querySelector('.panel-tr') as HTMLElement;
  private readonly btnToolsToggle = document.getElementById('btn-tools-toggle')!;
  private readonly toolsDrawer = document.getElementById('tools-drawer')!;
  private readonly bwfOppName = document.getElementById('bwf-opp-name')!;
  private readonly bwfOppDiff = document.getElementById('bwf-opp-diff')!;
  private readonly matchResultOpp = document.getElementById('match-result-opp')!;
  private readonly aiStyleButtons = Array.from(document.querySelectorAll('#ai-style-buttons button'));
  private readonly aiDiffButtons = Array.from(document.querySelectorAll('#ai-diff-buttons button'));
  private readonly archetypeCards = Array.from(document.querySelectorAll('#player-archetype-cards button'));
  private readonly modalArchetypeButtons = Array.from(document.querySelectorAll('[data-modal-archetype]'));
  private readonly rigPresetButtons = Array.from(document.querySelectorAll('[data-rig-preset]'));
  private readonly btnLabTelemetry = document.getElementById('btn-lab-telemetry')!;
  private readonly btnMatchStats = document.getElementById('btn-match-stats')!;
  private readonly matchStatsPanel = document.getElementById('match-stats-panel')!;
  private readonly btnStatsClose = document.getElementById('btn-stats-close')!;
  private readonly btnOpenStatsFromModal = document.getElementById('btn-open-stats-from-modal')!;
  private readonly statsScorePill = document.getElementById('stats-score-pill')!;
  private readonly stPts = document.getElementById('st-pts')!;
  private readonly stStreak = document.getElementById('st-streak')!;
  private readonly stRallySpeed = document.getElementById('st-rally-speed')!;
  private readonly stSuperAce = document.getElementById('st-super-ace')!;
  private readonly stZoneTotal = document.getElementById('st-zone-total')!;
  private readonly stBarSuper = document.getElementById('st-bar-super')!;
  private readonly stBarSweet = document.getElementById('st-bar-sweet')!;
  private readonly stBarOff = document.getElementById('st-bar-off')!;
  private readonly stBarFrame = document.getElementById('st-bar-frame')!;
  private readonly stCntSuper = document.getElementById('st-cnt-super')!;
  private readonly stCntSweet = document.getElementById('st-cnt-sweet')!;
  private readonly stCntOff = document.getElementById('st-cnt-off')!;
  private readonly stCntFrame = document.getElementById('st-cnt-frame')!;
  private readonly stOppZones = document.getElementById('st-opp-zones')!;
  private readonly stWinnersTotal = document.getElementById('st-winners-total')!;
  private readonly stShotBars = document.getElementById('st-shot-bars')!;
  private readonly stSwitchCount = document.getElementById('st-switch-count')!;
  private readonly stPDrain = document.getElementById('st-p-drain')!;
  private readonly stODrain = document.getElementById('st-o-drain')!;
  private readonly stPMin = document.getElementById('st-p-min')!;
  private readonly stPBursts = document.getElementById('st-p-bursts')!;
  private readonly servePrompt = document.getElementById('hud-serve-prompt')!;
  private readonly serveText = document.getElementById('hud-serve-text')!;
  private readonly matchModal = document.getElementById('match-result-modal')!;
  private readonly matchCard = this.matchModal.querySelector('.match-card') as HTMLElement;
  private readonly matchResultTitle = document.getElementById('match-result-title')!;
  private readonly matchResultSets = document.getElementById('match-result-sets')!;
  private readonly mstatRallies = document.getElementById('mstat-rallies')!;
  private readonly mstatLongest = document.getElementById('mstat-longest')!;
  private readonly mstatPeak = document.getElementById('mstat-peak')!;
  private readonly mstatAces = document.getElementById('mstat-aces')!;
  private readonly mstatStreak = document.getElementById('mstat-streak')!;
  private readonly mstatSweetRate = document.getElementById('mstat-sweet-rate')!;
  private readonly btnRematch = document.getElementById('btn-rematch')!;
  private readonly btnToDrills = document.getElementById('btn-to-drills')!;
  private readonly contactRadarEl = document.getElementById('contact-radar')!;
  private readonly radarDotEl = document.getElementById('radar-dot')!;
  private readonly radarZoneEl = document.getElementById('radar-zone')!;
  private readonly radarBadgeEl = document.getElementById('radar-badge')!;
  private readonly radarMetricsEl = document.getElementById('radar-metrics')!;

  private toastTimer = 0;
  private showLabTelemetryInMatch = false;

  constructor(callbacks: HudCallbacks) {
    for (const btn of this.modeButtons) {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-mode') as DrillMode;
        callbacks.onSelectMode(mode);
      });
    }
    this.btnMatchMode.addEventListener('click', () => callbacks.onSelectMode('ai'));
    const toggleDrawer = () => {
      const hidden = this.toolsDrawer.classList.toggle('hidden');
      this.panelTr.classList.toggle('drawer-open', !hidden);
      this.btnToolsToggle.textContent = hidden ? '選單 ▾' : '選單 ▴';
      this.btnToolsToggle.classList.toggle('active', !hidden);
      this.btnAiProfile.classList.toggle('active', !hidden);
      this.btnPlayerArchetype.classList.toggle('active', !hidden);
    };
    this.btnPlayerArchetype.addEventListener('click', toggleDrawer);
    this.bwfPlayerArch.addEventListener('click', toggleDrawer);
    this.btnAiProfile.addEventListener('click', toggleDrawer);
    this.btnToolsToggle.addEventListener('click', toggleDrawer);
    for (const btn of this.archetypeCards) {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-archetype') as PlayerArchetypeId;
        if (id) callbacks.onSelectPlayerArchetype?.(id);
      });
    }
    for (const btn of this.modalArchetypeButtons) {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-modal-archetype') as PlayerArchetypeId;
        if (id) callbacks.onSelectPlayerArchetype?.(id);
      });
    }
    for (const btn of this.rigPresetButtons) {
      btn.addEventListener('click', () => {
        const preset = btn.getAttribute('data-rig-preset') as 'male' | 'female' | 'builtin';
        if (preset) callbacks.onSelectRigPreset?.(preset);
      });
    }
    for (const btn of this.aiStyleButtons) {
      btn.addEventListener('click', () => {
        const style = btn.getAttribute('data-ai-style') as AiStyleId;
        if (style) callbacks.onSelectAiStyle?.(style);
      });
    }
    for (const btn of this.aiDiffButtons) {
      btn.addEventListener('click', () => {
        const diff = btn.getAttribute('data-ai-diff') as AiDifficultyId;
        if (diff) callbacks.onSelectAiDifficulty?.(diff);
      });
    }
    this.btnLabTelemetry.addEventListener('click', () => {
      this.showLabTelemetryInMatch = !this.showLabTelemetryInMatch;
      this.labTelemetryPanel.classList.toggle('hidden', !this.showLabTelemetryInMatch);
      this.btnLabTelemetry.classList.toggle('active', this.showLabTelemetryInMatch);
    });
    this.btnMatchStats.addEventListener('click', () => callbacks.onToggleMatchStats?.());
    this.btnOpenStatsFromModal.addEventListener('click', () => callbacks.onToggleMatchStats?.());
    this.btnStatsClose.addEventListener('click', () => callbacks.onCloseMatchStats?.());
    this.matchStatsPanel.addEventListener('click', (e) => {
      if (e.target === this.matchStatsPanel) callbacks.onCloseMatchStats?.();
    });
    this.btnRematch.addEventListener('click', () => callbacks.onRematch?.());
    this.btnToDrills.addEventListener('click', () => callbacks.onSwitchToDrills?.());
    this.btnCamera.addEventListener('click', callbacks.onCycleCamera);
    this.btnSlowMo.addEventListener('click', callbacks.onCycleSlowMo);
    this.btnPause.addEventListener('click', callbacks.onTogglePause);
    this.btnGrip.addEventListener('click', callbacks.onCycleGripPreview);
    this.btnHelpers.addEventListener('click', callbacks.onToggleHelpers);
    this.btnSweetSpot.addEventListener('click', () => callbacks.onToggleSweetSpot?.());
    this.btnSmartAssist.addEventListener('click', () =>
      (callbacks.onCycleAssistMode ?? callbacks.onToggleSmartAssist)?.()
    );
    this.btnMobileAssist.addEventListener('click', () =>
      (callbacks.onCycleAssistMode ?? callbacks.onToggleSmartAssist)?.()
    );
    this.btnMobileSpeed.addEventListener('click', () => callbacks.onToggleHalfSpeed?.());
    this.btnBioSkeleton.addEventListener('click', () => callbacks.onToggleBioSkeleton?.());
    this.btnBioAngles.addEventListener('click', () => callbacks.onToggleBioAngles?.());
    this.btnBioTrail.addEventListener('click', () => callbacks.onToggleBioTrail?.());
    this.btnMwManual.addEventListener('click', () => callbacks.onMobileWelcomeSelect?.('manual'));
    this.btnMwAssist.addEventListener('click', () => callbacks.onMobileWelcomeSelect?.('assist'));
    this.btnMwDemo.addEventListener('click', () => callbacks.onMobileWelcomeSelect?.('demo'));
    this.btnMwInstall.addEventListener('click', () => callbacks.onInstallPwa?.());
    this.btnPwaInstall.addEventListener('click', () => callbacks.onInstallPwa?.());
    this.btnAutoHighlight.addEventListener('click', () => callbacks.onToggleAutoHighlight?.());
    this.btnHlSkip.addEventListener('click', () => callbacks.onHighlightSkip?.());
    this.btnHlInspect.addEventListener('click', () => callbacks.onHighlightInspect?.());
    this.btnFeed.addEventListener('click', callbacks.onResetFeed);
    this.btnAutoDemo.addEventListener('click', () => callbacks.onToggleAutoDemo?.());
    this.btnDemoTakeover.addEventListener('click', () => callbacks.onToggleAutoDemo?.());
    this.btnDynamicCam.addEventListener('click', () => callbacks.onToggleDynamicCam?.());
    this.btnReplay.addEventListener('click', callbacks.onToggleReplay);
    this.btnReplayPlay.addEventListener('click', () => callbacks.onReplayTogglePlay?.());
    this.btnReplayPrev.addEventListener('click', () => callbacks.onReplayStepFrame?.(-1));
    this.btnReplayNext.addEventListener('click', () => callbacks.onReplayStepFrame?.(1));
    this.btnReplaySpeed.addEventListener('click', () => callbacks.onReplayCycleSpeed?.());
    this.btnReplayFocus.addEventListener('click', () => callbacks.onReplayCycleFocus?.());
    this.btnReplayExit.addEventListener('click', () => callbacks.onReplayExit?.());
    this.replaySeekEl.addEventListener('input', () => {
      callbacks.onReplaySeek?.(Number(this.replaySeekEl.value));
    });
    this.btnAudio.addEventListener('click', callbacks.onToggleAudio);
    this.btnTouchMode.addEventListener('click', () => callbacks.onToggleTouchMode?.());
    this.sliderVolume.addEventListener('input', () => {
      callbacks.onVolumeChange(Number(this.sliderVolume.value) / 100);
    });
    this.sliderVolume.addEventListener('change', () => {
      callbacks.onVolumeCommit?.();
    });
    this.btnPoseLab.addEventListener('click', callbacks.onTogglePoseLab);
    this.btnPoseLabClose.addEventListener('click', callbacks.onClosePoseLab);
    this.btnPoseLabPlay.addEventListener('click', callbacks.onPoseLabTogglePlay);
    this.btnMocap.addEventListener('click', callbacks.onToggleMocapPanel);
    this.btnMocapClose.addEventListener('click', callbacks.onCloseMocapPanel);
    this.btnPresetMale.addEventListener('click', () => callbacks.onSelectPreset('male'));
    this.btnPresetFemale.addEventListener('click', () => callbacks.onSelectPreset('female'));
    this.btnRestoreRig.addEventListener('click', callbacks.onRestoreBuiltInRig);
    this.btnFlipRig.addEventListener('click', callbacks.onFlipRigFacing);
    this.btnClearBindings.addEventListener('click', callbacks.onClearMocapBindings);

    this.inputGlbModel.addEventListener('change', () => {
      const file = this.inputGlbModel.files?.[0];
      if (file) callbacks.onImportGlbModel(file);
      this.inputGlbModel.value = '';
    });
    this.inputGlbAnim.addEventListener('change', () => {
      const file = this.inputGlbAnim.files?.[0];
      if (file) callbacks.onImportGlbAnim(file);
      this.inputGlbAnim.value = '';
    });
    this.inputVideoTrack.addEventListener('change', () => {
      const file = this.inputVideoTrack.files?.[0];
      if (file) callbacks.onTrackVideoFile(file, this.videoTrackCanvas);
      this.inputVideoTrack.value = '';
    });
    this.inputPoseJson.addEventListener('change', () => {
      const file = this.inputPoseJson.files?.[0];
      if (file) callbacks.onImportVideoJson(file);
      this.inputPoseJson.value = '';
    });
    this.btnExportJson.addEventListener('click', () => {
      callbacks.onExportVideoJson(this.selectMocapClip.value);
    });
    this.btnBindClip.addEventListener('click', () => {
      const clipName = this.selectMocapClip.value;
      const strokeId = this.selectMocapStroke.value as StrokeId;
      const impactPct = Math.max(10, Math.min(95, Number(this.inputMocapImpact.value) || 56));
      if (clipName) callbacks.onBindMocapClip(clipName, strokeId, impactPct / 100);
    });
    this.btnPreviewClip.addEventListener('click', () => {
      const clipName = this.selectMocapClip.value;
      const impactPct = Math.max(10, Math.min(95, Number(this.inputMocapImpact.value) || 56));
      if (clipName) callbacks.onPreviewMocapClip(clipName, impactPct / 100);
    });
    this.btnBindLoco.addEventListener('click', () => {
      const clipName = this.selectMocapClip.value;
      const slot = this.selectLocoSlot.value as LocomotionSlot;
      if (clipName) callbacks.onBindLocomotionClip(slot, clipName);
    });
    this.btnClearLoco.addEventListener('click', callbacks.onClearLocomotionBindings);

    for (const btn of this.poseStrokeButtons) {
      btn.addEventListener('click', () => {
        const stroke = btn.getAttribute('data-stroke') as PoseLabSelection;
        callbacks.onPoseLabSelectStroke(stroke);
      });
    }
    this.posePhaseSlider.addEventListener('input', () => {
      const pct = Number(this.posePhaseSlider.value);
      callbacks.onPoseLabPhaseChange(pct / 100);
    });
    for (const btn of this.poseQuickButtons) {
      btn.addEventListener('click', () => {
        const pct = Number(btn.getAttribute('data-u'));
        this.posePhaseSlider.value = String(pct);
        callbacks.onPoseLabPhaseChange(pct / 100);
      });
    }
    for (const btn of this.poseCamButtons) {
      btn.addEventListener('click', () => {
        const preset = btn.getAttribute('data-cam') as PoseLabCamPreset;
        callbacks.onPoseLabCamPreset(preset);
      });
    }
  }

  private syncModalOverlayClass(): void {
    const poseOpen = !this.poseLabPanel.classList.contains('hidden');
    const mocapOpen = !this.mocapPanel.classList.contains('hidden');
    const replayOpen = !this.replayDeckEl.classList.contains('hidden');
    const statsOpen = !this.matchStatsPanel.classList.contains('hidden');
    document.body.classList.toggle('overlay-panel-open', poseOpen || mocapOpen || replayOpen || statsOpen);
  }

  public closeToolsDrawer(): void {
    this.toolsDrawer.classList.add('hidden');
    this.panelTr.classList.remove('drawer-open');
    this.btnToolsToggle.textContent = '選單 ▾';
    this.btnToolsToggle.classList.remove('active');
    this.btnAiProfile.classList.remove('active');
    this.btnPlayerArchetype.classList.remove('active');
  }

  public isToolsDrawerOpen(): boolean {
    return !this.toolsDrawer.classList.contains('hidden');
  }

  public setMatchStatsOpen(open: boolean): void {
    if (open) this.closeToolsDrawer();
    this.matchStatsPanel.classList.toggle('hidden', !open);
    this.btnMatchStats.classList.toggle('active', open);
    this.syncModalOverlayClass();
  }

  public isMatchStatsOpen(): boolean {
    return !this.matchStatsPanel.classList.contains('hidden');
  }

  public setPoseLabOpen(open: boolean): void {
    this.poseLabPanel.classList.toggle('hidden', !open);
    this.btnPoseLab.classList.toggle('highlight', open);
    if (open) {
      this.closeToolsDrawer();
      this.mocapPanel.classList.add('hidden');
      this.btnMocap.classList.remove('highlight');
    }
    this.syncModalOverlayClass();
  }

  public setMocapPanelOpen(open: boolean): void {
    this.mocapPanel.classList.toggle('hidden', !open);
    this.btnMocap.classList.toggle('highlight', open);
    if (open) {
      this.closeToolsDrawer();
      this.poseLabPanel.classList.add('hidden');
      this.btnPoseLab.classList.remove('highlight');
    }
    this.syncModalOverlayClass();
  }

  public setMocapRigStatus(text: string): void {
    this.mocapRigStatus.textContent = text;
  }

  public setVideoTrackStatus(text: string, showCanvas = false): void {
    this.videoTrackStatus.textContent = text;
    this.videoTrackCanvas.classList.toggle('hidden', !showCanvas);
  }

  public setMocapClipOptions(clipNames: string[]): void {
    this.selectMocapClip.innerHTML = '';
    if (clipNames.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '（尚未匯入動畫片段）';
      this.selectMocapClip.appendChild(opt);
      return;
    }
    for (const name of clipNames) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      this.selectMocapClip.appendChild(opt);
    }
  }

  public setMocapBindingsList(bindings: MocapBinding[]): void {
    if (bindings.length === 0) {
      this.mocapBindingsList.textContent = '尚未綁定任何動捕片段（實戰預設使用內建生物力學動作）';
      return;
    }
    this.mocapBindingsList.textContent = bindings
      .map((b) => `${STROKE_LIBRARY[b.strokeId].label} ← ${b.clipName} (${Math.round(b.impactU * 100)}%)`)
      .join(' ｜ ');
  }

  public setLocomotionBindingsList(bindings: LocomotionMocapBinding[]): void {
    if (bindings.length === 0) {
      this.locoBindingsList.textContent = '尚未綁定步法動捕片段（實戰預設使用內建 IK 步態＋速度脈衝）';
      return;
    }
    this.locoBindingsList.textContent = bindings
      .map((b) => `${b.slot} ← ${b.clipName}`)
      .join(' ｜ ');
  }

  public setPoseLabState(stroke: PoseLabSelection, u: number, phaseLabel: string): void {
    for (const btn of this.poseStrokeButtons) {
      btn.classList.toggle('active', btn.getAttribute('data-stroke') === stroke);
    }
    const pct = Math.round(u * 100);
    this.posePhaseSlider.value = String(pct);
    this.posePhasePct.textContent = `${pct}%`;
    this.posePhaseName.textContent = phaseLabel;
  }

  public setPoseLabPlaying(playing: boolean): void {
    this.btnPoseLabPlay.textContent = playing ? '暫停播放' : '自動播動作';
    this.btnPoseLabPlay.classList.toggle('highlight', playing);
  }

  public showToast(
    title: string,
    sub: string,
    kind: 'info' | 'in' | 'out' | 'tape' | 'super-smash' = 'info'
  ): void {
    this.toastTitleEl.textContent = title;
    this.toastSubEl.textContent = sub;
    this.toastEl.className = `toast ${kind}`;
    this.toastTimer = 1.9;
  }

  public setActiveMode(mode: DrillMode): void {
    for (const btn of this.modeButtons) {
      btn.classList.toggle('active', btn.getAttribute('data-mode') === mode);
    }
    const isMatch = mode === 'ai';
    this.btnMatchMode.classList.toggle('active', isMatch);
    this.bwfScoreboard.classList.toggle('hidden', !isMatch);
    this.labTelemetryPanel.classList.toggle('hidden', isMatch ? !this.showLabTelemetryInMatch : false);
    if (!isMatch) {
      this.servePrompt.classList.add('hidden');
      this.matchModal.classList.add('hidden');
    }
  }

  public updateScoreboard(snapshot: BwfScoreSnapshot, isMatchMode: boolean): void {
    if (!isMatchMode) {
      this.bwfScoreboard.classList.add('hidden');
      this.servePrompt.classList.add('hidden');
      this.matchModal.classList.add('hidden');
      return;
    }

    this.bwfScoreboard.classList.remove('hidden');
    this.bwfGameLabel.textContent = `第 ${snapshot.gameNumber} 局`;
    this.bwfEndBadge.textContent = snapshot.endsSwapped ? 'B端 ⇄' : 'A端';
    this.bwfEndBadge.classList.toggle('swapped', snapshot.endsSwapped);
    this.bwfPtsP.textContent = String(snapshot.playerPoints);
    this.bwfPtsO.textContent = String(snapshot.opponentPoints);
    this.bwfGamesP.textContent = String(snapshot.playerGames);
    this.bwfGamesO.textContent = String(snapshot.opponentGames);

    this.bwfServeP.classList.toggle('hidden', snapshot.server !== 'player');
    this.bwfServeO.classList.toggle('hidden', snapshot.server !== 'opponent');

    // Past completed game score cells
    this.bwfHistP.innerHTML = '';
    this.bwfHistO.innerHTML = '';
    for (const g of snapshot.completedGames) {
      const cp = document.createElement('span');
      cp.className = `bwf-hist-cell${g.player > g.opponent ? ' won' : ''}`;
      cp.textContent = String(g.player);
      this.bwfHistP.appendChild(cp);

      const co = document.createElement('span');
      co.className = `bwf-hist-cell${g.opponent > g.player ? ' won' : ''}`;
      co.textContent = String(g.opponent);
      this.bwfHistO.appendChild(co);
    }

    // Callout badge (GAME POINT / MATCH POINT / DEUCE / INTERVAL / CHANGE ENDS)
    if (snapshot.callout) {
      this.bwfCallout.textContent = snapshot.callout;
      this.bwfCallout.className = 'bwf-callout';
      if (snapshot.callout === 'MATCH POINT') this.bwfCallout.classList.add('match-point');
      else if (snapshot.callout === 'DEUCE') this.bwfCallout.classList.add('deuce');
      else if (snapshot.callout === 'CHANGE ENDS') this.bwfCallout.classList.add('change-ends');
    } else {
      this.bwfCallout.className = 'bwf-callout hidden';
    }

    // Live rally shot counter
    if (snapshot.phase === 'rally' && snapshot.rallyCount > 0) {
      this.bwfRally.textContent = `${snapshot.rallyCount} 拍`;
      this.bwfRally.classList.remove('hidden');
    } else {
      this.bwfRally.classList.add('hidden');
    }

    // Bottom-center service prompt pill
    if (snapshot.phase === 'player_serve') {
      const boxLabel = snapshot.serveBox === 'right' ? '右區' : '左區';
      this.serveText.textContent = `我方發球（${boxLabel}）`;
      this.servePrompt.className = 'serve-prompt';
    } else if (snapshot.phase === 'opponent_serve') {
      const boxLabel = snapshot.serveBox === 'right' ? '右區' : '左區';
      this.serveText.textContent = `對手準備發球（${boxLabel}）`;
      this.servePrompt.className = 'serve-prompt opp-serve';
    } else {
      this.servePrompt.className = 'serve-prompt hidden';
    }

    // Match result modal
    if (snapshot.phase === 'match_over' && snapshot.winner) {
      const won = snapshot.winner === 'player';
      this.matchCard.classList.toggle('defeat', !won);
      this.matchResultTitle.textContent = won ? '單打勝利' : '單打落敗';
      this.matchResultSets.textContent =
        snapshot.completedGames.map((g) => `${g.player}-${g.opponent}`).join('  ·  ') ||
        `${snapshot.playerPoints}-${snapshot.opponentPoints}`;
      this.mstatRallies.textContent = String(snapshot.stats.totalRallies);
      this.mstatLongest.textContent = `${snapshot.stats.longestRally} 拍`;
      this.mstatPeak.textContent = `${Math.round(snapshot.stats.peakSmashKmh)} km/h`;
      this.mstatAces.textContent = String(snapshot.stats.playerAces);
      this.mstatStreak.textContent = `${snapshot.stats.maxPlayerStreak} 連分`;
      const pz = snapshot.stats.playerContactZones;
      const pTotal = pz.superSweet + pz.sweet + pz.offCenter + pz.frame;
      const sweetRate = pTotal > 0 ? Math.round(((pz.superSweet + pz.sweet) / pTotal) * 100) : 0;
      this.mstatSweetRate.textContent = `${sweetRate}%`;
      this.matchModal.classList.remove('hidden');
    } else {
      this.matchModal.classList.add('hidden');
    }
  }

  public updateMatchStats(
    snapshot: BwfScoreSnapshot,
    playerStam: StaminaMetrics,
    oppStam: StaminaMetrics
  ): void {
    const endLabel = snapshot.endsSwapped ? 'B端 ⇄' : 'A端';
    this.statsScorePill.textContent = `第 ${snapshot.gameNumber} 局 · ${snapshot.playerPoints}-${snapshot.opponentPoints} · ${endLabel}`;
    this.stPts.textContent = `${snapshot.stats.playerPointsWon} / ${snapshot.stats.opponentPointsWon}`;
    this.stStreak.textContent = `${snapshot.stats.maxPlayerStreak} / ${snapshot.stats.maxOpponentStreak}`;
    this.stRallySpeed.textContent = `${snapshot.stats.longestRally} 拍 · ${Math.round(snapshot.stats.peakSmashKmh)} km/h`;
    this.stSuperAce.textContent = `${snapshot.stats.superSmashes} / ${snapshot.stats.playerAces}`;

    const pz = snapshot.stats.playerContactZones;
    const pTotal = pz.superSweet + pz.sweet + pz.offCenter + pz.frame;
    this.stZoneTotal.textContent = `共 ${pTotal} 拍`;
    const pct = (n: number) => (pTotal > 0 ? `${((n / pTotal) * 100).toFixed(1)}%` : '0%');
    this.stBarSuper.style.width = pct(pz.superSweet);
    this.stBarSweet.style.width = pct(pz.sweet);
    this.stBarOff.style.width = pct(pz.offCenter);
    this.stBarFrame.style.width = pct(pz.frame);
    this.stCntSuper.textContent = String(pz.superSweet);
    this.stCntSweet.textContent = String(pz.sweet);
    this.stCntOff.textContent = String(pz.offCenter);
    this.stCntFrame.textContent = String(pz.frame);

    const oz = snapshot.stats.opponentContactZones;
    this.stOppZones.textContent = `AI 命中：甜區 ${oz.sweet} · 偏心 ${oz.offCenter} · 擦框 ${oz.frame}`;

    const sw = snapshot.stats.playerShotWinners;
    const rows: { label: string; count: number; cls: string }[] = [
      { label: '殺球', count: sw.smash, cls: 'fill-smash' },
      { label: '平抽', count: sw.drive, cls: 'fill-drive' },
      { label: '高遠', count: sw.clear, cls: 'fill-clear' },
      { label: '切球', count: sw.drop, cls: 'fill-drop' },
      { label: '網前', count: sw.net, cls: 'fill-net' },
      { label: '挑球', count: sw.lift, cls: 'fill-lift' },
      { label: '發球 ACE', count: sw.ace, cls: 'fill-ace' },
      { label: '對手失誤', count: sw.opponentError, cls: 'fill-err' },
    ];
    const maxCount = Math.max(1, ...rows.map((r) => r.count));
    this.stWinnersTotal.textContent = `總得分 ${snapshot.stats.playerPointsWon}`;
    this.stShotBars.innerHTML = '';
    for (const r of rows) {
      const row = document.createElement('div');
      row.className = 'shot-bar-row';
      const w = (r.count / maxCount) * 100;
      row.innerHTML =
        `<span class="shot-bar-label">${r.label}</span>` +
        `<div class="shot-bar-track"><div class="shot-bar-fill ${r.cls}" style="width:${w.toFixed(1)}%"></div></div>` +
        `<span class="shot-bar-val mono">${r.count}</span>`;
      this.stShotBars.appendChild(row);
    }

    this.stSwitchCount.textContent = `換邊 ${snapshot.stats.sideSwitchCount} 次`;
    this.stPDrain.textContent = `${Math.round(playerStam.totalDrained)}%`;
    this.stODrain.textContent = `${Math.round(oppStam.totalDrained)}%`;
    this.stPMin.textContent = `${Math.round(playerStam.minObserved)}%`;
    this.stPBursts.textContent = `${playerStam.diveCount} / ${playerStam.jumpSmashCount}`;
  }

  public setCameraLabel(mode: CameraMode): void {
    this.btnCamera.textContent = `視角：${CAMERA_MODE_LABELS[mode]} (V)`;
    this.btnCamera.classList.toggle('highlight', mode === 'biomechanics');
  }

  public setSlowMoLabel(scale: number): void {
    this.btnSlowMo.textContent = `速度：${scale.toFixed(scale === 1 ? 1 : 2)}x (T)`;
    this.btnSlowMo.classList.toggle('highlight', scale < 1);
  }

  public setPaused(paused: boolean, cameraMode: CameraMode): void {
    this.btnPause.textContent = paused ? '繼續 (P)' : '暫停 (P)';
    this.btnPause.classList.toggle('highlight', paused);
    this.orbitHintEl.classList.toggle('hidden', !(paused && cameraMode === 'biomechanics'));
  }

  public setGripPreviewLabel(overrideLabel: string | null): void {
    this.btnGrip.textContent = overrideLabel ? `鎖定：${overrideLabel} (G)` : '握拍預覽 (G)';
    this.btnGrip.classList.toggle('highlight', Boolean(overrideLabel));
  }

  public setHelpersEnabled(enabled: boolean): void {
    this.btnHelpers.classList.toggle('active', enabled);
  }

  public setSweetSpotEnabled(enabled: boolean): void {
    this.btnSweetSpot.classList.toggle('active', enabled);
    this.btnSweetSpot.textContent = enabled ? '甜蜜點：開 (B)' : '甜蜜點：關 (B)';
    this.contactRadarEl.classList.toggle('hidden', !enabled);
  }

  public setSmartAssistEnabled(enabled: boolean): void {
    this.setAssistModeLabel(enabled ? 'smart' : 'off');
  }

  public setAssistModeLabel(mode: FootworkAssistMode): void {
    const labelMap: Record<FootworkAssistMode, string> = {
      off: '手動跑位',
      smart: '流暢輔助',
      auto_move: '輔助跑位',
    };
    const label = labelMap[mode];
    const isAssisted = mode !== 'off';
    this.btnSmartAssist.classList.toggle('active', isAssisted);
    this.btnSmartAssist.textContent = `跑位：${label}`;
    this.btnMobileAssist.classList.toggle('active', isAssisted);
    this.btnMobileAssist.classList.toggle('highlight', mode === 'auto_move');
    this.btnMobileAssist.textContent = label;
  }

  public setQuickSpeedLabel(scale: number): void {
    const label = scale <= 0.26 ? '¼×' : scale <= 0.55 ? '½×' : '1×';
    this.btnMobileSpeed.textContent = label;
    this.btnMobileSpeed.classList.toggle('highlight', scale < 0.99);
  }

  public setMobileWelcomeVisible(visible: boolean): void {
    this.mobileWelcomeEl.classList.toggle('hidden', !visible);
  }

  public setPwaInstallAvailable(available: boolean): void {
    this.btnPwaInstall.classList.toggle('hidden', !available);
    this.btnMwInstall.classList.toggle('hidden', !available);
  }

  public setAutoHighlightEnabled(enabled: boolean): void {
    this.btnAutoHighlight.classList.toggle('active', enabled);
    this.btnAutoHighlight.textContent = enabled ? '精彩回放：開' : '精彩回放：關';
  }

  public updateHighlightProgress(progress01: number): void {
    const clamped = Math.max(0, Math.min(1, progress01));
    this.hlProgressFillEl.style.width = `${(clamped * 100).toFixed(1)}%`;
  }

  public updateChargeHud(
    ctx: ShotContextReadout,
    isTouchMode: boolean,
    inRally: boolean
  ): void {
    if (!inRally) {
      this.chargeMeterEl.className = 'charge-meter hidden';
      return;
    }

    if (ctx.charging) {
      this.chargeMeterEl.className = 'charge-meter charging';
      this.chargeTrackEl.classList.remove('hidden');
      this.chargeFillEl.style.width = `${Math.round(ctx.charge01 * 100)}%`;
      this.chargeLabelEl.textContent = ctx.inSweetWindow
        ? '甜區就緒 · 放開'
        : ctx.mode === 'smash_chance'
          ? '跳殺蓄力中'
          : '蓄力架拍中';
      this.chargeTimerEl.textContent = `${Math.round(ctx.charge01 * 100)}%`;
      return;
    }

    if (ctx.isStroking) {
      this.chargeMeterEl.className = 'charge-meter phase-active';
      this.chargeTrackEl.classList.add('hidden');
      this.chargeLabelEl.textContent = `${ctx.courtZone} · ${ctx.phaseLabel}`;
      this.chargeTimerEl.textContent = '';
      return;
    }

    if (ctx.timingDeltaSec !== null) {
      const remSec = Math.max(0, ctx.timingDeltaSec + 0.14);
      const pct = Math.max(0, Math.min(1, ctx.timingProgress01)) * 100;
      this.chargeTrackEl.classList.remove('hidden');
      this.chargeFillEl.style.width = `${pct.toFixed(1)}%`;
      this.chargeTimerEl.textContent = `${remSec.toFixed(2)} s`;

      if (ctx.sweetSpotState === 'super_smash') {
        this.chargeMeterEl.className = 'charge-meter timing-super';
        this.chargeLabelEl.textContent = '超級甜區 · 扣殺';
      } else if (ctx.sweetSpotState === 'sweet_spot') {
        this.chargeMeterEl.className = 'charge-meter timing-sweet';
        this.chargeLabelEl.textContent = '甜區出拍';
      } else if (ctx.sweetSpotState === 'late') {
        this.chargeMeterEl.className = 'charge-meter timing-late';
        this.chargeLabelEl.textContent = '球點偏低 · 快挑';
      } else if (ctx.mode === 'smash_chance') {
        this.chargeMeterEl.className = 'charge-meter timing-approaching chance-smash';
        this.chargeLabelEl.textContent = isTouchMode
          ? '殺球機會 · 按住蓄力'
          : '殺球機會 · 按住右鍵 / K / E';
      } else {
        this.chargeMeterEl.className = 'charge-meter timing-approaching';
        this.chargeLabelEl.textContent = '等待青色甜區';
      }
      return;
    }

    if (ctx.mode === 'smash_chance') {
      this.chargeMeterEl.className = 'charge-meter chance-smash';
      this.chargeTrackEl.classList.add('hidden');
      this.chargeTimerEl.textContent = '';
      this.chargeLabelEl.textContent = isTouchMode
        ? '殺球機會 · 按住蓄力'
        : '殺球機會 · 按住右鍵 / K / E';
      return;
    }

    this.chargeMeterEl.className = 'charge-meter hidden';
  }

  public showContactRadar(
    actor: 'player' | 'ai',
    contact: RacketContactInfo,
    isSuperSmash = false
  ): void {
    const u = Math.max(-1.08, Math.min(1.08, contact.u));
    const v = Math.max(-1.08, Math.min(1.08, contact.v));
    this.radarDotEl.setAttribute('cx', (u * 13.5).toFixed(2));
    this.radarDotEl.setAttribute('cy', (-v * 18.2).toFixed(2));
    this.radarDotEl.classList.remove('hidden');

    const actorLabel = actor === 'player' ? '我方' : 'AI';
    const zoneClass = isSuperSmash
      ? 'zone-super'
      : contact.zone === 'sweet'
        ? 'zone-sweet'
        : contact.zone === 'off_center'
          ? 'zone-off'
          : 'zone-frame';
    const badgeLabel = isSuperSmash
      ? '超級甜區'
      : contact.zone === 'sweet'
        ? '甜區'
        : contact.zone === 'off_center'
          ? '偏心'
          : '擦框';

    this.contactRadarEl.classList.remove('zone-sweet', 'zone-super', 'zone-off', 'zone-frame', 'pulse');
    this.contactRadarEl.classList.add(zoneClass);
    void this.contactRadarEl.offsetWidth; // restart brief pulse cleanly
    this.contactRadarEl.classList.add('pulse');

    this.radarZoneEl.textContent = `${actorLabel} · ${badgeLabel}`;
    this.radarBadgeEl.textContent = badgeLabel;
    this.radarBadgeEl.classList.remove('hidden');
    const sign = contact.faceAngleDeg >= 0 ? '+' : '';
    this.radarMetricsEl.textContent = `${contact.racketSpeedMs.toFixed(1)} m/s · ${sign}${Math.round(contact.faceAngleDeg)}°`;
  }

  public setReplayActive(
    active: boolean,
    mode: ReplayMode = 'manual',
    subtitle?: string
  ): void {
    if (active) this.closeToolsDrawer();
    const isHighlight = active && mode === 'highlight';
    const isManual = active && !isHighlight;
    this.btnReplay.classList.toggle('highlight', active);
    this.btnReplay.textContent = !active
      ? '回放 (C)'
      : isHighlight
        ? '跳過回放 (C)'
        : '結束回放 (C)';
    document.body.classList.toggle('replay-manual-active', isManual);
    this.replayBioToolsEl.classList.toggle('hidden', !isManual);
    this.replayDeckEl.classList.toggle('hidden', !isManual);
    this.highlightBannerEl.classList.toggle('hidden', !isHighlight);
    if (isHighlight) {
      if (subtitle) this.hlMetaEl.textContent = subtitle;
      this.hlProgressFillEl.style.width = '0%';
      this.chargeMeterEl.className = 'charge-meter hidden';
    }
    this.replayBadgeEl.classList.add('hidden');
    this.syncModalOverlayClass();
  }

  public updateReplayBiomechanics(
    zoneLabel: string,
    phaseLabel: string,
    angles: JointAnglesReadout,
    opts: { showSkeleton: boolean; showAngles: boolean; showRacketTrail: boolean }
  ): void {
    this.btnBioSkeleton.classList.toggle('active', opts.showSkeleton);
    this.btnBioAngles.classList.toggle('active', opts.showAngles);
    this.btnBioTrail.classList.toggle('active', opts.showRacketTrail);

    const parts = [zoneLabel, phaseLabel].filter(Boolean);
    this.replayZoneLabelEl.textContent = parts.join(' · ');

    this.replayAnglesPillEl.classList.toggle('hidden', !opts.showAngles);
    if (opts.showAngles) {
      const fmt = (deg: number | null) => (deg === null ? '--°' : `${Math.round(deg)}°`);
      this.replayAnglesPillEl.textContent =
        `右肘 ${fmt(angles.elbowDeg)} · 右髖 ${fmt(angles.hipDeg)} · 右膝 ${fmt(angles.kneeDeg)} · 右踝 ${fmt(angles.ankleDeg)}`;
    }
  }

  public updateReplayDeck(state: ReplayStateInfo): void {
    const maxIdx = Math.max(0, state.total - 1);
    this.replaySeekEl.max = String(maxIdx);
    this.replaySeekEl.value = String(state.index);
    this.replayTimeEl.textContent = `${state.timeSec.toFixed(2)} / ${state.totalSec.toFixed(2)} s`;
    this.btnReplayPlay.textContent = state.paused ? '播放' : '暫停';
    this.btnReplaySpeed.textContent = `${state.speed}×`;
    const focusLabels: Record<ReplayFocus, string> = {
      player: '我方',
      opponent: '對手',
      court: '全場',
    };
    this.btnReplayFocus.textContent = `焦點：${focusLabels[state.focus]}`;
  }

  public setAutoDemoState(active: boolean): void {
    this.btnAutoDemo.classList.toggle('active', active);
    this.btnAutoDemo.textContent = active ? '停止示範 (U)' : 'AI 示範 (U)';
    this.demoPillEl.classList.toggle('hidden', !active);
    document.body.classList.toggle('demo-active', active);
  }

  public setDynamicCamState(enabled: boolean): void {
    this.btnDynamicCam.classList.toggle('active', enabled);
    this.btnDynamicCam.textContent = enabled ? '動態鏡頭：開' : '動態鏡頭：關';
  }

  public updateStamina(playerSnap: StaminaSnapshot, oppSnap: StaminaSnapshot): void {
    const pPct = Math.round(playerSnap.value);
    const oPct = Math.round(oppSnap.value);
    this.bwfStamP.style.width = `${pPct}%`;
    this.bwfStamP.className = `bwf-stam-fill stam-${playerSnap.level}`;
    this.bwfTiredP.classList.toggle('hidden', playerSnap.value >= 32);

    this.bwfStamO.style.width = `${oPct}%`;
    this.bwfStamO.className = `bwf-stam-fill stam-${oppSnap.level}`;
    this.bwfTiredO.classList.toggle('hidden', oppSnap.value >= 32);

    this.staminaLabEl.textContent = `${pPct}%`;
  }

  public setAiProfile(style: AiStyleId, difficulty: AiDifficultyId): void {
    const styleSpec = AI_STYLES[style];
    const diffSpec = AI_DIFFICULTIES[difficulty];
    for (const btn of this.aiStyleButtons) {
      btn.classList.toggle('active', btn.getAttribute('data-ai-style') === style);
    }
    for (const btn of this.aiDiffButtons) {
      btn.classList.toggle('active', btn.getAttribute('data-ai-diff') === difficulty);
    }
    this.bwfOppName.textContent = styleSpec.label;
    this.bwfOppDiff.textContent = diffSpec.label;
    this.bwfOppDiff.className = `bwf-opp-diff diff-${difficulty}`;
    this.btnAiProfile.textContent = `AI：${styleSpec.shortLabel}·${diffSpec.label}`;
    this.matchResultOpp.textContent = `對戰 AI：${styleSpec.label} · ${diffSpec.label}`;
  }

  public setPlayerArchetype(id: PlayerArchetypeId): void {
    const spec = PLAYER_ARCHETYPES[id];
    for (const btn of this.archetypeCards) {
      btn.classList.toggle('active', btn.getAttribute('data-archetype') === id);
    }
    for (const btn of this.modalArchetypeButtons) {
      btn.classList.toggle('active', btn.getAttribute('data-modal-archetype') === id);
    }
    this.btnPlayerArchetype.textContent = `選手：${spec.shortLabel}`;
    this.bwfPlayerArch.textContent = spec.shortLabel;
    this.bwfPlayerArch.className = `bwf-player-arch arch-${id}`;
    if (this.radarSweetEllipse) {
      this.radarSweetEllipse.setAttribute('rx', (6.7 * spec.sweetSpotRadiusScale).toFixed(2));
      this.radarSweetEllipse.setAttribute('ry', (9.1 * spec.sweetSpotRadiusScale).toFixed(2));
    }
  }

  public setRigPresetActive(preset: 'male' | 'female' | 'builtin'): void {
    for (const btn of this.rigPresetButtons) {
      btn.classList.toggle('active', btn.getAttribute('data-rig-preset') === preset);
    }
  }

  public setTouchModeState(enabled: boolean): void {
    this.btnTouchMode.classList.toggle('active', enabled);
    this.btnTouchMode.textContent = enabled ? '觸控：開' : '觸控';
  }

  public setAudioState(unlocked: boolean, muted: boolean, volume01: number): void {
    this.sliderVolume.value = String(Math.round(volume01 * 100));
    if (muted) {
      this.btnAudio.textContent = '音效：靜音 (M)';
      this.btnAudio.classList.remove('highlight', 'active');
    } else if (!unlocked) {
      this.btnAudio.textContent = '開啟音效 (M)';
      this.btnAudio.classList.add('highlight');
      this.btnAudio.classList.remove('active');
    } else {
      this.btnAudio.textContent = '音效：開 (M)';
      this.btnAudio.classList.add('active');
      this.btnAudio.classList.remove('highlight');
    }
  }

  public updateTelemetry(
    realDt: number,
    gripInfo: GripInfo,
    phaseLabel: string,
    launchSpeedKmh: number,
    liveSpeedKmh: number,
    apexY: number,
    rallyCount: number,
    gpConnected: boolean,
    gpName: string
  ): void {
    this.gripEl.textContent = gripInfo.label;
    this.gripEl.className = `value grip-pill ${gripInfo.cssClass}`;
    this.gripDescEl.textContent = gripInfo.description;
    this.phaseEl.textContent = phaseLabel;

    this.launchSpeedEl.textContent = `${Math.round(launchSpeedKmh)} km/h`;
    this.liveSpeedEl.textContent = `${Math.round(liveSpeedKmh)} km/h`;
    this.apexEl.textContent = `${apexY.toFixed(1)} m`;
    this.rallyEl.textContent = `${rallyCount}`;

    if (gpConnected) {
      this.gamepadDotEl.className = 'dot online';
      this.gamepadTextEl.textContent = `已連線手把：${gpName}`;
    } else {
      this.gamepadDotEl.className = 'dot offline';
      this.gamepadTextEl.textContent = '未偵測到手把（支援 Xbox / PS / Switch Pro）';
    }

    if (this.toastTimer > 0) {
      this.toastTimer -= realDt;
      if (this.toastTimer <= 0) {
        this.toastEl.classList.add('hidden');
      }
    }
  }
}
