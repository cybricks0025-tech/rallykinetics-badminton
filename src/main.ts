import './style.css';
import { ACESFilmicToneMapping, type AnimationClip, type Object3D, PCFSoftShadowMap, Scene, WebGLRenderer } from 'three';
import { type CameraMode, type DrillMode, SLOW_MO_LEVELS } from './config/constants.ts';
import { AudioManager } from './core/AudioManager.ts';
import { CameraRig } from './core/CameraRig.ts';
import { InputManager } from './core/InputManager.ts';
import { TouchControls } from './core/TouchControls.ts';
import { ShuttlePhysics } from './physics/ShuttlePhysics.ts';
import { buildBadmintonCourt } from './scene/CourtBuilder.ts';
import { ShuttleVisual } from './scene/ShuttleVisual.ts';
import { BiomechanicsOverlay, getCourtZoneLabel } from './character/BiomechanicsOverlay.ts';
import { FOOTWORK_LABELS, type FootworkPreviewKind } from './character/FootworkSystem.ts';
import { GlbHumanoidRig } from './character/GlbHumanoidRig.ts';
import { GRIP_LIBRARY, type GripType } from './character/GripSystem.ts';
import { type FootworkAssistMode, PlayerController } from './character/PlayerController.ts';
import { type LocomotionSlot, type RecordedPoseClip } from './character/RigAdapter.ts';
import { STROKE_LIBRARY, getStrokePhaseLabel, type StrokeId } from './character/StrokeKinematics.ts';
import { VideoPoseTracker } from './character/VideoPoseTracker.ts';
import { AI_DIFFICULTIES, AI_STYLES, type AiDifficultyId, type AiStyleId } from './game/AiProfiles.ts';
import { AutoDemoPilot } from './game/AutoDemoPilot.ts';
import { HudController, type PoseLabCamPreset, type PoseLabSelection } from './game/HudController.ts';
import { MatchController } from './game/MatchController.ts';
import {
  PLAYER_ARCHETYPES,
  type PlayerArchetypeId,
  isValidPlayerArchetype,
} from './game/PlayerArchetypes.ts';
import { type ReplayFocus, ReplaySystem } from './game/ReplaySystem.ts';

const getViewportSize = () => {
  const vv = window.visualViewport;
  const width = Math.max(1, Math.round(vv?.width ?? window.innerWidth));
  const height = Math.max(1, Math.round(vv?.height ?? window.innerHeight));
  return { width, height };
};
const initialVp = getViewportSize();

const appEl = document.getElementById('app')!;
const renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(initialVp.width, initialVp.height);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = PCFSoftShadowMap;
renderer.toneMapping = ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.18;
appEl.appendChild(renderer.domElement);

const scene = new Scene();
const courtRefs = buildBadmintonCourt(scene, renderer);
const shuttleVisual = new ShuttleVisual(scene, 1.55);
const audio = new AudioManager();
const cameraRig = new CameraRig(initialVp.width / initialVp.height, renderer.domElement);
const input = new InputManager(renderer.domElement);
const TOUCH_PREF_KEY = 'rallykinetics.touchControls';
const touchControls = new TouchControls({
  onStickMove: (x, z) => input.setVirtualStick(x, z),
  onShot: (intent, swipeX) => {
    void audio.unlock().then(() => refreshAudioHud());
    input.triggerVirtualShot(intent, swipeX);
  },
  onShotStart: (intent) => {
    void audio.unlock().then(() => refreshAudioHud());
    input.startVirtualShotHold(intent);
  },
  onShotRelease: (intent, swipeX) => {
    input.releaseVirtualShotHold(intent, swipeX);
  },
  onAimSwipe: (swipeX) => input.setTouchAimSwipe(swipeX),
  onLunge: () => {
    void audio.unlock().then(() => refreshAudioHud());
    input.triggerVirtualLunge();
  },
});
const videoTracker = new VideoPoseTracker();
const replay = new ReplaySystem();
const autoDemo = new AutoDemoPilot();
const bioOverlay = new BiomechanicsOverlay(scene);
const urlParams = new URLSearchParams(window.location.search);
const isMobileQuery = urlParams.get('mobile') === '1';
const isPwaSource = urlParams.get('source') === 'pwa';
const showMobileWelcome = isMobileQuery || (isPwaSource && TouchControls.shouldAutoEnable());

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;

let slowMoIdx = 0;
let isPaused = false;
let hitStopTimer = 0;
let helpersEnabled = true;
let poseLabOpen = false;
let poseLabPlaying = false;
let mocapPanelOpen = false;
let poseLabStroke: PoseLabSelection = 'ready';
let poseLabU = 0.56;
let autoHighlightEnabled = true;
let pendingHighlight: {
  delaySec: number;
  focus: ReplayFocus;
  subtitle: string;
  durationSec: number;
} | null = null;

// Forward declare match & hud so event callbacks stay strongly typed
let hud: HudController;
let match: MatchController;

const shuttle = new ShuttlePhysics({
  onBounce: (pos, isIn, lastHitter) => {
    audio.playBounce();
    match.notifyBounce(pos, isIn, lastHitter);
  },
  onNetHit: (pos) => {
    audio.playNetHit();
    courtRefs.triggerNetRipple(
      pos.x,
      pos.y,
      shuttle.velocity.z <= 0 ? 1 : -1,
      Math.min(1.3, 0.5 + shuttle.getSpeedKmh() / 160)
    );
    match.notifyNetHit(shuttle.lastHitter);
  },
  onNetTape: (pos) => {
    audio.playNetTape();
    courtRefs.triggerNetRipple(pos.x, pos.y, shuttle.velocity.z >= 0 ? 1 : -1, 0.62);
    match.notifyNetTape();
  },
});

const player = new PlayerController(
  scene,
  (result) => {
    audio.playHit(
      result.shotType,
      result.quality,
      1.0,
      result.speedKmh,
      result.isSuperSmash,
      result.contactInfo?.zone
    );
    if (result.contactInfo) {
      hud.showContactRadar('player', result.contactInfo, result.isSuperSmash);
    }
    const zone = result.contactInfo?.zone ?? 'sweet';
    shuttleVisual.triggerImpactBurst(
      result.contactPos,
      result.shotType,
      result.quality,
      result.launchVel,
      result.isSuperSmash,
      zone,
      1.0
    );
    const dirLen = Math.hypot(result.launchVel.x, result.launchVel.z);
    const dirX = dirLen > 1e-4 ? result.launchVel.x / dirLen : 0;
    const dirZ = dirLen > 1e-4 ? result.launchVel.z / dirLen : -1;

    if (result.isSuperSmash) {
      hitStopTimer = 0.042;
      cameraRig.triggerImpactKick(1.22, dirX, dirZ, 'punch');
      input.triggerRumble(1.0, 0.72, 135);
    } else if (zone === 'frame') {
      hitStopTimer = 0.014;
      cameraRig.triggerImpactKick(0.55, dirX, dirZ, 'jar');
      input.triggerRumble(0.24, 0.76, 80);
    } else if (result.shotType === 'smash') {
      const zScale = zone === 'off_center' ? 0.62 : 1.0;
      hitStopTimer = (result.quality === 'perfect' ? 0.030 : 0.018) * zScale;
      cameraRig.triggerImpactKick((result.isJump ? 0.98 : 0.80) * zScale, dirX, dirZ, 'punch');
      input.triggerRumble(0.86 * zScale, 0.48 * zScale, 95);
    } else if (result.shotType === 'drive') {
      const zScale = zone === 'off_center' ? 0.60 : 1.0;
      hitStopTimer = (result.speedKmh >= 175 ? 0.020 : 0.014) * zScale;
      cameraRig.triggerImpactKick(0.46 * zScale, dirX, dirZ, 'punch');
      input.triggerRumble(0.42 * zScale, 0.30 * zScale, 60);
    } else if (result.shotType === 'clear' || result.shotType === 'lift') {
      const zScale = zone === 'off_center' ? 0.60 : 1.0;
      hitStopTimer = (result.quality === 'perfect' ? 0.016 : 0.008) * zScale;
      cameraRig.triggerImpactKick(0.34 * zScale, dirX, dirZ, 'punch');
      input.triggerRumble(0.34 * zScale, 0.22 * zScale, 55);
    } else if (result.shotType === 'drop') {
      hitStopTimer = zone === 'sweet' && result.quality === 'perfect' ? 0.007 : 0;
      cameraRig.triggerImpactKick(0.14, dirX, dirZ, 'punch');
      input.triggerRumble(0.12, 0.18, 38);
    } else {
      hitStopTimer = 0;
      input.triggerRumble(0.06, 0.14, 28);
    }
    // Only advance rally shot counter for return strokes (serves manage rallyCount in handlePlayerServe)
    if (!result.qualityLabel.startsWith('發球')) {
      replay.markClimax(
        'player',
        result.isSuperSmash ? 3 : result.isJump || result.shotType === 'smash' ? 2 : 1
      );
      match.notifyPlayerShot(
        result.speedKmh,
        result.shotType,
        result.contactInfo?.zone,
        result.isSuperSmash
      );
    }
    if (result.isSuperSmash) {
      hud.showToast(
        `超級殺球 · ${Math.round(result.speedKmh)} km/h`,
        `${result.gripInfo.shortLabel} · 甜蜜點完美重扣`,
        'super-smash'
      );
    } else if (result.contactInfo?.zone === 'frame') {
      hud.showToast(
        `拍框擦框 · ${Math.round(result.speedKmh)} km/h`,
        '拍框邊緣擊中 · 球路失控側偏',
        'out'
      );
    } else {
      hud.showToast(
        `${result.strokeLabel} · ${Math.round(result.speedKmh)} km/h`,
        `${result.gripInfo.shortLabel} · ${result.qualityLabel}`,
        result.quality === 'perfect' ? 'in' : 'tape'
      );
    }
  },
  () => audio.playShoeSqueak(),
  (shotType) => audio.playSwingWhoosh(shotType),
  (reason) => hud.showToast('揮空 MISS', reason, 'out')
);

const applyMode = (mode: DrillMode) => {
  pendingHighlight = null;
  replay.resetRallyMarkers();
  player.resetHome();
  match.setMode(mode, shuttle);
  hud.setActiveMode(mode);
  hud.updateScoreboard(match.rules.getSnapshot(), mode === 'ai');
  touchControls.setServeMode(match.isWaitingForPlayerServe());
  syncTouchSuppression();
};

const syncTouchSuppression = () => {
  const matchOver = match?.mode === 'ai' && match?.rules.phase === 'match_over';
  const statsOpen = hud ? hud.isMatchStatsOpen() : false;
  touchControls.setSuppressed(
    poseLabOpen || mocapPanelOpen || replay.isActive() || statsOpen || Boolean(matchOver)
  );
};

const refreshMatchStatsUi = () => {
  hud.updateMatchStats(
    match.rules.getSnapshot(),
    player.stamina.getMetrics(),
    match.getOpponentStaminaMetrics()
  );
};

const setMatchStatsOpen = (open: boolean) => {
  hud.setMatchStatsOpen(open);
  if (open) {
    refreshMatchStatsUi();
  }
  syncTouchSuppression();
};

const toggleMatchStats = () => {
  setMatchStatsOpen(!hud.isMatchStatsOpen());
};

const setTouchMode = (enabled: boolean, persist = true) => {
  input.setTouchMode(enabled);
  touchControls.setEnabled(enabled);
  hud.setTouchModeState(enabled);
  touchControls.setServeMode(match.isWaitingForPlayerServe());
  syncTouchSuppression();
  if (persist) {
    try {
      localStorage.setItem(TOUCH_PREF_KEY, enabled ? '1' : '0');
    } catch {
      // Ignore storage failures in restricted contexts
    }
  }
};

const toggleTouchMode = () => {
  setTouchMode(!input.isTouchMode(), true);
};

const cycleCamera = () => {
  const mode = cameraRig.cycleMode();
  hud.setCameraLabel(mode);
  hud.setPaused(isPaused, mode);
};

const cycleSlowMo = () => {
  slowMoIdx = (slowMoIdx + 1) % SLOW_MO_LEVELS.length;
  const scale = SLOW_MO_LEVELS[slowMoIdx];
  hud.setSlowMoLabel(scale);
  hud.setQuickSpeedLabel(scale);
};

const toggleHalfSpeed = () => {
  const halfIdx = SLOW_MO_LEVELS.findIndex((s) => Math.abs(s - 0.5) < 0.05);
  const current = SLOW_MO_LEVELS[slowMoIdx];
  slowMoIdx = current < 0.99 || halfIdx < 0 ? 0 : halfIdx;
  const scale = SLOW_MO_LEVELS[slowMoIdx];
  hud.setSlowMoLabel(scale);
  hud.setQuickSpeedLabel(scale);
  hud.showToast(scale < 0.99 ? '半速觀察模式：½×' : '標準速度：1×', '可隨時切換觀察步法與揮拍細節', 'info');
};

const togglePause = () => {
  isPaused = !isPaused;
  hud.setPaused(isPaused, cameraRig.mode);
};

const cycleGripPreview = () => {
  const override = player.grip.cycleManualPreview();
  hud.setGripPreviewLabel(override ? GRIP_LIBRARY[override].shortLabel : null);
  if (override && cameraRig.mode !== 'biomechanics') {
    hud.showToast(`握拍鎖定：${GRIP_LIBRARY[override].shortLabel}`, '按 V 切換至「握拍/動作特寫」視角可近距離旋轉檢視八角柄', 'info');
  }
};

const SWEET_SPOT_PREF_KEY = 'rallykinetics.sweetSpot';
const setSweetSpot = (enabled: boolean, persist = true) => {
  player.setSweetSpotEnabled(enabled);
  hud.setSweetSpotEnabled(enabled);
  if (persist) {
    try {
      localStorage.setItem(SWEET_SPOT_PREF_KEY, enabled ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }
};

const toggleSweetSpot = () => {
  const next = !player.isSweetSpotEnabled();
  setSweetSpot(next, true);
  hud.showToast(
    next ? '甜蜜點系統：開啟' : '甜蜜點系統：關閉',
    next ? '同心圓重疊瞬間出拍可觸發超級殺球（過早/過晚易失誤）' : '已關閉時機圈與超級殺球加成',
    'info'
  );
};

const SMART_ASSIST_PREF_KEY = 'rallykinetics.smartAssist';
const ASSIST_MODE_PREF_KEY = 'rallykinetics.assistMode';
const isValidAssistMode = (v: string | null): v is FootworkAssistMode =>
  v === 'off' || v === 'smart' || v === 'auto_move';

const setAssistMode = (mode: FootworkAssistMode, persist = true) => {
  player.setAssistMode(mode);
  hud.setAssistModeLabel(mode);
  if (persist) {
    try {
      localStorage.setItem(ASSIST_MODE_PREF_KEY, mode);
      localStorage.setItem(SMART_ASSIST_PREF_KEY, mode === 'off' ? '0' : '1');
    } catch {
      // Ignore storage errors
    }
  }
};

const cycleAssistMode = () => {
  const next = player.cycleAssistMode();
  setAssistMode(next, true);
  const descMap: Record<FootworkAssistMode, [string, string]> = {
    off: ['跑位模式：手動（硬核）', '關閉自動卡位，早揮拍將觸發真實揮空懲罰'],
    smart: ['跑位模式：流暢輔助', '按住蓄力自動微步對位，並啟用 E / 智能擊球'],
    auto_move: ['跑位模式：輔助跑位', '自動跑向落點並回中，專注抓底部甜區出拍時機'],
  };
  const [title, sub] = descMap[next];
  hud.showToast(title, sub, 'info');
};

const setSmartAssist = (enabled: boolean, persist = true) => {
  setAssistMode(enabled ? 'smart' : 'off', persist);
};

const toggleSmartAssist = () => {
  cycleAssistMode();
};

const AUTO_HIGHLIGHT_PREF_KEY = 'rallykinetics.autoHighlight';
const setAutoHighlight = (enabled: boolean, persist = true) => {
  autoHighlightEnabled = enabled;
  if (!enabled) pendingHighlight = null;
  hud.setAutoHighlightEnabled(enabled);
  if (persist) {
    try {
      localStorage.setItem(AUTO_HIGHLIGHT_PREF_KEY, enabled ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }
};

const toggleAutoHighlight = () => {
  const next = !autoHighlightEnabled;
  setAutoHighlight(next, true);
  hud.showToast(
    next ? '精彩回放：開啟' : '精彩回放：關閉',
    next ? '6 拍以上多拍或超級殺球後自動播放 2.2 秒近景回放' : '已關閉得分後自動近景回放',
    'info'
  );
};

const toggleHelpers = () => {
  helpersEnabled = !helpersEnabled;
  courtRefs.setHelpersVisible(helpersEnabled);
  hud.setHelpersEnabled(helpersEnabled);
};

const resetFeed = () => {
  pendingHighlight = null;
  replay.resetRallyMarkers();
  replay.stop();
  cameraRig.setReplayOrbitActive(false);
  hud.setReplayActive(false);
  if (match.mode === 'ai') {
    match.reServeCurrentPoint(shuttle);
  } else {
    player.resetHome();
    match.triggerImmediateFeed(shuttle);
  }
};

const refreshAudioHud = () => {
  hud.setAudioState(audio.isUnlocked(), audio.isMuted(), audio.getVolume());
};

const toggleAudio = () => {
  const active = audio.toggleMute();
  if (active) {
    void audio.unlock().then(() => refreshAudioHud());
  }
  refreshAudioHud();
};

const handleVolumeChange = (vol01: number) => {
  audio.setVolume(vol01);
  if (vol01 > 0 && audio.isMuted()) {
    audio.setMuted(false);
  }
  if (!audio.isUnlocked()) {
    void audio.unlock().then(() => refreshAudioHud());
  }
  refreshAudioHud();
};

const exitReplay = () => {
  if (!replay.isActive()) return;
  replay.stop();
  bioOverlay.hide();
  cameraRig.setReplayOrbitActive(false);
  player.rig.resetLocomotionBlend?.();
  match.resetOpponentLocomotionBlend();
  hud.setReplayActive(false);
  syncTouchSuppression();
};

const startHighlightReplay = (
  focus: ReplayFocus,
  subtitle: string,
  durationSec = 2.2
): boolean => {
  if (!replay.startHighlight({ durationSec, focus, speed: 0.25 })) return false;
  bioOverlay.hide();
  cameraRig.setReplayOrbitActive(true, true, focus);
  player.rig.resetLocomotionBlend?.();
  match.resetOpponentLocomotionBlend();
  hud.setReplayActive(true, 'highlight', subtitle);
  syncTouchSuppression();
  return true;
};

const promoteHighlightToManual = () => {
  if (!replay.isActive()) return;
  replay.promoteToManual();
  cameraRig.setReplayOrbitActive(true, false);
  hud.setReplayActive(true, 'manual');
  hud.updateReplayDeck(replay.getState());
  syncTouchSuppression();
};

const toggleReplay = () => {
  pendingHighlight = null;
  if (replay.isActive()) {
    exitReplay();
    return;
  }
  if (replay.start()) {
    cameraRig.setReplayOrbitActive(true, false);
    player.rig.resetLocomotionBlend?.();
    match.resetOpponentLocomotionBlend();
    hud.setReplayActive(true, 'manual');
    hud.updateReplayDeck(replay.getState());
    syncTouchSuppression();
    hud.showToast('360° 慢動作回放', '拖曳旋轉 / 滾輪縮放 · ←/→ 逐格 · C 返回', 'info');
  } else {
    hud.showToast('尚無回放畫面', '請先在場上移動或對打數秒再按 C', 'tape');
  }
};

const toggleAutoDemo = () => {
  pendingHighlight = null;
  const next = !autoDemo.enabled;
  autoDemo.setEnabled(next);
  hud.setAutoDemoState(next);
  if (next && match.mode !== 'ai') {
    applyMode('ai');
  }
  if (next && replay.isActive()) {
    exitReplay();
  }
  hud.showToast(
    next ? 'AI 自動示範：開啟' : 'AI 自動示範：關閉',
    next ? '雙邊自動對打中，可切換視角或按 C 進入 360° 回放' : '已切回玩家手動操作',
    'info'
  );
};

const AI_STYLE_PREF_KEY = 'rallykinetics.aiStyle';
const AI_DIFF_PREF_KEY = 'rallykinetics.aiDifficulty';
const PLAYER_ARCH_PREF_KEY = 'rallykinetics.playerArchetype';

const isValidAiStyle = (v: string | null): v is AiStyleId =>
  v === 'aggressive' || v === 'defensive' || v === 'net_control';
const isValidAiDiff = (v: string | null): v is AiDifficultyId =>
  v === 'easy' || v === 'standard' || v === 'pro';

const applyPlayerArchetype = (
  id: PlayerArchetypeId,
  persist = true,
  toast = false
) => {
  player.setArchetype(id);
  hud.setPlayerArchetype(id);
  if (persist) {
    try {
      localStorage.setItem(PLAYER_ARCH_PREF_KEY, id);
    } catch {
      // Ignore storage errors
    }
  }
  if (toast) {
    const spec = PLAYER_ARCHETYPES[id];
    hud.showToast(`我方選手：${spec.label}`, `${spec.tagline} · ${spec.description}`, 'info');
  }
};

const applyAiProfile = (
  style: AiStyleId,
  difficulty: AiDifficultyId,
  persist = true,
  toast = false
) => {
  match.setAiProfile(style, difficulty);
  hud.setAiProfile(style, difficulty);
  if (persist) {
    try {
      localStorage.setItem(AI_STYLE_PREF_KEY, style);
      localStorage.setItem(AI_DIFF_PREF_KEY, difficulty);
    } catch {
      // Ignore storage errors
    }
  }
  if (toast) {
    const s = AI_STYLES[style];
    const d = AI_DIFFICULTIES[difficulty];
    hud.showToast(`AI 對手：${s.label} · ${d.label}`, s.description, 'info');
  }
};

const toggleDynamicCam = () => {
  const next = !cameraRig.isDynamicBwfFollow();
  cameraRig.setDynamicBwfFollow(next);
  hud.setDynamicCamState(next);
  hud.showToast(
    next ? 'BWF 動態鏡頭：開啟' : 'BWF 動態鏡頭：關閉',
    next ? '隨選手與球高平滑平移縮放' : '鎖定固定轉播機位',
    'info'
  );
};

// Cached bundled locomotion clips so switching male/female or loading opponent avoids duplicate fetches
const MODEL_BASE = `${import.meta.env.BASE_URL}models`;
const BUNDLED_LOCO_FILES: { file: string; slot: LocomotionSlot[]; expectedName?: string }[] = [
  { file: `${MODEL_BASE}/anim/idle.glb`, slot: ['idle'] },
  { file: `${MODEL_BASE}/anim/run_fwd.glb`, slot: ['approach_forward'] },
  { file: `${MODEL_BASE}/anim/run_back.glb`, slot: ['rear_fh', 'rear_bh'] },
  { file: `${MODEL_BASE}/anim/strafe_left.glb`, slot: ['chasse_left'] },
  { file: `${MODEL_BASE}/anim/strafe_right.glb`, slot: ['chasse_right'] },
  { file: `${MODEL_BASE}/anim/crouch_left.glb`, slot: [] },
  { file: `${MODEL_BASE}/anim/crouch_right.glb`, slot: [] },
];
let cachedLocoPack: { file: string; clips: AnimationClip[]; sourceRoot: Object3D; slots: LocomotionSlot[] }[] | null = null;

async function ensureBundledLocoPack() {
  if (cachedLocoPack) return cachedLocoPack;
  const loaded = await Promise.all(
    BUNDLED_LOCO_FILES.map(async (entry) => {
      const { clips, sourceRoot } = await GlbHumanoidRig.loadAnimationClipsFromUrl(entry.file);
      return { file: entry.file, clips, sourceRoot, slots: entry.slot };
    })
  );
  cachedLocoPack = loaded;
  return loaded;
}

async function loadBundledAthlete(gender: 'male' | 'female', target: 'player' | 'opponent'): Promise<void> {
  const url = `${MODEL_BASE}/athlete_${gender}.glb`;
  const label = gender === 'male' ? 'athlete_male.glb' : 'athlete_female.glb';
  try {
    const [{ rig, report }, locoPack] = await Promise.all([
      GlbHumanoidRig.loadFromUrl(url, label, scene, target === 'opponent'),
      ensureBundledLocoPack(),
    ]);

    for (const entry of locoPack) {
      if (entry.clips.length === 0) continue;
      const added = rig.addExternalClips(entry.clips, entry.sourceRoot);
      const clipName = added[0];
      if (!clipName) continue;
      for (const slot of entry.slots) {
        rig.bindLocomotionClip(slot, clipName, 1.0);
        if (target === 'player') {
          player.locomotionBindings.set(slot, { slot, clipName, speedScale: 1.0 });
        }
      }
    }

    if (target === 'player') {
      player.setRig(rig);
      hud.setMocapRigStatus(
        `已載入：${report.fileName}（蒙皮真人 · 核心骨骼 ${report.mappedCount}/${report.totalCore} · 已自動掛載羽球拍與 2D 動捕步法）`
      );
      hud.setMocapClipOptions(player.getAllAvailableClipNames());
      hud.setLocomotionBindingsList(player.getLocomotionBindings());
    } else {
      match.setOpponentRig(rig);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[loadBundledAthlete] Failed to load ${url}:`, err);
    if (target === 'player') {
      hud.setMocapRigStatus(`內建選手載入失敗（已退回幾何骨架）：${msg}`);
    }
  }
}

const applyPoseLab = () => {
  let label = '待機準備 (Ready)';
  if (poseLabStroke.startsWith('fw_')) {
    const kind = poseLabStroke.slice(3) as FootworkPreviewKind;
    player.setDebugFootwork(kind, poseLabU);
    const map: Record<FootworkPreviewKind, string> = {
      split: FOOTWORK_LABELS.split_step,
      chasse: FOOTWORK_LABELS.chasse_right,
      rear: FOOTWORK_LABELS.rear_fh,
      lunge: FOOTWORK_LABELS.lunge_brake,
      bh_lunge: '反手上網右腳箭步 (BH Right-Leg Lunge)',
    };
    label = map[kind];
  } else {
    const strokeId = poseLabStroke as StrokeId | 'ready';
    const preserveGrip = strokeId === 'ready' ? (player.grip.manualOverrideGrip ?? undefined) : undefined;
    player.setDebugPose(strokeId, poseLabU, preserveGrip);
    label =
      strokeId === 'ready'
        ? '待機準備 (Ready)'
        : getStrokePhaseLabel(STROKE_LIBRARY[strokeId], poseLabU, false, false);
  }
  hud.setPoseLabState(poseLabStroke, poseLabU, label);
  const override = player.grip.manualOverrideGrip;
  hud.setGripPreviewLabel(override ? GRIP_LIBRARY[override].shortLabel : null);
};

const applyPoseLabCam = (preset: PoseLabCamPreset) => {
  cameraRig.setMode('biomechanics');
  hud.setCameraLabel('biomechanics');
  hud.setPaused(isPaused, 'biomechanics');
  if (preset === 'side') {
    cameraRig.setOrbit(1.48, 0.08, 4.45);
  } else if (preset === 'front') {
    cameraRig.setOrbit(0.62, 0.1, 3.85);
  } else {
    cameraRig.setOrbit(1.05, 0.16, 0.68);
  }
};

const openPoseLab = () => {
  mocapPanelOpen = false;
  poseLabOpen = true;
  isPaused = true;
  hud.setPoseLabOpen(true);
  shuttleVisual.setVisible(false);
  syncTouchSuppression();
  applyPoseLabCam('side');
  applyPoseLab();
};

const closePoseLab = () => {
  poseLabOpen = false;
  poseLabPlaying = false;
  isPaused = false;
  player.grip.manualOverrideGrip = null;
  hud.setGripPreviewLabel(null);
  hud.setPoseLabPlaying(false);
  hud.setPoseLabOpen(false);
  hud.setPaused(false, cameraRig.mode);
  shuttleVisual.setVisible(true);
  syncTouchSuppression();
};

const togglePoseLab = () => {
  if (poseLabOpen) {
    closePoseLab();
  } else {
    openPoseLab();
  }
};

const toggleMocapPanel = () => {
  mocapPanelOpen = !mocapPanelOpen;
  if (mocapPanelOpen && poseLabOpen) {
    poseLabOpen = false;
    isPaused = false;
    hud.setPaused(false, cameraRig.mode);
  }
  hud.setMocapPanelOpen(mocapPanelOpen);
  syncTouchSuppression();
};

const handleTrackVideoFile = async (file: File, previewCanvas: HTMLCanvasElement) => {
  try {
    hud.setVideoTrackStatus(`正在啟動 AI 骨架追蹤：${file.name} ...`, true);
    const clip = await videoTracker.trackVideoFile(file, previewCanvas, (_pct, status) => {
      hud.setVideoTrackStatus(status, true);
    });
    player.addVideoClip(clip);
    hud.setMocapClipOptions(player.getAllAvailableClipNames());
    hud.setVideoTrackStatus(
      `追蹤完成：${clip.name}（共 ${clip.frames.length} 幀 · ${clip.duration.toFixed(1)}s），已可預覽與綁定球路！`,
      true
    );
    hud.showToast('AI 影片動捕完成！', `${clip.name} · ${clip.frames.length} 幀`, 'in');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    hud.setVideoTrackStatus(`追蹤失敗：${msg}`, false);
    hud.showToast('影片追蹤失敗', msg, 'out');
  }
};

const handleExportVideoJson = (clipName: string) => {
  const clip = player.videoClips.get(clipName);
  if (!clip) {
    hud.showToast('無可匯出的影片動作', '請先用 AI 追蹤影片產生動作片段', 'tape');
    return;
  }
  const blob = new Blob([JSON.stringify(clip, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${clip.name.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;
  a.click();
  URL.revokeObjectURL(url);
};

const handleImportVideoJson = async (file: File) => {
  try {
    const text = await file.text();
    const clip = JSON.parse(text) as RecordedPoseClip;
    if (!clip || !Array.isArray(clip.frames) || clip.frames.length === 0) {
      throw new Error('JSON 缺少有效 frames 動作資料');
    }
    player.addVideoClip(clip);
    hud.setMocapClipOptions(player.getAllAvailableClipNames());
    hud.setVideoTrackStatus(`已匯入動作 JSON：${clip.name}（${clip.frames.length} 幀）`, false);
    hud.showToast('已匯入動作 JSON', `${clip.name}`, 'in');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    hud.showToast('JSON 匯入失敗', msg, 'out');
  }
};

const handleImportGlbModel = async (file: File) => {
  const url = URL.createObjectURL(file);
  try {
    hud.setMocapRigStatus(`正在載入並對應骨骼：${file.name} ...`);
    const { rig, report } = await GlbHumanoidRig.loadFromUrl(url, file.name, scene, false);
    player.setRig(rig);
    hud.setMocapRigStatus(
      `已載入：${report.fileName}（核心骨骼對應 ${report.mappedCount}/${report.totalCore}${report.hasRacketHand ? ' · 已自動掛載羽球拍' : ' · 未找到右手腕骨'}）`
    );
    const autoBound = rig.autoBindLocomotionByName();
    if (autoBound.length > 0) {
      for (const b of autoBound) {
        player.locomotionBindings.set(b.slot, b);
      }
    }
    hud.setMocapClipOptions(player.getAllAvailableClipNames());
    hud.setLocomotionBindingsList(player.getLocomotionBindings());
    hud.showToast('3D 角色已匯入！', `${report.fileName} · 骨骼對應 ${report.mappedCount}/${report.totalCore}`, 'in');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    hud.setMocapRigStatus(`載入失敗：${msg}`);
    hud.showToast('模型載入失敗', msg, 'out');
  } finally {
    URL.revokeObjectURL(url);
  }
};

const handleImportGlbAnim = async (file: File) => {
  if (!(player.rig instanceof GlbHumanoidRig)) {
    hud.showToast('請先匯入 .glb 角色', '影片動捕動畫片段需綁定至已匯入的人形 .glb 骨架', 'tape');
    return;
  }
  const url = URL.createObjectURL(file);
  try {
    const { clips, sourceRoot } = await GlbHumanoidRig.loadAnimationClipsFromUrl(url);
    if (clips.length === 0) {
      hud.showToast('未偵測到動畫', `${file.name} 內不含 AnimationClip 軌道`, 'out');
      return;
    }
    const added = player.rig.addExternalClips(clips, sourceRoot);
    const autoBound = player.rig.autoBindLocomotionByName();
    for (const b of autoBound) {
      player.locomotionBindings.set(b.slot, b);
    }
    hud.setMocapClipOptions(player.getAllAvailableClipNames());
    hud.setLocomotionBindingsList(player.getLocomotionBindings());
    hud.showToast(
      '動捕動畫已匯入',
      `新增 ${added.length} 個片段${autoBound.length > 0 ? ` · 自動綁定 ${autoBound.length} 個步法` : ''}`,
      'in'
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    hud.showToast('動畫載入失敗', msg, 'out');
  } finally {
    URL.revokeObjectURL(url);
  }
};

hud = new HudController({
  onSelectMode: applyMode,
  onCycleCamera: cycleCamera,
  onCycleSlowMo: cycleSlowMo,
  onTogglePause: togglePause,
  onCycleGripPreview: cycleGripPreview,
  onToggleHelpers: toggleHelpers,
  onToggleSweetSpot: toggleSweetSpot,
  onToggleSmartAssist: toggleSmartAssist,
  onCycleAssistMode: cycleAssistMode,
  onToggleHalfSpeed: toggleHalfSpeed,
  onToggleBioSkeleton: () => {
    const opts = bioOverlay.getOptions();
    bioOverlay.setOptions({ showSkeleton: !opts.showSkeleton });
  },
  onToggleBioAngles: () => {
    const opts = bioOverlay.getOptions();
    bioOverlay.setOptions({ showAngles: !opts.showAngles });
  },
  onToggleBioTrail: () => {
    const opts = bioOverlay.getOptions();
    bioOverlay.setOptions({ showRacketTrail: !opts.showRacketTrail });
  },
  onMobileWelcomeSelect: (choice) => {
    void audio.unlock().then(() => refreshAudioHud());
    hud.setMobileWelcomeVisible(false);
    setTouchMode(true, false);
    if (choice === 'manual') {
      autoDemo.setEnabled(false);
      hud.setAutoDemoState(false);
      setAssistMode('smart', true);
      slowMoIdx = 0;
      hud.setSlowMoLabel(SLOW_MO_LEVELS[slowMoIdx]);
      hud.setQuickSpeedLabel(SLOW_MO_LEVELS[slowMoIdx]);
      hud.showToast('搖桿對打', '左手推搖桿跑位，右手按住蓄力出拍', 'info');
    } else if (choice === 'assist') {
      autoDemo.setEnabled(false);
      hud.setAutoDemoState(false);
      setAssistMode('auto_move', true);
      slowMoIdx = 0;
      hud.setSlowMoLabel(SLOW_MO_LEVELS[slowMoIdx]);
      hud.setQuickSpeedLabel(SLOW_MO_LEVELS[slowMoIdx]);
      hud.showToast('輔助跑位已開啟', '角色自動跑向落點，專注抓青色甜區出拍', 'info');
    } else {
      if (match.mode !== 'ai') applyMode('ai');
      autoDemo.setEnabled(true);
      hud.setAutoDemoState(true);
      const halfIdx = SLOW_MO_LEVELS.findIndex((s) => Math.abs(s - 0.5) < 0.05);
      slowMoIdx = halfIdx >= 0 ? halfIdx : 0;
      hud.setSlowMoLabel(SLOW_MO_LEVELS[slowMoIdx]);
      hud.setQuickSpeedLabel(SLOW_MO_LEVELS[slowMoIdx]);
      hud.showToast('半速示範中', '½× 慢動作觀察雙邊步法與擊球動作', 'info');
    }
  },
  onInstallPwa: () => {
    if (!deferredInstallPrompt) return;
    const promptEvent = deferredInstallPrompt;
    deferredInstallPrompt = null;
    hud.setPwaInstallAvailable(false);
    void promptEvent.prompt().catch(() => {});
  },
  onToggleAutoHighlight: toggleAutoHighlight,
  onHighlightSkip: exitReplay,
  onHighlightInspect: promoteHighlightToManual,
  onResetFeed: resetFeed,
  onToggleReplay: toggleReplay,
  onToggleAudio: toggleAudio,
  onToggleTouchMode: toggleTouchMode,
  onVolumeChange: handleVolumeChange,
  onVolumeCommit: () => {
    if (audio.isUnlocked() && !audio.isMuted() && audio.getVolume() > 0) {
      audio.playConfirmPing();
    }
  },
  onTogglePoseLab: togglePoseLab,
  onClosePoseLab: closePoseLab,
  onPoseLabSelectStroke: (stroke) => {
    poseLabStroke = stroke;
    if (stroke !== 'ready') {
      player.grip.manualOverrideGrip = null;
    }
    applyPoseLab();
  },
  onPoseLabPhaseChange: (u) => {
    poseLabU = u;
    applyPoseLab();
  },
  onPoseLabTogglePlay: () => {
    poseLabPlaying = !poseLabPlaying;
    hud.setPoseLabPlaying(poseLabPlaying);
  },
  onPoseLabCamPreset: applyPoseLabCam,
  onToggleMocapPanel: toggleMocapPanel,
  onCloseMocapPanel: () => {
    mocapPanelOpen = false;
    hud.setMocapPanelOpen(false);
    syncTouchSuppression();
  },
  onSelectPreset: (preset) => {
    hud.setRigPresetActive(preset);
    void loadBundledAthlete(preset, 'player');
  },
  onImportGlbModel: (file) => void handleImportGlbModel(file),
  onRestoreBuiltInRig: () => {
    player.restoreBuiltInRig();
    hud.setRigPresetActive('builtin');
    hud.setMocapRigStatus('目前使用：內建雕塑運動員（雙腳 2-Bone IK 貼地鎖定）');
    hud.setMocapClipOptions(player.getAllAvailableClipNames());
    hud.setMocapBindingsList(player.getMocapBindings());
    hud.setLocomotionBindingsList(player.getLocomotionBindings());
  },
  onFlipRigFacing: () => {
    if (player.rig instanceof GlbHumanoidRig) {
      const flipped = player.rig.toggleFacingFlip();
      hud.showToast('已翻轉角色朝向', flipped ? '已套用 180°（Mixamo/RPM +Z 匯出）' : '已切換為 0°（-Z 朝向）', 'info');
    } else {
      hud.showToast('內建角色不需翻轉', '僅匯入的 .glb 角色支援 180° 朝向切換', 'info');
    }
  },
  onImportGlbAnim: (file) => void handleImportGlbAnim(file),
  onBindMocapClip: (clipName, strokeId, impactU) => {
    const isVideo = player.videoClips.has(clipName);
    player.bindMocapClip({
      clipName,
      strokeId,
      impactU,
      speedScale: 1.0,
      source: isVideo ? 'video' : 'glb',
    });
    hud.setMocapBindingsList(player.getMocapBindings());
    hud.showToast('動捕片段已綁定', `${STROKE_LIBRARY[strokeId].label} ← ${clipName}`, 'in');
  },
  onPreviewMocapClip: (clipName, impactU) => {
    if (player.previewMocapClip(clipName, impactU)) {
      isPaused = true;
      applyPoseLabCam('side');
      hud.showToast('預覽動捕片段', `${clipName} @ ${Math.round(impactU * 100)}%`, 'info');
    } else {
      hud.showToast('無法預覽', '請先追蹤影片或匯入 .glb 動捕動畫片段', 'tape');
    }
  },
  onClearMocapBindings: () => {
    player.clearMocapBindings();
    hud.setMocapBindingsList([]);
    hud.showToast('已重設動捕綁定', '回復使用內建生物力學揮拍動作', 'info');
  },
  onBindLocomotionClip: (slot, clipName) => {
    if (player.bindLocomotionClip(slot, clipName, 1.0)) {
      hud.setLocomotionBindingsList(player.getLocomotionBindings());
      hud.showToast('步法動捕已綁定', `${slot} ← ${clipName}`, 'in');
    } else {
      hud.showToast('請先匯入 .glb 角色', '步法動捕混成樹需搭配蒙皮人形 .glb 骨架與動畫檔', 'tape');
    }
  },
  onClearLocomotionBindings: () => {
    player.clearLocomotionBindings();
    hud.setLocomotionBindingsList([]);
    hud.showToast('已清除步法動捕', '回復使用內建 IK 步態＋速度脈衝', 'info');
  },
  onTrackVideoFile: (file, previewCanvas) => void handleTrackVideoFile(file, previewCanvas),
  onExportVideoJson: handleExportVideoJson,
  onImportVideoJson: (file) => void handleImportVideoJson(file),
  onRematch: () => {
    pendingHighlight = null;
    replay.resetRallyMarkers();
    exitReplay();
    match.resetMatch(shuttle);
  },
  onSwitchToDrills: () => applyMode('clear'),
  onToggleAutoDemo: toggleAutoDemo,
  onToggleDynamicCam: toggleDynamicCam,
  onReplayTogglePlay: () => {
    replay.togglePause();
    hud.updateReplayDeck(replay.getState());
  },
  onReplayStepFrame: (delta) => {
    replay.stepFrame(delta);
    hud.updateReplayDeck(replay.getState());
  },
  onReplaySeek: (index) => {
    replay.seekTo(index);
    hud.updateReplayDeck(replay.getState());
  },
  onReplayCycleSpeed: () => {
    replay.cycleSpeed();
    hud.updateReplayDeck(replay.getState());
  },
  onReplayCycleFocus: () => {
    replay.cycleFocus();
    hud.updateReplayDeck(replay.getState());
  },
  onReplayExit: exitReplay,
  onSelectAiStyle: (style) => {
    const { difficulty } = match.getAiProfile();
    applyAiProfile(style, difficulty, true, true);
  },
  onSelectAiDifficulty: (difficulty) => {
    const { style } = match.getAiProfile();
    applyAiProfile(style, difficulty, true, true);
  },
  onSelectPlayerArchetype: (id) => {
    applyPlayerArchetype(id, true, true);
  },
  onSelectRigPreset: (preset) => {
    hud.setRigPresetActive(preset);
    if (preset === 'builtin') {
      player.restoreBuiltInRig();
      hud.setMocapRigStatus('目前使用：內建雕塑運動員（雙腳 2-Bone IK 貼地鎖定）');
      hud.showToast('已切換為內建球衣模型', '支援完整球衣與球鞋配色切換', 'info');
    } else {
      void loadBundledAthlete(preset, 'player');
      hud.showToast(
        preset === 'male' ? '正在載入男選手模型' : '正在載入女選手模型',
        '保留目前選手原型能力與專屬裝備配色',
        'info'
      );
    }
  },
  onToggleMatchStats: toggleMatchStats,
  onCloseMatchStats: () => setMatchStatsOpen(false),
});

match = new MatchController(
  scene,
  (title, sub, kind) => hud.showToast(title, sub, kind),
  (shotType, speedKmh, contactZone) => {
    replay.markClimax('opponent', shotType === 'smash' ? 2 : 1);
    audio.playHit(shotType, 'perfect', 0.72, speedKmh, false, contactZone);
  },
  (targetPos) => player.triggerAutoSplitStep(targetPos.x),
  (snapshot) => {
    hud.updateScoreboard(snapshot, match.mode === 'ai');
    courtRefs.updateScoreboard({
      gameNumber: snapshot.gameNumber,
      playerGames: snapshot.playerGames,
      opponentGames: snapshot.opponentGames,
      playerPoints: snapshot.playerPoints,
      opponentPoints: snapshot.opponentPoints,
      server: snapshot.server,
      endsSwapped: snapshot.endsSwapped,
      playerLabel: player.getArchetype()?.shortLabel ?? 'YOU',
      opponentLabel: AI_STYLES[match.getAiProfile().style].shortLabel,
    });
    if (hud.isMatchStatsOpen()) {
      refreshMatchStatsUi();
    }
    touchControls.setServeMode(match.isWaitingForPlayerServe());
    syncTouchSuppression();
  },
  (x, z, serveBounds) => {
    player.placeAt(x, z);
    player.setServeBounds(serveBounds);
    player.recoverBetweenPoints(24);
  },
  (playerWon, matchEnded) => {
    if (matchEnded) {
      audio.playMatchFanfare(playerWon);
    } else {
      audio.playPointChime(playerWon);
    }
  },
  (isServeReady) => player.setServeReady(isServeReady),
  (contact) => hud.showContactRadar('ai', contact, false),
  (pos, shotType, quality, launchVel, contactZone) =>
    shuttleVisual.triggerImpactBurst(pos, shotType, quality, launchVel, false, contactZone, 0.76),
  (endsSwapped, reason) => {
    courtRefs.setCourtEndsSwapped(endsSwapped);
    if (reason === 'new_match') {
      player.stamina.reset(100);
    } else if (reason === 'new_game') {
      player.stamina.restoreFullForNewGame();
      cameraRig.triggerSideSwitchSweep(endsSwapped);
      audio.playSideSwitchChime(false);
    } else if (reason === 'deciding_interval') {
      player.recoverBetweenPoints(40);
      cameraRig.triggerSideSwitchSweep(endsSwapped);
      audio.playSideSwitchChime(true);
    }
  }
);

match.setRallyHighlightCallback((info) => {
  if (
    !autoHighlightEnabled ||
    autoDemo.enabled ||
    match.mode !== 'ai' ||
    info.matchEnded ||
    info.sideSwitched ||
    replay.isActive() ||
    !replay.canReplay()
  ) {
    return;
  }
  if (info.rallyShots < 6 && !info.hadSuperSmash) return;
  const peak = Math.round(info.peakKmh);
  const subtitle = info.hadSuperSmash
    ? `⚡ 超級殺球焦點 · ${peak} km/h${info.rallyShots >= 6 ? ` · ${info.rallyShots} 拍多拍` : ''}`
    : `🔥 ${info.rallyShots} 拍精彩多拍 · 最高 ${peak} km/h`;
  const focus: ReplayFocus = info.hadSuperSmash
    ? 'player'
    : info.winner === 'player'
      ? 'player'
      : 'opponent';
  pendingHighlight = {
    delaySec: 0.55,
    focus,
    subtitle,
    durationSec: 2.2,
  };
});

hud.setHelpersEnabled(helpersEnabled);
// Launch directly into BWF 21-point singles match with broadcast TV camera!
cameraRig.setMode('bwf');
applyMode('ai');
hud.setCameraLabel(cameraRig.mode);
hud.setSlowMoLabel(SLOW_MO_LEVELS[slowMoIdx]);
hud.setQuickSpeedLabel(SLOW_MO_LEVELS[slowMoIdx]);
refreshAudioHud();

// Initialize mobile landscape touch mode from ?mobile=1, PWA phone launch, saved pref, or coarse pointer
let initialTouch = showMobileWelcome || TouchControls.shouldAutoEnable();
if (!showMobileWelcome) {
  try {
    const saved = localStorage.getItem(TOUCH_PREF_KEY);
    if (saved === '1') initialTouch = true;
    else if (saved === '0') initialTouch = false;
  } catch {
    // Ignore storage errors
  }
}
setTouchMode(initialTouch, false);
hud.setMobileWelcomeVisible(showMobileWelcome);

// PWA install prompt & offline service worker registration
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e as BeforeInstallPromptEvent;
  hud.setPwaInstallAvailable(true);
});
window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  hud.setPwaInstallAvailable(false);
  hud.showToast('已安裝 RallyKinetics', '可從主畫面全螢幕離線開啟', 'in');
});
if ('serviceWorker' in navigator && (import.meta.env.PROD || urlParams.get('sw') === '1')) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('[PWA] Service worker registration failed:', err);
    });
  });
}

// Initialize Sweet-Spot Timing System preference (default ON)
let initialSweetSpot = true;
try {
  const savedSS = localStorage.getItem(SWEET_SPOT_PREF_KEY);
  if (savedSS === '0') initialSweetSpot = false;
} catch {
  // Ignore storage errors
}
setSweetSpot(initialSweetSpot, false);

// Initialize Footwork Assist mode (default 'smart', supports 'off' | 'smart' | 'auto_move')
let initialAssistMode: FootworkAssistMode = 'smart';
try {
  const savedAM = localStorage.getItem(ASSIST_MODE_PREF_KEY);
  const savedSA = localStorage.getItem(SMART_ASSIST_PREF_KEY);
  if (isValidAssistMode(savedAM)) initialAssistMode = savedAM;
  else if (savedSA === '0') initialAssistMode = 'off';
} catch {
  // Ignore storage errors
}
setAssistMode(initialAssistMode, false);

// Initialize Auto Rally Highlight Replay preference (default ON)
let initialAutoHighlight = true;
try {
  const savedAH = localStorage.getItem(AUTO_HIGHLIGHT_PREF_KEY);
  if (savedAH === '0') initialAutoHighlight = false;
} catch {
  // Ignore storage errors
}
setAutoHighlight(initialAutoHighlight, false);

// Initialize AI Opponent playstyle & difficulty preference
let initialAiStyle: AiStyleId = 'aggressive';
let initialAiDiff: AiDifficultyId = 'standard';
try {
  const savedStyle = localStorage.getItem(AI_STYLE_PREF_KEY);
  const savedDiff = localStorage.getItem(AI_DIFF_PREF_KEY);
  if (isValidAiStyle(savedStyle)) initialAiStyle = savedStyle;
  if (isValidAiDiff(savedDiff)) initialAiDiff = savedDiff;
} catch {
  // Ignore storage errors
}
applyAiProfile(initialAiStyle, initialAiDiff, false, false);

// Initialize player archetype profile (default defensive_rally)
let initialArchetype: PlayerArchetypeId = 'defensive_rally';
try {
  const savedArch = localStorage.getItem(PLAYER_ARCH_PREF_KEY);
  if (isValidPlayerArchetype(savedArch)) initialArchetype = savedArch;
} catch {
  // Ignore storage errors
}
applyPlayerArchetype(initialArchetype, false, false);
hud.setRigPresetActive('male');
const initSnap = match.rules.getSnapshot();
courtRefs.updateScoreboard({
  gameNumber: initSnap.gameNumber,
  playerGames: initSnap.playerGames,
  opponentGames: initSnap.opponentGames,
  playerPoints: initSnap.playerPoints,
  opponentPoints: initSnap.opponentPoints,
  server: initSnap.server,
  endsSwapped: initSnap.endsSwapped,
  playerLabel: player.getArchetype()?.shortLabel ?? 'YOU',
  opponentLabel: AI_STYLES[match.getAiProfile().style].shortLabel,
});

// Auto-load bundled Ready Player Me skinned athletes + 2D locomotion mocap blend space
void loadBundledAthlete('male', 'player');
void loadBundledAthlete('female', 'opponent');

// Unlock Web Audio on first user interaction; keep listeners until context actually enters 'running'
const unlockOnce = (e: Event) => {
  if ((e.target as HTMLElement | null)?.closest?.('#btn-audio, #slider-volume')) {
    return;
  }
  void audio.unlock().then((ok) => {
    refreshAudioHud();
    if (ok) {
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('touchstart', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
    }
  });
};
window.addEventListener('pointerdown', unlockOnce);
window.addEventListener('touchstart', unlockOnce, { passive: true });
window.addEventListener('keydown', unlockOnce);

renderer.domElement.addEventListener('pointerdown', () => {
  if (hud?.isToolsDrawerOpen()) {
    hud.closeToolsDrawer();
  }
});

const handleViewportResize = () => {
  const { width, height } = getViewportSize();
  document.documentElement.style.setProperty('--app-height', `${height}px`);
  document.documentElement.style.setProperty('--app-width', `${width}px`);
  renderer.setSize(width, height);
  cameraRig.resize(width, height);
  cameraRig.setMobileLandscapeBroadcast(width > height && height <= 540);
  touchControls.handleViewportChange();
};
handleViewportResize();
window.addEventListener('resize', handleViewportResize);
window.addEventListener('orientationchange', handleViewportResize);
window.visualViewport?.addEventListener('resize', handleViewportResize);
window.visualViewport?.addEventListener('scroll', handleViewportResize);

let lastTime = performance.now();

function animate(now: number): void {
  requestAnimationFrame(animate);

  const realDt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
  lastTime = now;

  const frame = input.poll(realDt, cameraRig.camera);

  if (frame.toggleReplayPressed) toggleReplay();
  if (frame.toggleMutePressed) toggleAudio();
  if (frame.escapePressed) {
    if (hud.isToolsDrawerOpen()) {
      hud.closeToolsDrawer();
    } else if (hud.isMatchStatsOpen()) {
      setMatchStatsOpen(false);
    } else if (replay.isActive()) {
      exitReplay();
    }
  }

  // Interactive 360° Free-Orbit Slow-Mo Frame-Stepping & Auto 2.2s Highlight Replay Mode
  if (replay.isActive()) {
    const isHl = replay.isHighlightMode();
    if (isHl) {
      if (frame.lungeDashPressed) {
        exitReplay();
        renderer.render(scene, cameraRig.camera);
        return;
      }
    } else {
      if (frame.lungeDashPressed) replay.togglePause();
      if (frame.arrowLeftPressed) replay.stepFrame(-1);
      if (frame.arrowRightPressed) replay.stepFrame(1);
    }

    const step = replay.step(realDt);
    if (step) {
      if (isHl && step.done) {
        exitReplay();
      } else {
        const f = step.frame;
        const rState = replay.getState();
        const rDt = rState.paused ? 0 : realDt * rState.speed;
        player.applyReplayFrame(
          f.playerPos,
          f.playerPose,
          f.playerGrip,
          f.playerPose.fingerSqueeze,
          rDt,
          f.playerMode,
          f.playerVel,
          f.playerStroking,
          f.playerLegIK
        );
        match.applyOpponentReplayFrame(
          f.opponentVisible,
          f.opponentPos,
          f.opponentPose,
          f.opponentGrip,
          f.opponentPose.fingerSqueeze,
          rDt,
          f.opponentMode,
          f.opponentVel,
          f.opponentStroking,
          f.opponentLegIK
        );
        shuttleVisual.updateEffects(realDt);
        shuttleVisual.sync(f.shuttlePos, f.shuttleQuat, [], f.shuttleSpeedKmh, f.shuttleActive);
        courtRefs.updateArena(realDt);
        courtRefs.updateLandingMarker(null, 0, true);
        courtRefs.updateAimReticle(null, false);
        const focusHipY =
          rState.focus === 'opponent'
            ? f.opponentPose.hipOffsetY
            : f.playerPose.hipOffsetY;
        cameraRig.updateReplay(
          realDt,
          f.shuttlePos,
          f.playerPos,
          step.progress01,
          f.opponentPos,
          rState.focus,
          isHl,
          focusHipY
        );
        if (isHl) {
          bioOverlay.hide();
          hud.updateHighlightProgress(step.progress01);
        } else {
          const focusRig =
            rState.focus === 'opponent' ? match.getOpponentRig() : player.rig;
          const focusPos = rState.focus === 'opponent' ? f.opponentPos : f.playerPos;
          const focusPhase =
            rState.focus === 'opponent'
              ? (f.opponentPhaseLabel ?? '')
              : (f.playerPhaseLabel ?? '');
          const facingSign: 1 | -1 = rState.focus === 'opponent' ? -1 : 1;
          const trail = replay.getRacketTrail(rState.focus, 42);
          const angles = bioOverlay.update(rState.focus !== 'court', focusRig, trail);
          const zoneLabel =
            rState.focus === 'court' ? '全場' : getCourtZoneLabel(focusPos, facingSign);
          hud.updateReplayBiomechanics(
            zoneLabel,
            focusPhase,
            angles,
            bioOverlay.getOptions()
          );
          hud.updateReplayDeck(rState);
        }
        renderer.render(scene, cameraRig.camera);
        return;
      }
    }
  }

  // Trigger armed auto-highlight replay shortly after point lands
  if (
    !replay.isActive() &&
    pendingHighlight &&
    !isPaused &&
    !poseLabOpen &&
    !mocapPanelOpen &&
    !hud.isMatchStatsOpen()
  ) {
    pendingHighlight.delaySec -= realDt;
    if (pendingHighlight.delaySec <= 0) {
      const hl = pendingHighlight;
      pendingHighlight = null;
      startHighlightReplay(hl.focus, hl.subtitle, hl.durationSec);
    }
  }

  if (frame.cycleCameraPressed) cycleCamera();
  if (frame.toggleSlowMoPressed) cycleSlowMo();
  if (frame.togglePausePressed) togglePause();
  if (frame.toggleGripPreviewPressed) cycleGripPreview();
  if (frame.toggleHelpersPressed) toggleHelpers();
  if (frame.toggleSweetSpotPressed) toggleSweetSpot();
  if (frame.toggleAutoDemoPressed) toggleAutoDemo();
  if (frame.resetFeedPressed) resetFeed();
  if (frame.drillSelect) applyMode(frame.drillSelect);

  const simDt = isPaused ? 0 : realDt * SLOW_MO_LEVELS[slowMoIdx];
  let effectiveSimDt = simDt;
  if (!isPaused && hitStopTimer > 0) {
    hitStopTimer = Math.max(0, hitStopTimer - realDt);
    effectiveSimDt = 0;
  }

  if (effectiveSimDt > 0) {
    let activeMoveX = frame.moveX;
    let activeMoveZ = frame.moveZ;

    if (autoDemo.enabled) {
      const demoCmd = autoDemo.computeControl(
        effectiveSimDt,
        player,
        shuttle,
        match.isWaitingForPlayerServe(),
        match.rules.getServeBox(),
        match.getOpponentPosition()
      );
      activeMoveX = demoCmd.moveX;
      activeMoveZ = demoCmd.moveZ;
      if (demoCmd.lungeDash) {
        player.triggerBurstLunge(demoCmd.moveX, demoCmd.moveZ);
      }
      if (demoCmd.serveIntent) {
        match.handlePlayerServe(demoCmd.serveIntent, demoCmd.aimTarget, player, shuttle);
      } else if (demoCmd.shotAction) {
        player.tryRequestShot(demoCmd.shotAction, demoCmd.aimTarget, shuttle);
      }
    } else {
      if (frame.lungeDashPressed) {
        player.triggerBurstLunge(frame.moveX, frame.moveZ);
      }

      if (match.isWaitingForPlayerServe()) {
        if (frame.shotAction) {
          if (match.handlePlayerServe(frame.shotAction, frame.aimTarget, player, shuttle)) {
            replay.resetRallyMarkers();
            input.consumeShotBuffer();
            input.cancelHeldShot();
          }
        }
      } else {
        const oppPos = match.getOpponentPosition();
        const chargeFired = player.updateHoldCharge(
          effectiveSimDt,
          frame.heldShotIntent,
          frame.shotReleased,
          frame.aimTarget,
          shuttle,
          oppPos
        );
        if (chargeFired) {
          input.consumeShotBuffer();
          input.cancelHeldShot();
        } else if (frame.shotAction) {
          const fired = player.tryRequestShot(frame.shotAction, frame.aimTarget, shuttle, oppPos);
          if (fired) {
            input.consumeShotBuffer();
            input.cancelHeldShot();
          }
        }

        // Smooth intercept steering while charging or gliding toward the ball
        const assisted = player.computeAssistMove(shuttle, activeMoveX, activeMoveZ);
        activeMoveX = assisted.moveX;
        activeMoveZ = assisted.moveZ;

        // Hardcore anti-mash early-whiff only when NOT holding charge AND Smart Assist is OFF
        if (
          frame.shotBufferExpired &&
          player.isSweetSpotEnabled() &&
          !player.isSmartAssistEnabled() &&
          frame.heldShotIntent === null &&
          shuttle.active &&
          shuttle.lastHitter !== 'player' &&
          shuttle.position.z > 0.35 &&
          !player.getReplayState().isStroking
        ) {
          player.triggerEarlyWhiffSwing(frame.shotBufferExpired);
        }
      }
    }

    shuttle.update(effectiveSimDt);
    player.setRallyContext(
      match.mode !== 'ai' || match.rules.phase === 'rally',
      match.rallyCount
    );
    player.update(effectiveSimDt, activeMoveX, activeMoveZ, shuttle);
    match.update(
      effectiveSimDt,
      shuttle,
      player.position,
      player.rig.getLeftHandWorldPosition()
    );

    const pState = player.getReplayState();
    const oppState = match.getOpponentReplayState();
    replay.record(effectiveSimDt, {
      shuttlePos: shuttle.position,
      shuttleQuat: shuttle.orientationQuat,
      shuttleActive: shuttle.active,
      shuttleSpeedKmh: shuttle.getSpeedKmh(),
      playerPos: pState.pos,
      playerPose: pState.pose,
      playerGrip: pState.grip,
      playerVel: pState.vel,
      playerMode: pState.mode,
      playerStroking: pState.isStroking,
      playerLegIK: pState.legIK,
      playerRacketHeadPos: player.rig.getRacketHeadWorldPosition(),
      playerPhaseLabel: player.getPhaseLabel(),
      opponentVisible: oppState.visible,
      opponentPos: oppState.pos,
      opponentPose: oppState.pose,
      opponentGrip: oppState.grip,
      opponentVel: oppState.vel,
      opponentMode: oppState.mode,
      opponentStroking: oppState.isStroking,
      opponentLegIK: oppState.legIK,
      opponentRacketHeadPos: match.getOpponentRig().getRacketHeadWorldPosition(),
      opponentPhaseLabel: oppState.isStroking ? '揮拍擊球' : oppState.mode,
    });
  } else if (poseLabOpen && poseLabPlaying) {
    // Loop Pose Lab animation smoothly at 0.45x slow-mo for hands-free inspection!
    poseLabU = (poseLabU + realDt * 0.48) % 1.0;
    applyPoseLab();
  } else if (isPaused) {
    // Preserve the exact paused stroke pose & leg IK while allowing live grip inspection (G key)
    // (Skip during hitStopTimer freeze so we never wipe locoBlendWeight mid-rally!)
    const pausedPose = player.getCurrentPose();
    const gripState = player.grip.update(realDt, pausedPose.fingerSqueeze);
    player.rig.applyPose(pausedPose, gripState, realDt, player.getLastLegIK());
  }

  // Update visual shuttle, arena atmosphere & markers
  courtRefs.updateArena(realDt);
  shuttleVisual.updateEffects(realDt);
  shuttleVisual.sync(
    shuttle.position,
    shuttle.orientationQuat,
    shuttle.trajectoryHistory,
    shuttle.getSpeedKmh(),
    shuttle.active
  );

  if (shuttle.active && shuttle.lastHitter !== 'player') {
    const ss = player.evaluateIncomingSweetSpot(shuttle);
    if (ss) {
      const urgency = 1 - Math.min(1, Math.max(0, ss.timingDeltaSec) / 1.15);
      const inSweetSpot = ss.state === 'sweet_spot' || ss.state === 'super_smash';
      courtRefs.updateLandingMarker(
        ss.landingPos,
        urgency,
        ss.isInBounds,
        inSweetSpot,
        player.isSweetSpotEnabled() ? ss.state : 'off',
        ss.ringProgress
      );
    } else {
      courtRefs.updateLandingMarker(null, 0, true);
    }
  } else {
    courtRefs.updateLandingMarker(null, 0, true);
  }
  courtRefs.updateAimReticle(frame.aimTarget, cameraRig.mode !== 'biomechanics');

  // Update camera & render
  const racketHandPos = player.rig.getRacketHandWorldPosition();
  cameraRig.update(realDt, player.position, racketHandPos, shuttle.position, isPaused);
  renderer.render(scene, cameraRig.camera);

  // Update contextual chance-ball banner, hold-to-charge gauge, foot ring & touch button glow
  const shotCtx = player.evaluateShotContext(shuttle);
  const inLiveRally =
    !autoDemo.enabled && (match.mode !== 'ai' || match.rules.phase === 'rally');
  const showFootRing =
    inLiveRally && (player.getAssistMode() === 'auto_move' || shotCtx.charging);
  courtRefs.updatePlayerFootRing(
    player.position,
    showFootRing,
    shotCtx.charging ? '#fbbf24' : '#22d3ee'
  );
  hud.updateChargeHud(shotCtx, input.isTouchMode(), inLiveRally);
  touchControls.updateContextualState(
    inLiveRally ? shotCtx.mode : 'idle',
    shotCtx.chargeIntent,
    shotCtx.charge01,
    match.isWaitingForPlayerServe()
  );

  // Update HUD telemetry & stamina bars
  hud.updateStamina(player.stamina.getSnapshot(), match.getOpponentStaminaSnapshot());
  hud.updateTelemetry(
    realDt,
    player.grip.getInfo(),
    player.getPhaseLabel(),
    shuttle.launchSpeedKmh,
    shuttle.active ? shuttle.getSpeedKmh() : 0,
    shuttle.apexY,
    match.rallyCount,
    frame.gamepadConnected,
    frame.gamepadName
  );
}

requestAnimationFrame(animate);

// Lightweight debug/inspection hook for biomechanical pose & grip verification
(window as unknown as { __badmintonDebug?: unknown }).__badmintonDebug = {
  setPose(strokeId: StrokeId | 'ready', u = 0.56, grip?: GripType) {
    isPaused = true;
    hud.setPaused(true, cameraRig.mode);
    player.setDebugPose(strokeId, u, grip);
  },
  setCamera(mode: CameraMode, yaw?: number, pitch?: number, radius?: number) {
    cameraRig.setMode(mode);
    hud.setCameraLabel(mode);
    hud.setPaused(isPaused, mode);
    if (yaw !== undefined || pitch !== undefined || radius !== undefined) {
      cameraRig.setOrbit(yaw, pitch, radius);
    }
  },
  resume() {
    isPaused = false;
    player.grip.manualOverrideGrip = null;
    hud.setPaused(false, cameraRig.mode);
  },
  getRigInfo() {
    const isGlb = player.rig instanceof GlbHumanoidRig;
    return {
      isGlb,
      fileName: isGlb ? (player.rig as GlbHumanoidRig).report.fileName : 'builtin',
      mappedCount: isGlb ? (player.rig as GlbHumanoidRig).report.mappedCount : 0,
      locoBindings: player.getLocomotionBindings().map((b) => `${b.slot}:${b.clipName}`),
      mode: player.footwork.mode,
      replayActive: replay.isActive(),
    };
  },
  triggerDive(side: 'fh' | 'bh' = 'fh') {
    isPaused = false;
    hud.setPaused(false, cameraRig.mode);
    player.triggerDebugDive(side);
  },
  toggleReplay() {
    toggleReplay();
  },
  triggerHighlightReplay(
    subtitle = '⚡ 超級跳殺 · 368 km/h',
    focus: ReplayFocus = 'player',
    durationSec = 2.2
  ) {
    return startHighlightReplay(focus, subtitle, durationSec);
  },
  setAutoHighlightEnabled(enabled: boolean) {
    setAutoHighlight(Boolean(enabled), false);
  },
  getHighlightState() {
    return {
      autoHighlightEnabled,
      pendingHighlight,
      replay: replay.getState(),
    };
  },
  toggleAutoDemo() {
    toggleAutoDemo();
  },
  setDynamicCam(enabled: boolean) {
    cameraRig.setDynamicBwfFollow(Boolean(enabled));
    hud.setDynamicCamState(Boolean(enabled));
  },
  getAudioState() {
    return audio.getDebugInfo();
  },
  getMatchState() {
    return match.rules.getSnapshot();
  },
  setTouchMode(enabled: boolean) {
    setTouchMode(Boolean(enabled), false);
  },
  setSweetSpotEnabled(enabled: boolean) {
    setSweetSpot(Boolean(enabled), false);
  },
  setSmartAssistEnabled(enabled: boolean) {
    setSmartAssist(Boolean(enabled), false);
  },
  setAssistMode(mode: FootworkAssistMode) {
    if (isValidAssistMode(mode)) {
      setAssistMode(mode, false);
    }
  },
  getAssistMode() {
    return player.getAssistMode();
  },
  setBioOverlayOptions(opts: { showSkeleton?: boolean; showAngles?: boolean; showRacketTrail?: boolean }) {
    bioOverlay.setOptions(opts);
  },
  showMobileWelcome(visible: boolean) {
    hud.setMobileWelcomeVisible(Boolean(visible));
  },
  getShotContext() {
    return player.evaluateShotContext(shuttle);
  },
  setAiProfile(style: AiStyleId, difficulty: AiDifficultyId) {
    if (isValidAiStyle(style) && isValidAiDiff(difficulty)) {
      applyAiProfile(style, difficulty, false, true);
    }
  },
  getAiProfile() {
    return match.getAiProfile();
  },
  setPlayerArchetype(id: PlayerArchetypeId) {
    if (isValidPlayerArchetype(id)) {
      applyPlayerArchetype(id, false, true);
    }
  },
  getPlayerArchetype() {
    return player.getArchetype();
  },
  getStaminaState() {
    return {
      player: player.stamina.getSnapshot(),
      opponent: match.getOpponentStaminaSnapshot(),
      playerMetrics: player.stamina.getMetrics(),
      opponentMetrics: match.getOpponentStaminaMetrics(),
    };
  },
  toggleMatchStats(open?: boolean) {
    const next = open !== undefined ? Boolean(open) : !hud.isMatchStatsOpen();
    setMatchStatsOpen(next);
  },
  getMatchStats() {
    return {
      snapshot: match.rules.getSnapshot(),
      playerStamina: player.stamina.getMetrics(),
      opponentStamina: match.getOpponentStaminaMetrics(),
      endsSwapped: courtRefs.isCourtEndsSwapped(),
    };
  },
  simulateSideSwitch(reason: 'new_game' | 'deciding_interval' = 'new_game') {
    const next = !match.rules.endsSwapped;
    match.rules.endsSwapped = next;
    match.rules.sideSwitchCount += 1;
    match.rules.stats.sideSwitchCount = match.rules.sideSwitchCount;
    courtRefs.setCourtEndsSwapped(next);
    cameraRig.triggerSideSwitchSweep(next);
    audio.playSideSwitchChime(reason === 'deciding_interval');
    if (reason === 'new_game') {
      player.stamina.restoreFullForNewGame();
    } else {
      player.recoverBetweenPoints(40);
    }
    hud.updateScoreboard(match.rules.getSnapshot(), match.mode === 'ai');
    courtRefs.updateScoreboard({
      gameNumber: match.rules.gameNumber,
      playerGames: match.rules.playerGames,
      opponentGames: match.rules.opponentGames,
      playerPoints: match.rules.playerPoints,
      opponentPoints: match.rules.opponentPoints,
      server: match.rules.server,
      endsSwapped: next,
      playerLabel: player.getArchetype()?.shortLabel ?? 'YOU',
      opponentLabel: AI_STYLES[match.getAiProfile().style].shortLabel,
    });
    if (hud.isMatchStatsOpen()) refreshMatchStatsUi();
    hud.showToast(
      reason === 'deciding_interval' ? '決勝局 11 分換邊' : '局間換邊 · CHANGE ENDS',
      next ? '已切換至 B 端（主審移至右側）' : '已切換回 A 端（主審移至左側）',
      'info'
    );
    return { endsSwapped: next, sideSwitchCount: match.rules.sideSwitchCount };
  },
  setPreset(preset: 'male' | 'female' | 'builtin') {
    if (preset === 'builtin') {
      player.restoreBuiltInRig();
      hud.setMocapRigStatus('目前使用：內建雕塑運動員（雙腳 2-Bone IK 貼地鎖定）');
    } else {
      void loadBundledAthlete(preset, 'player');
    }
  },
};
