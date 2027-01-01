import { MathUtils } from 'three';
import { type GripType } from './GripSystem.ts';
import { type SkeletonPose, type Vec3Tuple } from './HumanoidRig.ts';

export type StrokeId =
  | 'fh_clear'
  | 'fh_smash'
  | 'fh_jump_smash'
  | 'fh_drop'
  | 'bh_clear'
  | 'bh_drop'
  | 'fh_drive'
  | 'bh_drive'
  | 'fh_net'
  | 'bh_net'
  | 'fh_lift'
  | 'bh_lift'
  | 'fh_dive_save'
  | 'bh_dive_save';

export type EaseKind = 'smooth' | 'whipIn' | 'snapOut' | 'linear';

export interface StrokeKeyframe {
  u: number;
  pose: SkeletonPose;
  /** Easing curve used when transitioning INTO this keyframe */
  ease?: EaseKind;
}

export interface StrokeSpec {
  id: StrokeId;
  label: string;
  grip: GripType;
  duration: number;
  impactU: number;
  prepU: number;
  keyframes: StrokeKeyframe[];
}

/**
 * Axis Convention (Three.js right-handed, character facing -Z, +Y up, +X right):
 * - Torso/Spine/Chest (+Y upward): NEGATIVE X = lean FORWARD (-Z); POSITIVE X = arch BACK (+Z).
 * - Head (+Y upward): POSITIVE X = look UP at overhead shuttle; NEGATIVE X = look DOWN at floor/net.
 * - Hips/Torso Yaw (Y): NEGATIVE Y = turn RIGHT (side-on for forehand, left shoulder to net);
 *                       POSITIVE Y = turn LEFT / BACK-TO-NET (for backhand overhead).
 * - Arms (-Y downward): POSITIVE X = swing FORWARD (-Z) and UP (+Y); NEGATIVE X = swing BACK (+Z).
 *   Right arm: POSITIVE Z = abduct outward right (+X). Left arm: NEGATIVE Z = abduct outward left (-X).
 * - Forearm Twist (Y): POSITIVE = anatomical PRONATION (內旋); NEGATIVE = anatomical SUPINATION (外旋).
 * - Legs (-Y downward): POSITIVE X = swing thigh FORWARD (-Z); NEGATIVE X = extend thigh BACK (+Z).
 *   rKneeFlex / lKneeFlex > 0 bends shin BACKWARD (+Z).
 */
function makePose(overrides: Partial<SkeletonPose> = {}): SkeletonPose {
  return {
    hipOffsetY: -0.065,
    hipOffsetZ: 0,
    hipOffsetX: 0,
    // Athletic forward lean toward net (-Z) with head lifted looking forward!
    hipsRot: [-0.08, -0.06, 0],
    spineRot: [-0.14, 0, 0],
    chestRot: [-0.08, 0, 0],
    headRot: [0.22, 0, 0],
    // Compact natural athletic guard at mid-chest/waist height (not crowding chin)
    rShoulderRot: [0.38, -0.14, 0.16],
    rElbowFlex: 1.12,
    rForearmTwist: -0.08,
    rWristRot: [-0.42, 0, 0.08],
    lShoulderRot: [0.36, 0.24, -0.18],
    lElbowFlex: 1.18,
    lWristRot: [0, 0, 0],
    // Natural shoulder-width athletic ready knees (~28-34 deg bend, zero frog bow-legs!)
    rHipRot: [0.26, -0.08, 0.10],
    rKneeFlex: 0.42,
    rAnkleRot: 0.14,
    lHipRot: [0.26, 0.08, -0.10],
    lKneeFlex: 0.42,
    lAnkleRot: 0.14,
    fingerSqueeze: 0.0,
    ...overrides,
  };
}

export const READY_POSE = makePose({
  hipOffsetY: -0.17,
  hipOffsetZ: 0.055,                // hips sit back over the heels to balance the deeper hip hinge
  hipsRot: [-0.24, -0.06, 0],       // real athletic hip hinge
  spineRot: [-0.19, 0, 0],
  chestRot: [-0.07, 0, 0],          // total torso lean ≈ 0.50 rad ≈ 28.6°
  headRot: [0.48, 0, 0],            // eyes level toward the net despite the deeper lean
  rShoulderRot: [0.58, -0.18, 0.24],
  rElbowFlex: 1.24,
  rForearmTwist: -0.08,
  rWristRot: [0.44, 0, 0.08],       // wrist cocked → racket head UP in front of the chest
  lShoulderRot: [0.78, 0.22, -0.38],
  lElbowFlex: 1.32,                 // non-racket hand raised to chest height for balance
  rHipRot: [0.90, -0.10, 0.18],
  rKneeFlex: 1.30,                  // deep loaded athletic ready squat
  rAnkleRot: 0.64,                  // hipsX + hipX − knee + ankle = −0.24 + 0.90 − 1.30 + 0.64 = 0 → foot flat
  lHipRot: [0.90, 0.10, -0.18],
  lKneeFlex: 1.30,
  lAnkleRot: 0.64,
});

function lerpVec3(a: Vec3Tuple, b: Vec3Tuple, t: number): Vec3Tuple {
  return [
    MathUtils.lerp(a[0], b[0], t),
    MathUtils.lerp(a[1], b[1], t),
    MathUtils.lerp(a[2], b[2], t),
  ];
}

export function blendPoses(a: SkeletonPose, b: SkeletonPose, t: number): SkeletonPose {
  return {
    hipOffsetY: MathUtils.lerp(a.hipOffsetY, b.hipOffsetY, t),
    hipOffsetZ: MathUtils.lerp(a.hipOffsetZ, b.hipOffsetZ, t),
    hipOffsetX: MathUtils.lerp(a.hipOffsetX, b.hipOffsetX, t),
    hipsRot: lerpVec3(a.hipsRot, b.hipsRot, t),
    spineRot: lerpVec3(a.spineRot, b.spineRot, t),
    chestRot: lerpVec3(a.chestRot, b.chestRot, t),
    headRot: lerpVec3(a.headRot, b.headRot, t),
    rShoulderRot: lerpVec3(a.rShoulderRot, b.rShoulderRot, t),
    rElbowFlex: MathUtils.lerp(a.rElbowFlex, b.rElbowFlex, t),
    rForearmTwist: MathUtils.lerp(a.rForearmTwist, b.rForearmTwist, t),
    rWristRot: lerpVec3(a.rWristRot, b.rWristRot, t),
    lShoulderRot: lerpVec3(a.lShoulderRot, b.lShoulderRot, t),
    lElbowFlex: MathUtils.lerp(a.lElbowFlex, b.lElbowFlex, t),
    lWristRot: lerpVec3(a.lWristRot, b.lWristRot, t),
    rHipRot: lerpVec3(a.rHipRot, b.rHipRot, t),
    rKneeFlex: MathUtils.lerp(a.rKneeFlex, b.rKneeFlex, t),
    rAnkleRot: MathUtils.lerp(a.rAnkleRot, b.rAnkleRot, t),
    lHipRot: lerpVec3(a.lHipRot, b.lHipRot, t),
    lKneeFlex: MathUtils.lerp(a.lKneeFlex, b.lKneeFlex, t),
    lAnkleRot: MathUtils.lerp(a.lAnkleRot, b.lAnkleRot, t),
    fingerSqueeze: MathUtils.lerp(a.fingerSqueeze, b.fingerSqueeze, t),
    leftHandPinch: MathUtils.lerp(a.leftHandPinch ?? 0, b.leftHandPinch ?? 0, t),
  };
}

/** Blend upper body from `upper` onto `base` (allows footwork while already coiled!) */
export function blendUpperBody(base: SkeletonPose, upper: SkeletonPose, weight: number): SkeletonPose {
  return {
    ...base,
    spineRot: lerpVec3(base.spineRot, upper.spineRot, weight),
    chestRot: lerpVec3(base.chestRot, upper.chestRot, weight),
    headRot: lerpVec3(base.headRot, upper.headRot, weight),
    rShoulderRot: lerpVec3(base.rShoulderRot, upper.rShoulderRot, weight),
    rElbowFlex: MathUtils.lerp(base.rElbowFlex, upper.rElbowFlex, weight),
    rForearmTwist: MathUtils.lerp(base.rForearmTwist, upper.rForearmTwist, weight),
    rWristRot: lerpVec3(base.rWristRot, upper.rWristRot, weight),
    lShoulderRot: lerpVec3(base.lShoulderRot, upper.lShoulderRot, weight),
    lElbowFlex: MathUtils.lerp(base.lElbowFlex, upper.lElbowFlex, weight),
    lWristRot: lerpVec3(base.lWristRot, upper.lWristRot, weight),
    fingerSqueeze: MathUtils.lerp(base.fingerSqueeze, upper.fingerSqueeze, weight),
    leftHandPinch: MathUtils.lerp(base.leftHandPinch ?? 0, upper.leftHandPinch ?? 0, weight),
  };
}

function applyEase(t: number, ease: EaseKind = 'smooth'): number {
  const c = Math.max(0, Math.min(1, t));
  switch (ease) {
    case 'linear':
      return c;
    case 'whipIn':
      // Explosive proximal-to-distal acceleration into the strike frame
      return Math.pow(c, 2.35);
    case 'snapOut':
      // Rapid eccentric braking / checked follow-through (drop, net, backhand clear)
      return 1 - Math.pow(1 - c, 2.8);
    case 'smooth':
    default:
      return c * c * (3 - 2 * c);
  }
}

export const SERVE_READY_POSE = makePose({
  hipOffsetY: -0.075,
  hipOffsetZ: 0.02,
  hipOffsetX: 0,
  // Side-on BWF serve stance: left shoulder angled toward net, weight balanced
  hipsRot: [-0.14, -0.52, 0],
  spineRot: [-0.10, -0.14, 0],
  chestRot: [-0.06, -0.10, 0],
  headRot: [0.24, 0.52, 0],
  // Racket arm cocked low-back behind right hip for underhand serve pendulum
  rShoulderRot: [-0.26, -0.22, 0.24],
  rElbowFlex: 0.92,
  rForearmTwist: -0.35,
  rWristRot: [-0.32, 0, 0.14],
  // Non-racket left arm extended forward-down across waist pinching the shuttlecock
  lShoulderRot: [0.76, 0.36, -0.14],
  lElbowFlex: 0.58,
  lWristRot: [-0.18, 0.12, 0.10],
  leftHandPinch: 1.0,
  rHipRot: [0.28, -0.10, 0.10],
  rKneeFlex: 0.44,
  rAnkleRot: 0.22,
  lHipRot: [0.46, 0.10, -0.08],
  lKneeFlex: 0.52,
  lAnkleRot: 0.18,
});

export const SERVE_BACKSWING_POSE = makePose({
  hipOffsetY: -0.085,
  hipOffsetZ: 0.03,
  hipOffsetX: 0,
  hipsRot: [-0.15, -0.58, 0],
  spineRot: [-0.11, -0.18, 0],
  chestRot: [-0.07, -0.14, 0],
  headRot: [0.25, 0.58, 0],
  // Deeper right-arm windup while left hand holds the shuttle steady in front
  rShoulderRot: [-0.46, -0.28, 0.28],
  rElbowFlex: 0.98,
  rForearmTwist: -0.46,
  rWristRot: [-0.42, 0, 0.16],
  lShoulderRot: [0.78, 0.35, -0.13],
  lElbowFlex: 0.56,
  lWristRot: [-0.18, 0.12, 0.10],
  leftHandPinch: 1.0,
  rHipRot: [0.22, -0.12, 0.10],
  rKneeFlex: 0.48,
  rAnkleRot: 0.24,
  lHipRot: [0.50, 0.12, -0.08],
  lKneeFlex: 0.54,
  lAnkleRot: 0.18,
});

const KINETIC_CHAIN_STROKES = new Set<StrokeId>([
  'fh_clear',
  'fh_smash',
  'fh_jump_smash',
  'fh_drop',
  'bh_clear',
  'bh_drop',
  'fh_drive',
  'bh_drive',
  'fh_lift',
  'bh_lift',
]);

function sampleRawStrokePose(spec: StrokeSpec, u: number): SkeletonPose {
  const clamped = Math.max(0, Math.min(1, u));
  const kfs = spec.keyframes;
  for (let i = 1; i < kfs.length; i++) {
    if (clamped <= kfs[i].u) {
      const a = kfs[i - 1];
      const b = kfs[i];
      const span = Math.max(1e-4, b.u - a.u);
      const localT = (clamped - a.u) / span;
      const eased = applyEase(localT, b.ease ?? 'smooth');
      return blendPoses(a.pose, b.pose, eased);
    }
  }
  return kfs[kfs.length - 1].pose;
}

export function sampleStrokePose(spec: StrokeSpec, u: number): SkeletonPose {
  const clamped = Math.max(0, Math.min(1, u));
  if (
    !KINETIC_CHAIN_STROKES.has(spec.id) ||
    clamped <= spec.prepU ||
    clamped >= spec.impactU
  ) {
    const pose = sampleRawStrokePose(spec, clamped);
    return pose.leftHandPinch ? { ...pose, leftHandPinch: 0 } : pose;
  }

  // Proximal-to-distal kinetic-chain phase staggering:
  // bump === 0 at prepU and EXACTLY impactU so contact keyframe & offsets stay 100% invariant!
  const p = (clamped - spec.prepU) / Math.max(0.05, spec.impactU - spec.prepU);
  const bump = Math.sin(Math.PI * p);
  if (bump <= 1e-4) {
    const pose = sampleRawStrokePose(spec, clamped);
    return pose.leftHandPinch ? { ...pose, leftHandPinch: 0 } : pose;
  }

  const uProximal = MathUtils.clamp(clamped + 0.032 * bump, spec.prepU, spec.impactU);
  const uTorso = MathUtils.clamp(clamped + 0.018 * bump, spec.prepU, spec.impactU);
  const uDistal = MathUtils.clamp(clamped - 0.030 * bump, spec.prepU, spec.impactU);

  const pProx = sampleRawStrokePose(spec, uProximal);
  const pTorso = sampleRawStrokePose(spec, uTorso);
  const pArm = sampleRawStrokePose(spec, clamped);
  const pDist = sampleRawStrokePose(spec, uDistal);

  return {
    hipOffsetY: pProx.hipOffsetY,
    hipOffsetZ: pProx.hipOffsetZ,
    hipOffsetX: pProx.hipOffsetX,
    hipsRot: pProx.hipsRot,
    spineRot: pTorso.spineRot,
    chestRot: pTorso.chestRot,
    headRot: pTorso.headRot,
    rShoulderRot: pArm.rShoulderRot,
    rElbowFlex: pArm.rElbowFlex,
    rForearmTwist: pDist.rForearmTwist,
    rWristRot: pDist.rWristRot,
    lShoulderRot: pTorso.lShoulderRot,
    lElbowFlex: pTorso.lElbowFlex,
    lWristRot: pTorso.lWristRot,
    rHipRot: pProx.rHipRot,
    rKneeFlex: pProx.rKneeFlex,
    rAnkleRot: pProx.rAnkleRot,
    lHipRot: pProx.lHipRot,
    lKneeFlex: pProx.lKneeFlex,
    lAnkleRot: pProx.lAnkleRot,
    fingerSqueeze: pDist.fingerSqueeze,
    leftHandPinch: 0,
  };
}

export function getStrokePhaseLabel(
  spec: StrokeSpec | null,
  u: number,
  isPrepared: boolean,
  isSplitStep: boolean
): string {
  if (isSplitStep) return '啟動步 (Split-Step)';
  if (!spec) {
    return isPrepared ? '側身架拍預備 (Preparation)' : '待機準備 (Ready)';
  }
  if (spec.id === 'fh_dive_save' || spec.id === 'bh_dive_save') {
    if (u < 0.24) return '魚躍蹬地起撲 (Dive Launch)';
    if (u < 0.48) return '全伸展魚躍救球 (Diving Save)';
    if (u < 0.72) return '撐地滑行緩衝 (Mat Slide Brace)';
    return '急起回位 (Scramble Recovery)';
  }
  if (spec.id === 'fh_net' || spec.id === 'bh_net') {
    if (u < 0.3) return '上網箭步伸拍 (Forecourt Lunge)';
    if (u < spec.impactU + 0.08) return '細微搓球/放網 (Tumbling Brush)';
    return '短促收拍回動 (Controlled Recovery)';
  }
  if (spec.id === 'fh_lift' || spec.id === 'bh_lift') {
    if (u < 0.3) return '上網箭步沉拍 (Lunge & Drop)';
    if (u < spec.impactU + 0.08) {
      return spec.grip === 'backhand_thumb' ? '反手外旋挑球 (BH Lift Whip)' : '正手內旋挑球 (FH Lift Whip)';
    }
    return '推蹬回位 (Push-off Recovery)';
  }
  if (spec.id === 'fh_drop') {
    if (u < 0.28) return '隱蔽架拍 (Deceptive Prep)';
    if (u < 0.48) return '引拍減速 (Decel & Slice)';
    if (u < spec.impactU + 0.08) return '輕切卸力 (Soft Slice Check)';
    return '短促煞車收拍 (Checked Finish)';
  }
  if (spec.grip === 'backhand_thumb' && (spec.id === 'bh_clear' || spec.id === 'bh_drop')) {
    if (u < 0.30) return '轉身低肘引拍 (Low-Elbow Prep)';
    if (u < 0.48) return '抬肘蓄力邁步 (Elbow Lead & Step)';
    if (u < spec.impactU + 0.06) return '外旋頂指擊球 (Supination Snap)';
    return '急停制動回位 (Recoil Check)';
  }
  if (u < 0.28) return '側身架拍 (Side-On Prep)';
  if (u < 0.46) return spec.id === 'fh_jump_smash' ? '騰空反弓倒拍 (Airborne Arch)' : '倒拍引臂 (Racket Drop)';
  if (u < spec.impactU + 0.06) {
    return spec.grip === 'backhand_thumb'
      ? '外旋頂指擊球 (Supination Snap)'
      : '內旋鞭打擊球 (Pronation Whip)';
  }
  return spec.grip === 'backhand_thumb' ? '急停制動回位 (Recoil Check)' : '隨揮剪刀步 (Follow-through)';
}

// ============================================================================
// 1. FOREHAND OVERHEAD CLEAR (正手高遠球 — Upright high contact + Scissor-kick)
// ============================================================================
const fhOverheadPrep = makePose({
  hipOffsetY: -0.1,
  // Full ~90° side-on stance: left shoulder toward net (-Z), right hip back (+Z)
  hipsRot: [-0.04, -1.04, 0],
  spineRot: [0.02, -0.24, -0.06],
  chestRot: [0.04, -0.18, -0.05],
  headRot: [0.34, 0.94, 0], // look UP toward high shuttle!
  // Right arm ~90° loaded behind shoulder, racket raised up
  rShoulderRot: [1.45, -0.30, 0.98],
  rElbowFlex: 1.52,
  rForearmTwist: -0.42, // supinated prep
  rWristRot: [-0.36, 0, 0.12],
  // Left arm pointing UP toward shuttle for sighting & balance
  lShoulderRot: [2.12, 0.14, -0.30],
  lElbowFlex: 0.20,
  // Left leg forward, right leg back loading weight
  rHipRot: [-0.14, -0.28, 0.24],
  rKneeFlex: 0.56,
  lHipRot: [0.44, 0.16, -0.2],
  lKneeFlex: 0.42,
  fingerSqueeze: 0.0,
});

const fhClearDrop = makePose({
  hipOffsetY: -0.05,
  hipsRot: [-0.02, -0.42, 0], // hips lead rotation first!
  spineRot: [0.12, -0.32, -0.08], // slight back arch storing elastic energy
  chestRot: [0.14, -0.22, -0.06],
  headRot: [0.38, 0.55, 0],
  // Elbow lags behind torso rotation to stretch chest while racket drops behind back
  rShoulderRot: [2.32, -0.14, 0.52],
  rElbowFlex: 2.04,
  rForearmTwist: -0.78, // deeply supinated right before explosive pronation
  rWristRot: [-0.35, 0, 0.06],
  // Left arm begins tucking down to accelerate chest rotation
  lShoulderRot: [1.22, 0.22, -0.48],
  lElbowFlex: 0.85,
  rHipRot: [-0.16, -0.16, 0.22],
  rKneeFlex: 0.36,
  lHipRot: [0.28, 0.1, -0.18],
  lKneeFlex: 0.28,
  fingerSqueeze: 0.15,
});

const fhClearImpact = makePose({
  hipOffsetY: 0.12,
  hipsRot: [-0.04, -0.16, 0],
  spineRot: [-0.02, 0.04, 0.0], // tall upright posture for deep upward clear!
  chestRot: [0.0, 0.04, 0.0],
  headRot: [0.30, 0.08, 0],
  // High overhead extension on RIGHT-FRONT forehand side + crisp forearm pronation
  rShoulderRot: [2.72, -0.04, 0.72],
  rElbowFlex: 0.18,
  rForearmTwist: 0.72,
  rWristRot: [-0.08, 0, -0.04],
  lShoulderRot: [0.36, 0.1, -0.34],
  lElbowFlex: 1.38,
  rHipRot: [0.34, -0.06, 0.16],
  rKneeFlex: 0.16,
  lHipRot: [-0.32, 0.06, -0.16],
  lKneeFlex: 0.22,
  fingerSqueeze: 1.0, // crisp finger squeeze (屈指發力)
});

const fhClearFollow = makePose({
  hipOffsetY: -0.08,
  hipOffsetZ: -0.14,
  hipsRot: [-0.12, 0.42, 0],
  spineRot: [-0.18, 0.26, 0.06], // forward recovery lean
  chestRot: [-0.12, 0.3, 0.06],
  headRot: [0.22, -0.38, 0],
  // Sweeping follow-through across left hip
  rShoulderRot: [0.82, 0.85, -0.35],
  rElbowFlex: 0.92,
  rForearmTwist: 1.18,
  rWristRot: [0.16, 0, -0.1],
  lShoulderRot: [0.06, -0.22, -0.58],
  lElbowFlex: 0.88,
  // Wide scissor-kick landing: right leg forward pushing into court, left leg trailing back
  rHipRot: [0.56, -0.08, 0.18],
  rKneeFlex: 0.56,
  lHipRot: [-0.42, 0.08, -0.16],
  lKneeFlex: 0.38,
  fingerSqueeze: 0.2,
});

// ============================================================================
// 2. FOREHAND SMASH & JUMP SMASH (正手重殺 / 跳殺 — Deep Arch -> Forward Crunch!)
// ============================================================================
const fhSmashArch = makePose({
  hipOffsetY: -0.02,
  hipsRot: [0.06, -0.52, 0],
  // Deep bow-and-arrow back arch (反弓, positive X = arch backward!)
  spineRot: [0.24, -0.3, -0.08],
  chestRot: [0.22, -0.22, -0.06],
  headRot: [0.26, 0.58, 0],
  rShoulderRot: [2.38, -0.14, 0.54],
  rElbowFlex: 2.08,
  rForearmTwist: -0.85,
  rWristRot: [-0.42, 0, 0.06],
  lShoulderRot: [1.38, 0.2, -0.45],
  lElbowFlex: 0.72,
  rHipRot: [-0.22, -0.14, 0.2],
  rKneeFlex: 0.44,
  lHipRot: [0.24, 0.1, -0.18],
  lKneeFlex: 0.32,
  fingerSqueeze: 0.15,
});

const fhSmashImpact = makePose({
  hipOffsetY: 0.15,
  hipOffsetZ: -0.1,
  hipsRot: [-0.10, -0.10, 0],
  // Explosive forward abdominal crunch while striking cleanly on RIGHT-FRONT side!
  spineRot: [-0.16, 0.06, 0.02],
  chestRot: [-0.12, 0.08, 0.02],
  headRot: [0.24, 0.04, 0],
  rShoulderRot: [2.58, -0.04, 0.76],
  rElbowFlex: 0.18,
  rForearmTwist: 0.98,
  rWristRot: [0.16, 0, -0.04],
  lShoulderRot: [0.25, 0.08, -0.26],
  lElbowFlex: 1.48,
  rHipRot: [0.46, -0.06, 0.16],
  rKneeFlex: 0.22,
  lHipRot: [-0.42, 0.06, -0.16],
  lKneeFlex: 0.28,
  fingerSqueeze: 1.0,
});

const fhSmashFollow = makePose({
  hipOffsetY: -0.16,
  hipOffsetZ: -0.24,
  hipsRot: [-0.18, 0.52, 0],
  // Heavy forward crunch & deep follow-through whipping past left knee!
  spineRot: [-0.32, 0.34, 0.1],
  chestRot: [-0.22, 0.38, 0.1],
  headRot: [0.34, -0.45, 0],
  rShoulderRot: [0.32, 0.95, -0.45],
  rElbowFlex: 0.78,
  rForearmTwist: 1.32,
  rWristRot: [0.32, 0, -0.14],
  lShoulderRot: [-0.15, -0.28, -0.68],
  lElbowFlex: 0.72,
  rHipRot: [0.56, -0.08, 0.12],
  rKneeFlex: 0.68,
  lHipRot: [-0.38, 0.08, -0.12],
  lKneeFlex: 0.42,
  fingerSqueeze: 0.25,
});

const fhJumpLaunch = makePose({
  hipOffsetY: -0.24,
  hipsRot: [-0.16, -0.85, 0], // deep coiled crouch before vertical explosion
  spineRot: [-0.18, -0.24, -0.06],
  chestRot: [-0.08, -0.18, -0.05],
  headRot: [0.42, 0.78, 0],
  rShoulderRot: [1.48, -0.22, 0.84],
  rElbowFlex: 1.52,
  rForearmTwist: -0.48,
  rWristRot: [-0.36, 0, 0.12],
  lShoulderRot: [2.1, 0.12, -0.36],
  lElbowFlex: 0.26,
  rHipRot: [0.64, -0.20, 0.24],
  rKneeFlex: 1.08,
  rAnkleRot: 0.60,
  lHipRot: [0.66, 0.18, -0.24],
  lKneeFlex: 1.08,
  lAnkleRot: 0.60,
  fingerSqueeze: 0.0,
});

const fhJumpArchEntry = makePose({
  hipOffsetY: 0.46,
  hipsRot: [0.12, -0.60, -0.03],
  spineRot: [0.28, -0.30, -0.08],
  chestRot: [0.26, -0.24, -0.06],
  headRot: [0.22, 0.56, 0],
  rShoulderRot: [2.38, -0.10, 0.48],
  rElbowFlex: 2.06,
  rForearmTwist: -0.84,
  rWristRot: [-0.42, 0, 0.06],
  lShoulderRot: [1.62, 0.20, -0.44],
  lElbowFlex: 0.54,
  rHipRot: [-0.42, -0.10, 0.14],
  rKneeFlex: 1.40,
  rAnkleRot: -0.28,
  lHipRot: [-0.48, 0.10, -0.14],
  lKneeFlex: 1.34,
  lAnkleRot: -0.28,
  fingerSqueeze: 0.10,
});

const fhJumpArch = makePose({
  hipOffsetY: 0.54, // peak apex C-arch hold!
  hipsRot: [0.16, -0.64, -0.04],
  // Iconic BWF Jump Smash full back arch (反弓, positive X!)
  spineRot: [0.34, -0.32, -0.10],
  chestRot: [0.32, -0.26, -0.08],
  headRot: [0.20, 0.58, 0],
  rShoulderRot: [2.44, -0.08, 0.46],
  rElbowFlex: 2.12,
  rForearmTwist: -0.90,
  rWristRot: [-0.46, 0, 0.06],
  lShoulderRot: [1.46, 0.22, -0.46],
  lElbowFlex: 0.62,
  // Both legs tucked sharply backward in mid-air bow shape!
  rHipRot: [-0.50, -0.10, 0.14],
  rKneeFlex: 1.52,
  rAnkleRot: -0.36,
  lHipRot: [-0.56, 0.10, -0.14],
  lKneeFlex: 1.46,
  lAnkleRot: -0.36,
  fingerSqueeze: 0.14,
});

const fhJumpImpact = makePose({
  hipOffsetY: 0.50,
  hipOffsetZ: -0.08,
  hipsRot: [-0.10, -0.10, 0],
  // Mid-air pike/crunch while striking cleanly on RIGHT-FRONT overhead side!
  spineRot: [-0.20, 0.06, 0.02],
  chestRot: [-0.15, 0.08, 0.02],
  headRot: [0.24, 0.04, 0],
  rShoulderRot: [2.56, -0.04, 0.78],
  rElbowFlex: 0.18,
  rForearmTwist: 1.00,
  rWristRot: [0.20, 0, -0.04],
  lShoulderRot: [0.20, 0.08, -0.30],
  lElbowFlex: 1.50,
  // Dramatic mid-air scissor-kick leg swap!
  rHipRot: [0.76, -0.08, 0.10],
  rKneeFlex: 0.42,
  rAnkleRot: -0.18,
  lHipRot: [-0.58, 0.08, -0.10],
  lKneeFlex: 0.68,
  lAnkleRot: -0.30,
  fingerSqueeze: 1.0,
});

const fhJumpScissorFollow = makePose({
  hipOffsetY: 0.22,
  hipOffsetZ: -0.18,
  hipsRot: [-0.15, 0.36, 0],
  spineRot: [-0.26, 0.24, 0.07],
  chestRot: [-0.20, 0.26, 0.07],
  headRot: [0.30, -0.34, 0],
  rShoulderRot: [0.76, 0.86, -0.36],
  rElbowFlex: 0.66,
  rForearmTwist: 1.24,
  rWristRot: [0.28, 0, -0.12],
  lShoulderRot: [-0.10, -0.24, -0.64],
  lElbowFlex: 0.82,
  rHipRot: [0.86, -0.08, 0.10],
  rKneeFlex: 0.38,
  rAnkleRot: -0.12,
  lHipRot: [-0.66, 0.08, -0.10],
  lKneeFlex: 0.74,
  lAnkleRot: -0.34,
  fingerSqueeze: 0.40,
});

// ============================================================================
// 3. FOREHAND DROP / SLICE DROP (正手切球 — Deceptive Prep -> Abrupt Checked Finish!)
// ============================================================================
const fhDropImpact = makePose({
  hipOffsetY: 0.01,
  hipsRot: [-0.06, -0.18, 0],
  // Upright, controlled, decelerated trunk
  spineRot: [-0.08, 0.02, 0.0],
  chestRot: [-0.05, 0.04, 0.0],
  headRot: [0.26, 0.06, 0],
  // Muted pronation + gentle slice angle on RIGHT-FRONT forehand side
  rShoulderRot: [2.50, -0.02, 0.62],
  rElbowFlex: 0.22,
  rForearmTwist: 0.35,
  rWristRot: [0.10, 0.14, -0.06],
  lShoulderRot: [0.58, 0.16, -0.38],
  lElbowFlex: 1.15,
  rHipRot: [0.16, -0.08, 0.18],
  rKneeFlex: 0.24,
  lHipRot: [-0.12, 0.06, -0.16],
  lKneeFlex: 0.26,
  fingerSqueeze: 0.45, // soft touch, NOT full clamp!
});

const fhDropCheckFollow = makePose({
  hipOffsetY: -0.08,
  hipOffsetZ: -0.08,
  hipsRot: [-0.08, 0.14, 0],
  spineRot: [-0.12, 0.1, 0.02],
  chestRot: [-0.08, 0.12, 0.02],
  headRot: [0.22, -0.12, 0],
  // Short, high CHECKED stop in front of left chest/shoulder — completely distinct from smash/clear!
  rShoulderRot: [1.65, 0.42, -0.12],
  rElbowFlex: 0.68,
  rForearmTwist: 0.78,
  rWristRot: [0.24, 0.12, -0.12],
  lShoulderRot: [0.42, 0.1, -0.45],
  lElbowFlex: 1.0,
  rHipRot: [0.34, -0.1, 0.18],
  rKneeFlex: 0.46,
  lHipRot: [-0.14, 0.1, -0.18],
  lKneeFlex: 0.36,
  fingerSqueeze: 0.2,
});

// ============================================================================
// 4. BACKHAND OVERHEAD CLEAR & DROP (反手高遠 / 過渡 — Low-Elbow Prep -> Elbow Lead -> Simultaneous Lunge Impact!)
// ============================================================================
const bhOverheadPrep = makePose({
  hipOffsetY: -0.1,
  // Full back-to-net pivot!
  hipsRot: [-0.06, 2.08, 0],
  spineRot: [-0.10, 0.35, 0.05],
  chestRot: [-0.06, 0.28, 0.05],
  headRot: [0.24, -1.25, 0], // peering over right shoulder toward shuttle!
  // LOW elbow tucked near bottom of ribs before driving upward with hips & legs
  rShoulderRot: [0.68, 0.96, -0.18],
  rElbowFlex: 1.66,
  rForearmTwist: 0.62, // pronated before explosive supination snap
  rWristRot: [-0.24, 0, 0.10],
  lShoulderRot: [0.35, -0.2, -0.58],
  lElbowFlex: 0.85,
  // Left leg loaded back before right-leg lunge stride
  rHipRot: [0.18, 0.12, 0.18],
  rKneeFlex: 0.46,
  lHipRot: [0.22, -0.14, -0.18],
  lKneeFlex: 0.56,
  fingerSqueeze: 0.0,
});

const bhOverheadElbowLead = makePose({
  hipOffsetY: -0.09,
  hipsRot: [-0.05, 1.98, 0],
  spineRot: [-0.08, 0.28, 0.05],
  chestRot: [-0.04, 0.22, 0.05],
  headRot: [0.30, -1.20, 0],
  // Elbow drives UP high toward shuttle while right leg strides forward toward corner
  rShoulderRot: [1.72, 0.52, -0.36],
  rElbowFlex: 1.72,
  rForearmTwist: 0.78,
  rWristRot: [-0.30, 0, 0.14],
  lShoulderRot: [0.24, -0.22, -0.70],
  lElbowFlex: 0.70,
  rHipRot: [0.52, 0.16, 0.18],
  rKneeFlex: 0.52,
  lHipRot: [-0.26, -0.16, -0.18],
  lKneeFlex: 0.40,
  fingerSqueeze: 0.12,
});

const bhOverheadImpact = makePose({
  hipOffsetY: 0.02,
  hipsRot: [-0.04, 1.18, 0],
  spineRot: [-0.05, 0.16, 0.06],
  chestRot: [0.02, 0.12, 0.05],
  headRot: [0.34, -1.04, 0],
  // Reaching UP & LEFT (-X) clearly on backhand overhead side + sharp supination snap!
  rShoulderRot: [2.50, 0.24, 0.42],
  rElbowFlex: 0.18,
  rForearmTwist: -0.92,
  rWristRot: [-0.14, 0, -0.20],
  lShoulderRot: [0.15, -0.25, -0.82],
  lElbowFlex: 0.52,
  // Right racket leg lands & plants simultaneously at impact!
  rHipRot: [0.66, 0.12, 0.12],
  rKneeFlex: 0.72,
  lHipRot: [-0.36, -0.12, -0.12],
  lKneeFlex: 0.36,
  fingerSqueeze: 1.0, // sharp thumb + finger squeeze at impact!
});

const bhDropImpact = makePose({
  hipOffsetY: 0.0,
  hipsRot: [-0.04, 1.18, 0],
  spineRot: [-0.05, 0.16, 0.06],
  chestRot: [0.02, 0.12, 0.05],
  headRot: [0.34, -1.04, 0],
  // Softer deceleration, slightly lower contact & restrained supination for controlled drop
  rShoulderRot: [2.42, 0.22, 0.38],
  rElbowFlex: 0.24,
  rForearmTwist: -0.58,
  rWristRot: [-0.10, 0.06, -0.18],
  lShoulderRot: [0.15, -0.25, -0.82],
  lElbowFlex: 0.52,
  rHipRot: [0.66, 0.12, 0.12],
  rKneeFlex: 0.72,
  lHipRot: [-0.36, -0.12, -0.12],
  lKneeFlex: 0.36,
  fingerSqueeze: 0.42,
});

const bhOverheadRecoilCheck = makePose({
  hipOffsetY: -0.08,
  hipsRot: [-0.08, 1.26, 0],
  spineRot: [-0.08, 0.18, 0.05],
  chestRot: [-0.06, 0.10, 0.03],
  headRot: [0.24, -0.88, 0],
  // Classic BWF abrupt stop & elbow-back recoil right after extension (NOT swinging down across body!)
  rShoulderRot: [2.18, 0.18, -0.18],
  rElbowFlex: 0.58,
  rForearmTwist: -1.18,
  rWristRot: [-0.18, 0, -0.22],
  lShoulderRot: [0.32, -0.1, -0.58],
  lElbowFlex: 0.78,
  rHipRot: [0.32, 0.1, 0.18],
  rKneeFlex: 0.44,
  lHipRot: [-0.18, -0.1, -0.18],
  lKneeFlex: 0.38,
  fingerSqueeze: 0.2,
});

// ============================================================================
// 5. FOREHAND & BACKHAND DRIVES (正反手平抽 — Low Crouch + Compact Horizontal Whip!)
// ============================================================================
const driveCrouchBase = {
  hipOffsetY: -0.20,
  rHipRot: [0.56, -0.10, 0.13] as Vec3Tuple,
  rKneeFlex: 0.82,
  rAnkleRot: 0.18,
  lHipRot: [0.56, 0.10, -0.13] as Vec3Tuple,
  lKneeFlex: 0.82,
  lAnkleRot: 0.18,
};

const fhDrivePrep = makePose({
  ...driveCrouchBase,
  hipsRot: [-0.14, -0.52, 0],
  spineRot: [-0.22, -0.22, 0],
  chestRot: [-0.12, -0.18, 0],
  headRot: [0.32, 0.48, 0],
  // Compact elbow-out horizontal cock at chest height
  rShoulderRot: [1.05, -0.45, 1.05],
  rElbowFlex: 1.18,
  rForearmTwist: -0.68,
  rWristRot: [-0.32, 0, 0.1],
  lShoulderRot: [0.68, 0.2, -0.48],
  lElbowFlex: 0.88,
});

const fhDriveImpact = makePose({
  ...driveCrouchBase,
  hipsRot: [-0.14, -0.16, 0],
  spineRot: [-0.20, 0.02, 0.0],
  chestRot: [-0.10, 0.04, 0.0],
  headRot: [0.32, 0.08, 0],
  // Crisp horizontal pronation punch on RIGHT-FRONT forehand side
  rShoulderRot: [1.38, -0.22, 0.62],
  rElbowFlex: 0.28,
  rForearmTwist: 0.68,
  rWristRot: [0.06, 0, 0.02],
  lShoulderRot: [0.28, -0.12, -0.62],
  lElbowFlex: 1.05,
  fingerSqueeze: 1.0,
});

const fhDriveFollow = makePose({
  ...driveCrouchBase,
  hipsRot: [-0.14, 0.18, 0],
  spineRot: [-0.18, 0.14, 0.02],
  chestRot: [-0.08, 0.10, 0.02],
  headRot: [0.30, -0.16, 0],
  // Fluid horizontal carry-through across mid-chest into quick recovery guard
  rShoulderRot: [1.28, 0.46, -0.06],
  rElbowFlex: 0.68,
  rForearmTwist: 1.05,
  rWristRot: [0.16, 0, -0.08],
  lShoulderRot: [0.32, -0.18, -0.56],
  lElbowFlex: 0.96,
  fingerSqueeze: 0.25,
});

const bhDrivePrep = makePose({
  ...driveCrouchBase,
  hipsRot: [-0.14, 0.42, 0],
  spineRot: [-0.22, 0.26, 0],
  chestRot: [-0.12, 0.22, 0],
  headRot: [0.32, -0.35, 0],
  // Compact tucked across left chest with elbow leading forward
  rShoulderRot: [1.18, 0.98, -0.18],
  rElbowFlex: 1.48,
  rForearmTwist: 0.65,
  rWristRot: [-0.25, 0, 0.08],
  lShoulderRot: [0.35, -0.24, -0.68],
  lElbowFlex: 0.95,
});

const bhDriveImpact = makePose({
  ...driveCrouchBase,
  hipsRot: [-0.14, 0.12, 0],
  spineRot: [-0.22, 0.08, 0.03],
  chestRot: [-0.12, 0.02, 0.02],
  headRot: [0.32, -0.1, 0],
  // Explosive horizontal thumb-grip supination punch on LEFT-FRONT side!
  rShoulderRot: [1.54, 0.18, -0.36],
  rElbowFlex: 0.24,
  rForearmTwist: -0.95,
  rWristRot: [-0.08, 0, -0.18],
  lShoulderRot: [0.15, -0.28, -0.82],
  lElbowFlex: 0.72,
  fingerSqueeze: 1.0,
});

const bhDriveFollow = makePose({
  ...driveCrouchBase,
  hipsRot: [-0.14, -0.08, 0],
  spineRot: [-0.18, -0.06, 0.0],
  chestRot: [-0.09, -0.04, 0.0],
  headRot: [0.30, 0.06, 0],
  // Crisp checked backhand follow-through (ready to fire next exchange immediately)
  rShoulderRot: [1.58, -0.14, -0.52],
  rElbowFlex: 0.48,
  rForearmTwist: -1.18,
  rWristRot: [-0.14, 0, -0.24],
  lShoulderRot: [0.28, -0.20, -0.68],
  lElbowFlex: 0.88,
  fingerSqueeze: 0.25,
});

// ============================================================================
// 6. FORECOURT DEEP RIGHT-LEG LUNGE — NET HAIRPIN (搓球) & LIFT (挑球)
// ============================================================================
const lungeBase = {
  hipOffsetY: -0.18, // Keeps right lunging shoe planted cleanly on court floor (y >= 0)!
  hipOffsetZ: -0.18,
  // Authentic hip-hinged torso over front right knee!
  hipsRot: [-0.16, 0.10, 0] as Vec3Tuple,
  spineRot: [-0.17, -0.04, 0.02] as Vec3Tuple,
  chestRot: [-0.09, -0.03, 0.02] as Vec3Tuple,
  headRot: [0.40, 0, 0] as Vec3Tuple, // eyes level watching the net tape!
  // Sleek athletic right-leg lunge: front shin vertical over heel; trailing left leg extended cleanly
  rHipRot: [0.84, -0.04, 0.02] as Vec3Tuple,
  rKneeFlex: 0.94,
  rAnkleRot: 0.24,
  lHipRot: [-0.36, 0.06, -0.02] as Vec3Tuple,
  lKneeFlex: 0.38,
  lAnkleRot: -0.34,
  // Non-racket left balance arm extended cleanly back/out!
  lShoulderRot: [-0.42, -0.20, -1.08] as Vec3Tuple,
  lElbowFlex: 0.16,
};

// Net Shot: early outstretched arm, minimal backswing, delicate cork-brushing touch, ultra-short finish!
const fhNetPrep = makePose({
  ...lungeBase,
  rShoulderRot: [1.26, -0.12, 0.2],
  rElbowFlex: 0.42,
  rForearmTwist: -0.40, // open under-shuttle face
  rWristRot: [-0.42, 0, 0.12],
  fingerSqueeze: 0.0,
});

const fhNetImpact = makePose({
  ...lungeBase,
  hipsRot: [-0.16, -0.06, 0],
  spineRot: [-0.17, -0.04, 0.0],
  chestRot: [-0.09, -0.02, 0.0],
  rShoulderRot: [1.42, -0.16, 0.34],
  rElbowFlex: 0.22,
  rForearmTwist: 0.22,
  rWristRot: [-0.20, 0.14, 0.12],
  fingerSqueeze: 0.32, // fine-motor finger touch!
});

const fhNetFollow = makePose({
  ...lungeBase,
  hipOffsetY: -0.14, // springy front-foot push-off initiating recovery
  rShoulderRot: [1.40, 0.10, 0.08],
  rElbowFlex: 0.30,
  rForearmTwist: 0.42,
  rWristRot: [-0.30, 0.18, 0.12],
  fingerSqueeze: 0.15,
});

const bhNetPrep = makePose({
  ...lungeBase,
  hipsRot: [-0.16, 0.38, 0],
  spineRot: [-0.17, 0.2, 0.04],
  chestRot: [-0.09, 0.16, 0.04],
  rShoulderRot: [1.26, 0.56, -0.14],
  rElbowFlex: 0.56,
  rForearmTwist: 0.30,
  rWristRot: [-0.38, 0, -0.06],
  fingerSqueeze: 0.0,
});

const bhNetImpact = makePose({
  ...lungeBase,
  hipsRot: [-0.16, 0.3, 0],
  spineRot: [-0.17, 0.14, 0.04],
  chestRot: [-0.09, 0.1, 0.03],
  rShoulderRot: [1.44, 0.18, -0.20],
  rElbowFlex: 0.24,
  rForearmTwist: -0.36, // delicate backhand brush across cork!
  rWristRot: [-0.30, -0.14, -0.12],
  fingerSqueeze: 0.34,
});

const bhNetFollow = makePose({
  ...lungeBase,
  hipOffsetY: -0.14, // springy front-foot push-off initiating recovery
  hipsRot: [-0.16, 0.26, 0],
  rShoulderRot: [1.40, 0.12, -0.18],
  rElbowFlex: 0.30,
  rForearmTwist: -0.46,
  rWristRot: [-0.26, -0.14, -0.10],
  fingerSqueeze: 0.15,
});

// Forehand & Backhand Lift: deep lunge dropping racket low -> explosive upward whip!
const fhLiftPrep = makePose({
  ...lungeBase,
  rShoulderRot: [0.84, -0.22, 0.36],
  rElbowFlex: 0.56,
  rForearmTwist: -0.62,
  rWristRot: [-0.22, 0, 0.12],
  fingerSqueeze: 0.0,
});

const fhLiftImpact = makePose({
  ...lungeBase,
  hipOffsetY: -0.26,
  hipsRot: [-0.16, -0.10, 0],
  spineRot: [-0.12, -0.02, 0.0],
  chestRot: [-0.06, 0.0, 0.0],
  rShoulderRot: [1.62, -0.22, 0.42],
  rElbowFlex: 0.20,
  rForearmTwist: 0.58,
  rWristRot: [0.06, 0, 0.04],
  fingerSqueeze: 0.98,
});

const fhLiftFollow = makePose({
  ...lungeBase,
  hipOffsetY: -0.18,
  hipsRot: [-0.12, 0.16, 0],
  spineRot: [-0.10, 0.08, 0.0],
  chestRot: [-0.05, 0.06, 0.0],
  rShoulderRot: [2.05, 0.18, 0.08],
  rElbowFlex: 0.52,
  rForearmTwist: 0.92,
  rWristRot: [0.18, 0, -0.04],
  fingerSqueeze: 0.24,
});

const bhLiftPrep = makePose({
  ...lungeBase,
  hipsRot: [-0.16, 0.44, 0],
  spineRot: [-0.12, 0.24, 0.04],
  rShoulderRot: [0.9, 0.72, -0.18],
  rElbowFlex: 0.88,
  rForearmTwist: 0.58,
  rWristRot: [-0.2, 0, 0.05],
  fingerSqueeze: 0.0,
});

const bhLiftImpact = makePose({
  ...lungeBase,
  hipOffsetY: -0.26,
  hipsRot: [-0.16, 0.24, 0],
  spineRot: [-0.12, 0.1, 0.03],
  chestRot: [-0.06, 0.06, 0.02],
  rShoulderRot: [1.86, 0.12, -0.26],
  rElbowFlex: 0.2,
  rForearmTwist: -0.95, // explosive thumb-grip supination lift!
  rWristRot: [0.06, 0, -0.16],
  fingerSqueeze: 0.98,
});

const bhLiftFollow = makePose({
  ...lungeBase,
  hipOffsetY: -0.18,
  hipsRot: [-0.12, 0.08, 0],
  spineRot: [-0.10, 0.04, 0.02],
  chestRot: [-0.05, 0.02, 0.01],
  rShoulderRot: [2.14, -0.06, -0.34],
  rElbowFlex: 0.48,
  rForearmTwist: -1.16,
  rWristRot: [0.14, 0, -0.22],
  fingerSqueeze: 0.24,
});

// ============================================================================
// 7. FULL-STRETCH DIVING SAVES (正手/反手魚躍撲球 — Launch -> Airborne Save -> Brace Slide -> Scramble)
// ============================================================================
const fhDiveLaunch = makePose({
  hipOffsetY: -0.36,
  hipOffsetX: 0.20,
  hipOffsetZ: -0.06,
  hipsRot: [-0.52, -0.36, -0.82],
  spineRot: [-0.12, -0.12, -0.10],
  chestRot: [-0.06, -0.08, -0.06],
  headRot: [0.50, 0.30, 0.44],
  rShoulderRot: [1.82, -0.14, 0.72],
  rElbowFlex: 0.28,
  rForearmTwist: 0.28,
  rWristRot: [-0.18, 0, 0.06],
  lShoulderRot: [0.76, 0.20, -0.50],
  lElbowFlex: 0.64,
  rHipRot: [0.10, -0.08, 0.10],
  rKneeFlex: 0.42,
  rAnkleRot: -0.26,
  lHipRot: [-0.30, 0.06, -0.10],
  lKneeFlex: 0.28,
  lAnkleRot: -0.38,
  fingerSqueeze: 0.2,
});

const fhDiveImpact = makePose({
  hipOffsetY: -0.66,
  hipOffsetX: 0.38,
  hipOffsetZ: -0.22,
  hipsRot: [-0.82, -0.26, -1.28],
  spineRot: [-0.06, -0.08, -0.06],
  chestRot: [-0.04, -0.06, -0.04],
  headRot: [0.64, 0.28, 0.68],
  rShoulderRot: [2.34, -0.12, 0.44],
  rElbowFlex: 0.14,
  rForearmTwist: 0.78,
  rWristRot: [0.36, 0, 0.12],
  lShoulderRot: [0.92, 0.18, -0.38],
  lElbowFlex: 0.38,
  lWristRot: [-0.45, 0, 0],
  rHipRot: [-0.44, 0, 0.06],
  rKneeFlex: 0.18,
  rAnkleRot: -0.45,
  lHipRot: [-0.28, 0, -0.08],
  lKneeFlex: 0.24,
  lAnkleRot: -0.45,
  fingerSqueeze: 0.95,
});

const fhDiveSlide = makePose({
  hipOffsetY: -0.78,
  hipOffsetX: 0.42,
  hipOffsetZ: -0.18,
  hipsRot: [-1.42, -0.16, -0.58],
  spineRot: [0.02, 0.04, 0.06],
  chestRot: [0.0, 0.02, 0.04],
  headRot: [0.64, 0.16, 0.28],
  rShoulderRot: [2.08, 0.14, 0.52],
  rElbowFlex: 0.44,
  rForearmTwist: 0.50,
  rWristRot: [0.34, 0, 0.10],
  lShoulderRot: [1.22, 0.20, -0.34],
  lElbowFlex: 0.88,
  lWristRot: [-0.95, 0, 0],
  rHipRot: [-0.08, 0, 0.12],
  rKneeFlex: 0.28,
  rAnkleRot: -0.42,
  lHipRot: [-0.10, 0, -0.12],
  lKneeFlex: 0.26,
  lAnkleRot: -0.44,
  fingerSqueeze: 0.35,
});

const fhDiveScramble = makePose({
  hipOffsetY: -0.38,
  hipOffsetX: 0.18,
  hipOffsetZ: -0.06,
  hipsRot: [-0.52, -0.14, -0.28],
  spineRot: [-0.14, 0, 0.10],
  chestRot: [-0.06, 0, 0.06],
  headRot: [0.46, 0.10, 0.14],
  rShoulderRot: [0.84, -0.12, 0.34],
  rElbowFlex: 0.88,
  rForearmTwist: 0.14,
  rWristRot: [0.14, 0, 0.06],
  lShoulderRot: [1.14, 0.16, -0.26],
  lElbowFlex: 0.52,
  lWristRot: [-0.66, 0, 0],
  rHipRot: [0.96, -0.10, 0.16],
  rKneeFlex: 1.24,
  rAnkleRot: 0.22,
  lHipRot: [0.68, 0.10, -0.14],
  lKneeFlex: 1.02,
  lAnkleRot: 0.18,
  fingerSqueeze: 0.1,
});

const bhDiveLaunch = makePose({
  hipOffsetY: -0.36,
  hipOffsetX: -0.20,
  hipOffsetZ: -0.06,
  hipsRot: [-0.52, 0.38, 0.80],
  spineRot: [-0.12, 0.14, 0.10],
  chestRot: [-0.06, 0.10, 0.06],
  headRot: [0.50, -0.30, -0.44],
  rShoulderRot: [1.78, 0.64, -0.34],
  rElbowFlex: 0.48,
  rForearmTwist: 0.32,
  rWristRot: [-0.18, 0, 0.08],
  lShoulderRot: [0.76, -0.16, -0.50],
  lElbowFlex: 0.64,
  rHipRot: [-0.30, 0.06, 0.10],
  rKneeFlex: 0.28,
  rAnkleRot: -0.38,
  lHipRot: [0.10, -0.08, -0.10],
  lKneeFlex: 0.42,
  lAnkleRot: -0.26,
  fingerSqueeze: 0.2,
});

const bhDiveImpact = makePose({
  hipOffsetY: -0.68,
  hipOffsetX: -0.38,
  hipOffsetZ: -0.22,
  hipsRot: [-0.90, 0.30, 1.32],
  spineRot: [-0.06, 0.10, 0.06],
  chestRot: [-0.04, 0.08, 0.04],
  headRot: [0.64, -0.30, -0.64],
  rShoulderRot: [2.48, 0.46, -0.46],
  rElbowFlex: 0.14,
  rForearmTwist: -0.92,
  rWristRot: [0.36, 0, -0.12],
  lShoulderRot: [1.28, -0.18, -0.48],
  lElbowFlex: 0.56,
  lWristRot: [-0.45, 0, 0],
  rHipRot: [-0.30, 0, 0.08],
  rKneeFlex: 0.24,
  rAnkleRot: -0.45,
  lHipRot: [-0.46, 0, -0.06],
  lKneeFlex: 0.18,
  lAnkleRot: -0.45,
  fingerSqueeze: 0.95,
});

const bhDiveSlide = makePose({
  hipOffsetY: -0.78,
  hipOffsetX: -0.40,
  hipOffsetZ: -0.18,
  hipsRot: [-1.42, 0.20, 0.58],
  spineRot: [0.02, 0.06, -0.06],
  chestRot: [0.0, 0.04, -0.04],
  headRot: [0.64, -0.18, -0.28],
  rShoulderRot: [2.10, 0.44, -0.32],
  rElbowFlex: 0.44,
  rForearmTwist: -0.50,
  rWristRot: [0.36, 0, -0.08],
  lShoulderRot: [1.22, -0.16, -0.22],
  lElbowFlex: 0.88,
  lWristRot: [-0.95, 0, 0],
  rHipRot: [-0.10, 0, 0.12],
  rKneeFlex: 0.26,
  rAnkleRot: -0.44,
  lHipRot: [-0.08, 0, -0.12],
  lKneeFlex: 0.28,
  lAnkleRot: -0.42,
  fingerSqueeze: 0.35,
});

const bhDiveScramble = makePose({
  hipOffsetY: -0.38,
  hipOffsetX: -0.18,
  hipOffsetZ: -0.06,
  hipsRot: [-0.52, 0.16, 0.28],
  spineRot: [-0.14, 0.06, -0.10],
  chestRot: [-0.06, 0.04, -0.06],
  headRot: [0.46, -0.10, -0.14],
  rShoulderRot: [0.82, 0.16, -0.18],
  rElbowFlex: 0.90,
  rForearmTwist: -0.14,
  rWristRot: [0.14, 0, -0.06],
  lShoulderRot: [1.14, -0.14, -0.26],
  lElbowFlex: 0.52,
  lWristRot: [-0.66, 0, 0],
  rHipRot: [0.68, -0.10, 0.14],
  rKneeFlex: 1.02,
  rAnkleRot: 0.18,
  lHipRot: [0.96, 0.10, -0.16],
  lKneeFlex: 1.24,
  lAnkleRot: 0.22,
  fingerSqueeze: 0.1,
});

export const STROKE_LIBRARY: Record<StrokeId, StrokeSpec> = {
  fh_clear: {
    id: 'fh_clear',
    label: '正手高遠球',
    grip: 'forehand_v',
    duration: 0.64,
    impactU: 0.58,
    prepU: 0.24,
    keyframes: [
      { u: 0.0, pose: READY_POSE },
      { u: 0.26, pose: fhOverheadPrep, ease: 'smooth' },
      { u: 0.45, pose: fhClearDrop, ease: 'smooth' },
      { u: 0.58, pose: fhClearImpact, ease: 'whipIn' },
      { u: 0.80, pose: fhClearFollow, ease: 'smooth' },
      { u: 1.0, pose: READY_POSE, ease: 'smooth' },
    ],
  },
  fh_smash: {
    id: 'fh_smash',
    label: '正手重殺',
    grip: 'forehand_v',
    duration: 0.60,
    impactU: 0.56,
    prepU: 0.24,
    keyframes: [
      { u: 0.0, pose: READY_POSE },
      { u: 0.24, pose: fhOverheadPrep, ease: 'smooth' },
      { u: 0.43, pose: fhSmashArch, ease: 'smooth' },
      { u: 0.56, pose: fhSmashImpact, ease: 'whipIn' },
      { u: 0.78, pose: fhSmashFollow, ease: 'smooth' },
      { u: 1.0, pose: READY_POSE, ease: 'smooth' },
    ],
  },
  fh_jump_smash: {
    id: 'fh_jump_smash',
    label: '正手跳殺',
    grip: 'forehand_v',
    duration: 0.84,
    impactU: 0.56,
    prepU: 0.14,
    keyframes: [
      { u: 0.0, pose: READY_POSE },
      { u: 0.18, pose: fhJumpLaunch, ease: 'smooth' },
      { u: 0.36, pose: fhJumpArchEntry, ease: 'smooth' },
      { u: 0.44, pose: fhJumpArch, ease: 'smooth' },
      { u: 0.56, pose: fhJumpImpact, ease: 'whipIn' },
      { u: 0.68, pose: fhJumpScissorFollow, ease: 'smooth' },
      { u: 0.83, pose: fhSmashFollow, ease: 'smooth' },
      { u: 1.0, pose: READY_POSE, ease: 'smooth' },
    ],
  },
  fh_drop: {
    id: 'fh_drop',
    label: '正手切球',
    grip: 'forehand_v',
    duration: 0.62,
    impactU: 0.56,
    prepU: 0.24,
    keyframes: [
      { u: 0.0, pose: READY_POSE },
      { u: 0.26, pose: fhOverheadPrep, ease: 'smooth' }, // identical deceptive prep!
      { u: 0.44, pose: fhClearDrop, ease: 'smooth' },
      { u: 0.56, pose: fhDropImpact, ease: 'smooth' }, // controlled deceleration
      { u: 0.76, pose: fhDropCheckFollow, ease: 'snapOut' }, // short checked stop!
      { u: 1.0, pose: READY_POSE, ease: 'smooth' },
    ],
  },
  bh_clear: {
    id: 'bh_clear',
    label: '反手高遠球',
    grip: 'backhand_thumb',
    duration: 0.64,
    impactU: 0.56,
    prepU: 0.24,
    keyframes: [
      { u: 0.0, pose: READY_POSE },
      { u: 0.24, pose: bhOverheadPrep, ease: 'smooth' },
      { u: 0.42, pose: bhOverheadElbowLead, ease: 'smooth' },
      { u: 0.56, pose: bhOverheadImpact, ease: 'whipIn' },
      { u: 0.76, pose: bhOverheadRecoilCheck, ease: 'snapOut' },
      { u: 1.0, pose: READY_POSE, ease: 'smooth' },
    ],
  },
  bh_drop: {
    id: 'bh_drop',
    label: '反手過渡/切球',
    grip: 'backhand_thumb',
    duration: 0.60,
    impactU: 0.56,
    prepU: 0.24,
    keyframes: [
      { u: 0.0, pose: READY_POSE },
      { u: 0.24, pose: bhOverheadPrep, ease: 'smooth' },
      { u: 0.42, pose: bhOverheadElbowLead, ease: 'smooth' },
      { u: 0.56, pose: bhDropImpact, ease: 'smooth' },
      { u: 0.76, pose: bhOverheadRecoilCheck, ease: 'snapOut' },
      { u: 1.0, pose: READY_POSE, ease: 'smooth' },
    ],
  },
  fh_drive: {
    id: 'fh_drive',
    label: '正手平抽',
    grip: 'forehand_v',
    duration: 0.38,
    impactU: 0.50,
    prepU: 0.22,
    keyframes: [
      { u: 0.0, pose: READY_POSE },
      { u: 0.24, pose: fhDrivePrep, ease: 'smooth' },
      { u: 0.50, pose: fhDriveImpact, ease: 'whipIn' },
      { u: 0.76, pose: fhDriveFollow, ease: 'snapOut' },
      { u: 1.0, pose: READY_POSE, ease: 'smooth' },
    ],
  },
  bh_drive: {
    id: 'bh_drive',
    label: '反手平抽',
    grip: 'backhand_thumb',
    duration: 0.38,
    impactU: 0.50,
    prepU: 0.22,
    keyframes: [
      { u: 0.0, pose: READY_POSE },
      { u: 0.24, pose: bhDrivePrep, ease: 'smooth' },
      { u: 0.50, pose: bhDriveImpact, ease: 'whipIn' },
      { u: 0.76, pose: bhDriveFollow, ease: 'snapOut' },
      { u: 1.0, pose: READY_POSE, ease: 'smooth' },
    ],
  },
  fh_net: {
    id: 'fh_net',
    label: '正手網前搓球',
    grip: 'forehand_v',
    duration: 0.56,
    impactU: 0.52,
    prepU: 0.24,
    keyframes: [
      { u: 0.0, pose: READY_POSE },
      { u: 0.26, pose: fhNetPrep, ease: 'smooth' },
      { u: 0.52, pose: fhNetImpact, ease: 'smooth' },
      { u: 0.74, pose: fhNetFollow, ease: 'snapOut' },
      { u: 1.0, pose: READY_POSE, ease: 'smooth' },
    ],
  },
  bh_net: {
    id: 'bh_net',
    label: '反手網前搓球',
    grip: 'backhand_thumb',
    duration: 0.56,
    impactU: 0.52,
    prepU: 0.24,
    keyframes: [
      { u: 0.0, pose: READY_POSE },
      { u: 0.26, pose: bhNetPrep, ease: 'smooth' },
      { u: 0.52, pose: bhNetImpact, ease: 'smooth' },
      { u: 0.74, pose: bhNetFollow, ease: 'snapOut' },
      { u: 1.0, pose: READY_POSE, ease: 'smooth' },
    ],
  },
  fh_lift: {
    id: 'fh_lift',
    label: '正手挑球',
    grip: 'forehand_v',
    duration: 0.58,
    impactU: 0.52,
    prepU: 0.24,
    keyframes: [
      { u: 0.0, pose: READY_POSE },
      { u: 0.26, pose: fhLiftPrep, ease: 'smooth' },
      { u: 0.52, pose: fhLiftImpact, ease: 'whipIn' },
      { u: 0.76, pose: fhLiftFollow, ease: 'snapOut' },
      { u: 1.0, pose: READY_POSE, ease: 'smooth' },
    ],
  },
  bh_lift: {
    id: 'bh_lift',
    label: '反手挑球',
    grip: 'backhand_thumb',
    duration: 0.58,
    impactU: 0.52,
    prepU: 0.24,
    keyframes: [
      { u: 0.0, pose: READY_POSE },
      { u: 0.26, pose: bhLiftPrep, ease: 'smooth' },
      { u: 0.52, pose: bhLiftImpact, ease: 'whipIn' },
      { u: 0.76, pose: bhLiftFollow, ease: 'snapOut' },
      { u: 1.0, pose: READY_POSE, ease: 'smooth' },
    ],
  },
  fh_dive_save: {
    id: 'fh_dive_save',
    label: '正手魚躍撲球',
    grip: 'forehand_v',
    duration: 0.96,
    impactU: 0.38,
    prepU: 0.08,
    keyframes: [
      { u: 0.0, pose: READY_POSE },
      { u: 0.14, pose: fhDiveLaunch, ease: 'smooth' },
      { u: 0.38, pose: fhDiveImpact, ease: 'whipIn' },
      { u: 0.56, pose: fhDiveSlide, ease: 'smooth' },
      { u: 0.78, pose: fhDiveScramble, ease: 'smooth' },
      { u: 1.0, pose: READY_POSE, ease: 'smooth' },
    ],
  },
  bh_dive_save: {
    id: 'bh_dive_save',
    label: '反手魚躍撲球',
    grip: 'backhand_thumb',
    duration: 0.96,
    impactU: 0.38,
    prepU: 0.08,
    keyframes: [
      { u: 0.0, pose: READY_POSE },
      { u: 0.14, pose: bhDiveLaunch, ease: 'smooth' },
      { u: 0.38, pose: bhDiveImpact, ease: 'whipIn' },
      { u: 0.56, pose: bhDiveSlide, ease: 'smooth' },
      { u: 0.78, pose: bhDiveScramble, ease: 'smooth' },
      { u: 1.0, pose: READY_POSE, ease: 'smooth' },
    ],
  },
};

export const PREP_POSES = {
  fh_overhead: fhOverheadPrep,
  bh_overhead: bhOverheadPrep,
  fh_drive: fhDrivePrep,
  bh_drive: bhDrivePrep,
  fh_net: fhNetPrep,
  bh_net: bhNetPrep,
};

/** Exact character-local sweet-spot offset (m) measured at each stroke's impactU on athlete_male.glb */
export const STROKE_IMPACT_OFFSETS: Record<StrokeId, { x: number; y: number; z: number }> = {
  fh_clear: { x: 0.37, y: 2.68, z: -0.24 },
  fh_smash: { x: 0.20, y: 2.52, z: -0.84 },
  fh_jump_smash: { x: 0.18, y: 2.81, z: -0.87 },
  fh_drop: { x: 0.31, y: 2.48, z: -0.49 },
  bh_clear: { x: -0.28, y: 2.58, z: -0.06 },
  bh_drop: { x: -0.34, y: 2.53, z: 0.00 },
  fh_drive: { x: 0.70, y: 1.12, z: -1.02 },
  bh_drive: { x: -0.67, y: 1.15, z: -0.90 },
  fh_net: { x: 0.58, y: 0.98, z: -1.32 },
  bh_net: { x: -0.83, y: 0.93, z: -0.96 },
  fh_lift: { x: 0.49, y: 1.28, z: -1.37 },
  bh_lift: { x: -0.70, y: 1.55, z: -1.07 },
  fh_dive_save: { x: 1.90, y: 0.37, z: -0.45 },
  bh_dive_save: { x: -1.70, y: 0.20, z: 0.17 },
};
