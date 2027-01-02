import {
  AnimationAction,
  AnimationClip,
  AnimationMixer,
  Bone,
  Box3,
  CylinderGeometry,
  Euler,
  Group,
  LoopOnce,
  LoopRepeat,
  MathUtils,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  Scene,
  Vector3,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  solveTwoBoneArmIK,
  type ArmIKDimensions,
  type ArmIKTarget,
} from './ArmIKSolver.ts';
import type { GripVisualState } from './GripSystem.ts';
import type { SkeletonPose } from './HumanoidRig.ts';
import {
  computeClampedHipDrop,
  LEG_IK,
  type LegIKDimensions,
  solveTwoBoneLegIK,
} from './LegIKSolver.ts';
import { buildDetailedRacket, type RacketAssembly } from './RacketBuilder.ts';
import type {
  ICharacterRig,
  LegIKFrame,
  LocomotionMocapBinding,
  LocomotionSlot,
  OverlayJointKey,
  RigAppearancePalette,
} from './RigAdapter.ts';

export type HumanoidBoneKey =
  | 'hips'
  | 'spine'
  | 'chest'
  | 'neck'
  | 'head'
  | 'rShoulder'
  | 'rUpperArm'
  | 'rForearm'
  | 'rHand'
  | 'rThumb1'
  | 'rThumb2'
  | 'rIndex1'
  | 'rIndex2'
  | 'rMiddle1'
  | 'rMiddle2'
  | 'rRing1'
  | 'rRing2'
  | 'rPinky1'
  | 'rPinky2'
  | 'lShoulder'
  | 'lUpperArm'
  | 'lForearm'
  | 'lHand'
  | 'lThumb1'
  | 'lThumb2'
  | 'lIndex1'
  | 'lIndex2'
  | 'lMiddle1'
  | 'lMiddle2'
  | 'lRing1'
  | 'lRing2'
  | 'lPinky1'
  | 'lPinky2'
  | 'rThigh'
  | 'rShin'
  | 'rFoot'
  | 'rToe'
  | 'lThigh'
  | 'lShin'
  | 'lFoot'
  | 'lToe';

export interface GlbLoadReport {
  fileName: string;
  mappedCount: number;
  totalCore: number;
  mappedKeys: HumanoidBoneKey[];
  clipNames: string[];
  hasRacketHand: boolean;
}

const CORE_KEYS: HumanoidBoneKey[] = [
  'hips',
  'spine',
  'chest',
  'head',
  'rUpperArm',
  'rForearm',
  'rHand',
  'lUpperArm',
  'lForearm',
  'lHand',
  'rThigh',
  'rShin',
  'rFoot',
  'lThigh',
  'lShin',
  'lFoot',
];

const LOWER_BODY_KEYS: HumanoidBoneKey[] = [
  'hips',
  'rThigh',
  'rShin',
  'rFoot',
  'rToe',
  'lThigh',
  'lShin',
  'lFoot',
  'lToe',
];

function normalizeBoneName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^mixamorig\d*:?/i, '')
    .replace(/^cc_base_/i, '')
    .replace(/^armature[|_:/.-]/i, '')
    .replace(/^def[|_:/.-]/i, '')
    .replace(/^j_bip_[clr]_/i, (m) => m.replace('j_bip_', '').replace('_', ''))
    .replace(/[^a-z0-9]/g, '');
}

const BONE_PATTERNS: Record<HumanoidBoneKey, string[]> = {
  hips: ['hips', 'pelvis', 'roothips', 'hip', 'centerhips'],
  spine: ['spine', 'spine1', 'lowerback', 'abdomen'],
  chest: ['spine2', 'chest', 'upperchest', 'torso', 'upperback'],
  neck: ['neck', 'neck1'],
  head: ['head', 'headtop'],
  rShoulder: ['rightshoulder', 'rshoulder', 'rightclavicle', 'rclavicle', 'shoulderr'],
  rUpperArm: ['rightarm', 'rightupperarm', 'rupperarm', 'rarm', 'upperarmr', 'rightshoulderarm'],
  rForearm: ['rightforearm', 'rightlowerarm', 'rforearm', 'rlowerarm', 'forearmr', 'lowerarmr'],
  rHand: ['righthand', 'rhand', 'handr', 'rightwrist'],
  rThumb1: ['righthandthumb1', 'rightthumb1', 'rthumb1', 'thumb1r', 'righthandthumbmetacarpal'],
  rThumb2: ['righthandthumb2', 'rightthumb2', 'rthumb2', 'thumb2r', 'righthandthumbproximal'],
  rIndex1: ['righthandindex1', 'rightindex1', 'rindex1', 'index1r'],
  rIndex2: ['righthandindex2', 'rightindex2', 'rindex2', 'index2r'],
  rMiddle1: ['righthandmiddle1', 'rightmiddle1', 'rmiddle1', 'middle1r'],
  rMiddle2: ['righthandmiddle2', 'rightmiddle2', 'rmiddle2', 'middle2r'],
  rRing1: ['righthandring1', 'rightring1', 'rring1', 'ring1r'],
  rRing2: ['righthandring2', 'rightring2', 'rring2', 'ring2r'],
  rPinky1: ['righthandpinky1', 'rightpinky1', 'rpinky1', 'pinky1r'],
  rPinky2: ['righthandpinky2', 'rightpinky2', 'rpinky2', 'pinky2r'],
  lShoulder: ['leftshoulder', 'lshoulder', 'leftclavicle', 'lclavicle', 'shoulderl'],
  lUpperArm: ['leftarm', 'leftupperarm', 'lupperarm', 'larm', 'upperarml', 'leftshoulderarm'],
  lForearm: ['leftforearm', 'leftlowerarm', 'lforearm', 'llowerarm', 'forearml', 'lowerarml'],
  lHand: ['lefthand', 'lhand', 'handl', 'leftwrist'],
  lThumb1: ['lefthandthumb1', 'leftthumb1', 'lthumb1', 'thumb1l', 'lefthandthumbmetacarpal'],
  lThumb2: ['lefthandthumb2', 'leftthumb2', 'lthumb2', 'thumb2l', 'lefthandthumbproximal'],
  lIndex1: ['lefthandindex1', 'leftindex1', 'lindex1', 'index1l'],
  lIndex2: ['lefthandindex2', 'leftindex2', 'lindex2', 'index2l'],
  lMiddle1: ['lefthandmiddle1', 'leftmiddle1', 'lmiddle1', 'middle1l'],
  lMiddle2: ['lefthandmiddle2', 'leftmiddle2', 'lmiddle2', 'middle2l'],
  lRing1: ['lefthandring1', 'leftring1', 'lring1', 'ring1l'],
  lRing2: ['lefthandring2', 'leftring2', 'lring2', 'ring2l'],
  lPinky1: ['lefthandpinky1', 'leftpinky1', 'lpinky1', 'pinky1l'],
  lPinky2: ['lefthandpinky2', 'leftpinky2', 'lpinky2', 'pinky2l'],
  rThigh: ['rightupleg', 'rightthigh', 'rightupperleg', 'rthigh', 'rupleg', 'thighr', 'upperlegr'],
  rShin: ['rightleg', 'rightshin', 'rightcalf', 'rightlowerleg', 'rshin', 'rcalf', 'rleg', 'shinr', 'lowerlegr'],
  rFoot: ['rightfoot', 'rfoot', 'footr', 'rightankle'],
  rToe: ['righttoebase', 'righttoe', 'rtoe', 'toer'],
  lThigh: ['leftupleg', 'leftthigh', 'leftupperleg', 'lthigh', 'lupleg', 'thighl', 'upperlegl'],
  lShin: ['leftleg', 'leftshin', 'leftcalf', 'leftlowerleg', 'lshin', 'lcalf', 'lleg', 'shinl', 'lowerlegl'],
  lFoot: ['leftfoot', 'lfoot', 'footl', 'leftankle'],
  lToe: ['lefttoebase', 'lefttoe', 'ltoe', 'toel'],
};

/**
 * Pure bone mapper supporting Mixamo, Ready Player Me, DeepMotion, Plask, Rokoko Video,
 * VRM, and Blender Rigify/Humanoid skeletons.
 */
export function mapHumanoidBones(root: Object3D): Partial<Record<HumanoidBoneKey, Bone>> {
  const allBones: Bone[] = [];
  root.traverse((obj) => {
    if ((obj as Bone).isBone || obj.type === 'Bone') {
      allBones.push(obj as Bone);
    }
  });
  // Animation-only GLBs (skins: 0) export joint hierarchies as Object3D nodes
  if (allBones.length === 0) {
    root.traverse((obj) => {
      if (obj.name) {
        allBones.push(obj as Bone);
      }
    });
  }

  const mapped: Partial<Record<HumanoidBoneKey, Bone>> = {};
  const used = new Set<Bone>();

  const keys = Object.keys(BONE_PATTERNS) as HumanoidBoneKey[];
  for (const key of keys) {
    const patterns = BONE_PATTERNS[key];
    // Pass 1: exact normalized match
    let found = allBones.find((b) => !used.has(b) && patterns.includes(normalizeBoneName(b.name)));
    // Pass 2: fuzzy suffix match for vendor prefixes
    if (!found) {
      found = allBones.find((b) => {
        if (used.has(b)) return false;
        const n = normalizeBoneName(b.name);
        return patterns.some((p) => n.endsWith(p));
      });
    }
    if (found) {
      mapped[key] = found;
      used.add(found);
    }
  }

  return mapped;
}

/**
 * Strips linear XZ root-motion drift from an AnimationClip's hips position track
 * while preserving natural vertical bounce and returning the clip's native travel speed (m/s).
 */
export function convertClipToInPlace(
  clip: AnimationClip,
  hipsBoneName: string | undefined,
  restHipsPos: Vector3
): number {
  if (!hipsBoneName) return 3.8;
  const posTrackName = `${hipsBoneName}.position`;
  let nativeSpeed = 3.8;

  for (const track of clip.tracks) {
    if (track.name !== posTrackName) continue;
    const times = track.times;
    const values = track.values;
    const count = times.length;
    if (count < 2 || values.length < count * 3) continue;

    const t0 = times[0];
    const tEnd = times[count - 1];
    const duration = tEnd - t0;
    const x0 = values[0];
    const z0 = values[2];
    const x1 = values[(count - 1) * 3];
    const z1 = values[(count - 1) * 3 + 2];
    const dx = x1 - x0;
    const dz = z1 - z0;
    const travel = Math.hypot(dx, dz);

    if (duration > 0.05 && travel > 0.15) {
      nativeSpeed = travel / duration;
    }

    if (travel > 0.08) {
      for (let i = 0; i < count; i++) {
        const frac = duration > 1e-4 ? (times[i] - t0) / duration : 0;
        const idx = i * 3;
        values[idx] = restHipsPos.x + (values[idx] - x0) - dx * frac;
        values[idx + 2] = restHipsPos.z + (values[idx + 2] - z0) - dz * frac;
      }
    }
  }
  return nativeSpeed;
}

const _normYAxis = new Vector3(0, 1, 0);
const _normQ = new Quaternion();
const _normQPrev = new Quaternion();
const _normQCorr = new Quaternion();
const _normEuler = new Euler();

/**
 * Normalizes locomotion clip quaternion tracks:
 * - Enforces consecutive hemisphere continuity (dot >= 0) across all quaternion tracks.
 * - Limits extreme pelvis Y-yaw (e.g. ±90° strafe clips) to ±35.5° (±0.62 rad) so blending
 *   between opposite strafes never crosses 180° and flips hips/thighs in a single frame.
 * - Aligns hips q[0] into the +w hemisphere so cross-clip AnimationMixer blends stay shortest-arc.
 */
function normalizeLocomotionClipQuaternions(
  clip: AnimationClip,
  hipsBoneName: string | undefined
): void {
  const hipsQuatName = hipsBoneName ? `${hipsBoneName}.quaternion` : null;

  for (const track of clip.tracks) {
    if (!track.name.endsWith('.quaternion')) continue;
    const values = track.values;
    const count = Math.floor(values.length / 4);
    if (count < 1) continue;

    if (hipsQuatName && track.name === hipsQuatName) {
      let sumSin = 0;
      let sumCos = 0;
      for (let i = 0; i < count; i++) {
        const o = i * 4;
        _normQ.set(values[o], values[o + 1], values[o + 2], values[o + 3]).normalize();
        _normEuler.setFromQuaternion(_normQ, 'YXZ');
        sumSin += Math.sin(_normEuler.y);
        sumCos += Math.cos(_normEuler.y);
      }
      const meanYaw = Math.atan2(sumSin, sumCos);
      if (Math.abs(meanYaw) > 0.72) {
        const corrYaw = Math.sign(meanYaw) * 0.62 - meanYaw;
        _normQCorr.setFromAxisAngle(_normYAxis, corrYaw);
        for (let i = 0; i < count; i++) {
          const o = i * 4;
          _normQ.set(values[o], values[o + 1], values[o + 2], values[o + 3]).normalize();
          _normQ.premultiply(_normQCorr).normalize();
          values[o] = _normQ.x;
          values[o + 1] = _normQ.y;
          values[o + 2] = _normQ.z;
          values[o + 3] = _normQ.w;
        }
      }
      // Ensure q[0] is in the +w hemisphere
      if (values[3] < 0) {
        values[0] = -values[0];
        values[1] = -values[1];
        values[2] = -values[2];
        values[3] = -values[3];
      }
    }

    // Enforce consecutive hemisphere continuity
    _normQPrev.set(values[0], values[1], values[2], values[3]);
    for (let i = 1; i < count; i++) {
      const o = i * 4;
      _normQ.set(values[o], values[o + 1], values[o + 2], values[o + 3]);
      if (_normQPrev.dot(_normQ) < 0) {
        values[o] = -_normQ.x;
        values[o + 1] = -_normQ.y;
        values[o + 2] = -_normQ.z;
        values[o + 3] = -_normQ.w;
        _normQPrev.set(values[o], values[o + 1], values[o + 2], values[o + 3]);
      } else {
        _normQPrev.copy(_normQ);
      }
    }
  }
}

interface CalibratedLegDims extends LegIKDimensions {
  hipSocketX: number;
  hipSocketY: number;
  standingHipY: number;
}

const DIRECTIONAL_SLOTS: LocomotionSlot[] = [
  'approach_forward',
  'rear_fh',
  'rear_bh',
  'chasse_left',
  'chasse_right',
];

export class GlbHumanoidRig implements ICharacterRig {
  public readonly root = new Group();
  public readonly facingPivot = new Group();
  public readonly modelRoot: Object3D;
  public readonly bones: Partial<Record<HumanoidBoneKey, Bone>>;
  public readonly report: GlbLoadReport;

  private readonly scene: Scene;
  private readonly mixer: AnimationMixer;
  private readonly clips = new Map<string, AnimationClip>();
  private readonly actions = new Map<string, AnimationAction>();
  private readonly locoActions = new Map<string, AnimationAction>();
  private readonly locoBindings = new Map<LocomotionSlot, LocomotionMocapBinding>();
  private readonly clipNativeSpeeds = new Map<string, number>();

  private readonly restQuats = new Map<Bone, Quaternion>();
  private readonly canonicalCharQuat = new Map<HumanoidBoneKey, Quaternion>();
  private readonly restHipsPos = new Vector3();
  private readonly hipsParentInvMat = new Matrix4();
  private legDims: CalibratedLegDims = {
    thighLen: LEG_IK.THIGH_LEN,
    shinLen: LEG_IK.SHIN_LEN,
    ankleSoleY: LEG_IK.ANKLE_SOLE_Y,
    minReach: LEG_IK.MIN_REACH,
    maxReach: LEG_IK.MAX_REACH,
    hipSocketX: LEG_IK.HIP_SOCKET_X,
    hipSocketY: LEG_IK.HIP_SOCKET_Y,
    standingHipY: 0.94,
  };
  private armDims: ArmIKDimensions = {
    upperArmLen: 0.30,
    forearmLen: 0.265,
  };

  private readonly racket: RacketAssembly;
  private readonly racketMount = new Group();
  private readonly bandMat: MeshStandardMaterial;
  private readonly kitUniforms: {
    uKitBase: { value: Vector3 };
    uKitTop: { value: Vector3 };
    uKitAccent: { value: Vector3 };
    uKitEnabled: { value: number };
  } = {
    uKitBase: { value: new Vector3(0.145, 0.388, 0.922) },
    uKitTop: { value: new Vector3(0.118, 0.227, 0.541) },
    uKitAccent: { value: new Vector3(0.220, 0.741, 0.973) },
    uKitEnabled: { value: 0.0 },
  };

  private activeAction: AnimationAction | null = null;
  private activeClipTimer = 0;
  private activeLocoAction: AnimationAction | null = null;
  private activeLocoSlot: LocomotionSlot | null = null;
  private locoBlendWeight = 0;
  private readonly slotCurrentWeights = new Map<LocomotionSlot, number>();
  private readonly clipCurrentWeights = new Map<string, number>();
  private readonly mocapLowerSnapshot = new Map<HumanoidBoneKey, Quaternion>();
  private readonly prevLowerLocalQuat = new Map<HumanoidBoneKey, Quaternion>();
  private mocapHipsY = 0;
  private hasMocapSnapshot = false;
  private locomotionUpdatedThisFrame = false;
  private currentBodyYawOffset = 0;
  private facingFlipped = true; // Mixamo/RPM/DeepMotion export facing +Z => rotate PI to face -Z

  // Pre-allocated scratch math objects (zero GC per frame)
  private readonly _euler = new Euler();
  private readonly _qTmp = new Quaternion();
  private readonly _qRootInv = new Quaternion();
  private readonly _qParentWorld = new Quaternion();
  private readonly _qParentChar = new Quaternion();
  private readonly _qTargetLocal = new Quaternion();
  private readonly _qHips = new Quaternion();
  private readonly _qSpine = new Quaternion();
  private readonly _qChest = new Quaternion();
  private readonly _qHead = new Quaternion();
  private readonly _qRClav = new Quaternion();
  private readonly _qLClav = new Quaternion();
  private readonly _qRUpper = new Quaternion();
  private readonly _qRFore = new Quaternion();
  private readonly _qRHand = new Quaternion();
  private readonly _qLUpper = new Quaternion();
  private readonly _qLFore = new Quaternion();
  private readonly _qLHand = new Quaternion();
  private readonly _qRThigh = new Quaternion();
  private readonly _qRShin = new Quaternion();
  private readonly _qRFoot = new Quaternion();
  private readonly _qLThigh = new Quaternion();
  private readonly _qLShin = new Quaternion();
  private readonly _qLFoot = new Quaternion();
  private readonly _qHipsWorld = new Quaternion();
  private readonly _rHipSocketWorld = new Vector3();
  private readonly _lHipSocketWorld = new Vector3();
  private readonly _vTmp = new Vector3();
  private readonly _worldPos = new Vector3();

  private constructor(
    scene: Scene,
    modelRoot: Object3D,
    fileName: string,
    initialClips: AnimationClip[],
    isOpponent: boolean
  ) {
    this.scene = scene;
    this.modelRoot = modelRoot;
    this.facingPivot.rotation.y = Math.PI;
    this.facingPivot.add(modelRoot);
    this.root.add(this.facingPivot);

    // Normalize character height to 1.78m & ground feet at y = 0
    modelRoot.updateMatrixWorld(true);
    const bbox = new Box3().setFromObject(modelRoot);
    const size = new Vector3();
    const center = new Vector3();
    bbox.getSize(size);
    bbox.getCenter(center);

    const scale = size.y > 0.05 ? 1.78 / size.y : 1;
    modelRoot.scale.multiplyScalar(scale);
    modelRoot.position.set(-center.x * scale, -bbox.min.y * scale, -center.z * scale);
    modelRoot.traverse((obj) => {
      if ((obj as { isMesh?: boolean }).isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        obj.frustumCulled = false; // prevent SkinnedMesh popping during dives & jump smashes
        const meshMat = (obj as unknown as { material?: unknown }).material;
        const mats = Array.isArray(meshMat) ? meshMat : [meshMat];
        for (const m of mats) {
          if (m && typeof m === 'object' && 'envMapIntensity' in m) {
            (m as { envMapIntensity: number }).envMapIntensity = 0.95;
          }
        }
      }
    });

    this.bones = mapHumanoidBones(modelRoot);
    for (const bone of Object.values(this.bones)) {
      if (bone) {
        this.restQuats.set(bone, bone.quaternion.clone());
      }
    }
    if (this.bones.hips) {
      this.restHipsPos.copy(this.bones.hips.position);
    }

    // Build shared detailed badminton racket & calibrate canonical T/A-pose rest orientation
    this.racket = buildDetailedRacket(isOpponent);
    this.bandMat = new MeshStandardMaterial({
      color: isOpponent ? '#f97316' : '#0ea5e9',
      roughness: 0.72,
      metalness: 0.05,
    });
    this.racketMount.add(this.racket.root);
    const handBone = this.bones.rHand ?? this.bones.rForearm;
    if (handBone) {
      handBone.add(this.racketMount);
    } else {
      this.facingPivot.add(this.racketMount);
    }

    // Subtle athletic wristbands & patellar knee strap on the player avatar for archetype identity
    if (!isOpponent) {
      const upAxis = new Vector3(0, 1, 0);
      const attachBand = (
        parent: Bone | undefined,
        child: Bone | undefined,
        frac: number,
        radiusTop: number,
        radiusBot: number,
        height: number
      ) => {
        if (!parent || !child) return;
        const dir = child.position.clone();
        if (dir.lengthSq() < 1e-5) return;
        const mesh = new Mesh(new CylinderGeometry(radiusTop, radiusBot, height, 14), this.bandMat);
        mesh.position.copy(dir).multiplyScalar(frac);
        mesh.quaternion.setFromUnitVectors(upAxis, dir.normalize());
        mesh.castShadow = true;
        parent.add(mesh);
      };
      attachBand(this.bones.rForearm, this.bones.rHand, 0.78, 0.036, 0.039, 0.056);
      attachBand(this.bones.lForearm, this.bones.lHand, 0.78, 0.036, 0.039, 0.056);
      attachBand(this.bones.rShin, this.bones.rFoot, 0.14, 0.058, 0.055, 0.034);
    }

    this.calibrateCanonicalRestPose();
    this.setupTournamentKitShader(isOpponent);

    const mappedKeys = Object.keys(this.bones) as HumanoidBoneKey[];
    const mappedCoreCount = CORE_KEYS.filter((k) => Boolean(this.bones[k])).length;
    this.report = {
      fileName,
      mappedCount: mappedCoreCount,
      totalCore: CORE_KEYS.length,
      mappedKeys,
      clipNames: [],
      hasRacketHand: Boolean(this.bones.rHand),
    };

    this.mixer = new AnimationMixer(modelRoot);
    this.addExternalClips(initialClips, modelRoot);

    scene.add(this.root);
  }

  /**
   * Calibrates each mapped bone's canonical character-space orientation (arms down -Y,
   * legs down -Y) so SkeletonPose rotations from StrokeKinematics/FootworkSystem
   * retarget accurately across T-pose, A-pose, Mixamo, and Ready Player Me skeletons.
   */
  public calibrateCanonicalRestPose(): void {
    // Temporarily reset to rest pose at identity root transform
    const savedPos = this.root.position.clone();
    const savedQuat = this.root.quaternion.clone();
    this.root.position.set(0, 0, 0);
    this.root.quaternion.identity();

    for (const [bone, q] of this.restQuats) {
      bone.quaternion.copy(q);
    }
    if (this.bones.hips) {
      this.bones.hips.position.copy(this.restHipsPos);
    }
    this.root.updateMatrixWorld(true);

    const bindQuat = new Map<HumanoidBoneKey, Quaternion>();
    const bindPos = new Map<HumanoidBoneKey, Vector3>();
    for (const [k, b] of Object.entries(this.bones) as [HumanoidBoneKey, Bone | undefined][]) {
      if (!b) continue;
      bindQuat.set(k, b.getWorldQuaternion(new Quaternion()));
      bindPos.set(k, b.getWorldPosition(new Vector3()));
    }

    const down = new Vector3(0, -1, 0);
    const alignDown = (key: HumanoidBoneKey, childKey?: HumanoidBoneKey, fallbackAlign?: Quaternion): Quaternion => {
      const bq = bindQuat.get(key);
      if (!bq) return new Quaternion();
      const bp = bindPos.get(key);
      const cp = childKey ? bindPos.get(childKey) : undefined;
      if (bp && cp) {
        const dir = cp.clone().sub(bp);
        if (dir.lengthSq() > 1e-6) {
          dir.normalize();
          const qAlign = new Quaternion().setFromUnitVectors(dir, down);
          this.canonicalCharQuat.set(key, qAlign.clone().multiply(bq));
          return qAlign;
        }
      }
      const qA = fallbackAlign ? fallbackAlign.clone() : new Quaternion();
      this.canonicalCharQuat.set(key, qA.clone().multiply(bq));
      return qA;
    };

    this.canonicalCharQuat.clear();
    // Identity-aligned torso & head & feet
    for (const k of ['hips', 'spine', 'chest', 'neck', 'head', 'rShoulder', 'lShoulder', 'rFoot', 'lFoot'] as HumanoidBoneKey[]) {
      const bq = bindQuat.get(k);
      if (bq) this.canonicalCharQuat.set(k, bq.clone());
    }

    // Arms & legs aligned down (-Y) matching HumanoidRig local frame
    const rForeAlign = alignDown('rForearm', 'rHand');
    alignDown('rUpperArm', 'rForearm', rForeAlign);
    const rHandChild: HumanoidBoneKey | undefined = this.bones.rMiddle1 ? 'rMiddle1' : this.bones.rIndex1 ? 'rIndex1' : undefined;
    alignDown('rHand', rHandChild, rForeAlign);

    const lForeAlign = alignDown('lForearm', 'lHand');
    alignDown('lUpperArm', 'lForearm', lForeAlign);
    alignDown('lHand', undefined, lForeAlign);

    alignDown('rThigh', 'rShin');
    alignDown('rShin', 'rFoot');
    alignDown('lThigh', 'lShin');
    alignDown('lShin', 'lFoot');

    // Measure exact GLB leg geometry for grounded 2-Bone IK
    const pHips = bindPos.get('hips');
    const pRThigh = bindPos.get('rThigh');
    const pRShin = bindPos.get('rShin');
    const pRFoot = bindPos.get('rFoot');
    const thighLen = pRThigh && pRShin ? Math.max(0.25, pRThigh.distanceTo(pRShin)) : LEG_IK.THIGH_LEN;
    const shinLen = pRShin && pRFoot ? Math.max(0.25, pRShin.distanceTo(pRFoot)) : LEG_IK.SHIN_LEN;
    const ankleSoleY = pRFoot ? MathUtils.clamp(pRFoot.y, 0.04, 0.18) : LEG_IK.ANKLE_SOLE_Y;
    this.legDims = {
      thighLen,
      shinLen,
      ankleSoleY,
      minReach: 0.22,
      maxReach: (thighLen + shinLen) * 0.992,
      hipSocketX: pHips && pRThigh ? Math.abs(pRThigh.x - pHips.x) : LEG_IK.HIP_SOCKET_X,
      hipSocketY: pHips && pRThigh ? pRThigh.y - pHips.y : LEG_IK.HIP_SOCKET_Y,
      standingHipY: pHips ? pHips.y : 0.94,
    };

    // Measure exact GLB right-arm geometry for analytical 2-Bone Arm IK
    const pRUpper = bindPos.get('rUpperArm');
    const pRFore = bindPos.get('rForearm');
    const pRHand = bindPos.get('rHand');
    const upperArmLen = pRUpper && pRFore ? MathUtils.clamp(pRUpper.distanceTo(pRFore), 0.22, 0.38) : 0.30;
    const forearmLen = pRFore && pRHand ? MathUtils.clamp(pRFore.distanceTo(pRHand), 0.20, 0.35) : 0.265;
    this.armDims = { upperArmLen, forearmLen };

    // Scale-compensated handshake racket mount in canonical palm space
    const handBone = this.bones.rHand ?? this.bones.rForearm;
    const handKey: HumanoidBoneKey = this.bones.rHand ? 'rHand' : 'rForearm';
    if (handBone) {
      const hs = handBone.getWorldScale(new Vector3());
      const sx = Math.abs(hs.x) > 1e-4 ? hs.x : 1;
      const sy = Math.abs(hs.y) > 1e-4 ? hs.y : 1;
      const sz = Math.abs(hs.z) > 1e-4 ? hs.z : 1;
      const qCanonHandInv = (this.canonicalCharQuat.get(handKey) ?? new Quaternion()).clone().invert();
      const offset = new Vector3(-0.032, -0.088, 0.004).applyQuaternion(qCanonHandInv);
      this.racketMount.position.set(offset.x / sx, offset.y / sy, offset.z / sz);
      this.racketMount.quaternion.copy(qCanonHandInv).multiply(new Quaternion().setFromEuler(new Euler(-2.82, 0, 0)));
      this.racketMount.scale.set(1 / sx, 1 / sy, 1 / sz);
    }

    if (this.bones.hips?.parent) {
      this.hipsParentInvMat.copy(this.bones.hips.parent.matrixWorld).invert();
    }

    // Restore live root transform
    this.root.position.copy(savedPos);
    this.root.quaternion.copy(savedQuat);
    this.root.updateMatrixWorld(true);
  }

  public static async loadFromUrl(
    url: string,
    fileName: string,
    scene: Scene,
    isOpponent = false
  ): Promise<{ rig: GlbHumanoidRig; clips: AnimationClip[]; report: GlbLoadReport }> {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(url);
    const rig = new GlbHumanoidRig(scene, gltf.scene, fileName, gltf.animations ?? [], isOpponent);
    return { rig, clips: gltf.animations ?? [], report: rig.report };
  }

  public static async loadAnimationClipsFromUrl(
    url: string
  ): Promise<{ clips: AnimationClip[]; sourceRoot: Object3D; sourceBones: Partial<Record<HumanoidBoneKey, Bone>> }> {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(url);
    const sourceBones = mapHumanoidBones(gltf.scene);
    return { clips: gltf.animations ?? [], sourceRoot: gltf.scene, sourceBones };
  }

  /** Toggle 180° Y-axis facing for Blender models exported facing -Z */
  public toggleFacingFlip(): boolean {
    this.facingFlipped = !this.facingFlipped;
    this.facingPivot.rotation.y = this.facingFlipped ? Math.PI : 0;
    this.calibrateCanonicalRestPose();
    return this.facingFlipped;
  }

  /**
   * Adds clips from either the character itself or external Video-to-Mocap .glb files,
   * automatically retargeting track node names onto this rig's mapped bones and stripping
   * horizontal XZ root-motion drift for in-place playback.
   */
  public addExternalClips(clips: AnimationClip[], sourceRoot?: Object3D): string[] {
    const srcBones = sourceRoot ? mapHumanoidBones(sourceRoot) : {};
    const srcNameToKey = new Map<string, HumanoidBoneKey>();
    for (const [k, bone] of Object.entries(srcBones) as [HumanoidBoneKey, Bone | undefined][]) {
      if (bone) srcNameToKey.set(bone.name, k);
    }

    const added: string[] = [];
    for (let i = 0; i < clips.length; i++) {
      const orig = clips[i];
      const clip = orig.clone();
      clip.name = clip.name && clip.name.trim() ? clip.name.trim() : `clip_${this.clips.size + 1}`;

      // Retarget tracks if source skeleton bone names differ from active rig bone names
      for (const track of clip.tracks) {
        const dotIdx = track.name.lastIndexOf('.');
        if (dotIdx <= 0) continue;
        const nodeName = track.name.slice(0, dotIdx);
        const prop = track.name.slice(dotIdx);
        const key = srcNameToKey.get(nodeName);
        if (key && this.bones[key]) {
          track.name = `${this.bones[key]!.name}${prop}`;
        }
      }

      // Strip linear XZ root-motion drift so locomotion blends cleanly on top of player velocity
      const nativeSpeed = convertClipToInPlace(clip, this.bones.hips?.name, this.restHipsPos);
      this.clipNativeSpeeds.set(clip.name, nativeSpeed);

      this.clips.set(clip.name, clip);
      const action = this.mixer.clipAction(clip);
      action.setLoop(LoopOnce, 1);
      action.clampWhenFinished = true;
      this.actions.set(clip.name, action);

      // Separate LoopRepeat action for the 2D locomotion blend space
      const locoClip = clip.clone();
      locoClip.name = `${clip.name}__loco`;
      normalizeLocomotionClipQuaternions(locoClip, this.bones.hips?.name);
      // Strip non-lower-body tracks so locomotion blending NEVER drifts Spine1, Neck, or fingers!
      const lowerBoneNames = new Set<string>();
      for (const k of LOWER_BODY_KEYS) {
        const b = this.bones[k];
        if (b?.name) lowerBoneNames.add(b.name);
      }
      if (lowerBoneNames.size > 0) {
        locoClip.tracks = locoClip.tracks.filter((t) => {
          const dotIdx = t.name.lastIndexOf('.');
          return dotIdx > 0 && lowerBoneNames.has(t.name.slice(0, dotIdx));
        });
      }
      const locoAction = this.mixer.clipAction(locoClip);
      locoAction.setLoop(LoopRepeat, Infinity);
      locoAction.clampWhenFinished = false;
      this.locoActions.set(clip.name, locoAction);
      added.push(clip.name);
    }

    this.report.clipNames = Array.from(this.clips.keys());
    return added;
  }

  public getClipNames(): string[] {
    return Array.from(this.clips.keys());
  }

  public getClipNativeSpeed(clipName: string): number {
    return this.clipNativeSpeeds.get(clipName) ?? 3.8;
  }

  public getActiveLocomotionSlot(): LocomotionSlot | null {
    return this.activeLocoSlot;
  }

  public bindLocomotionClip(slot: LocomotionSlot, clipName: string, speedScale = 1.0): boolean {
    if (!this.locoActions.has(clipName)) return false;
    this.locoBindings.set(slot, { slot, clipName, speedScale: Math.max(0.2, speedScale) });
    return true;
  }

  public clearLocomotionBindings(): void {
    this.locoBindings.clear();
    for (const action of this.locoActions.values()) {
      action.stop();
    }
    this.activeLocoAction = null;
    this.activeLocoSlot = null;
    this.resetLocomotionBlend();
  }

  public resetLocomotionBlend(): void {
    this.locoBlendWeight = 0;
    this.hasMocapSnapshot = false;
    this.locomotionUpdatedThisFrame = false;
    this.currentBodyYawOffset = 0;
    this.slotCurrentWeights.clear();
    this.clipCurrentWeights.clear();
    this.prevLowerLocalQuat.clear();
  }

  public getLocomotionBindings(): LocomotionMocapBinding[] {
    return Array.from(this.locoBindings.values());
  }

  /** Auto-binds imported locomotion clips matching common badminton/Mixamo naming conventions */
  public autoBindLocomotionByName(): LocomotionMocapBinding[] {
    const patterns: { slot: LocomotionSlot; regex: RegExp }[] = [
      { slot: 'idle', regex: /idle|ready|stance/i },
      { slot: 'approach_forward', regex: /approach|forward|run|jog|sprint/i },
      { slot: 'chasse_right', regex: /chasse[_-]?r|strafe[_-]?r|shuffle[_-]?r|right/i },
      { slot: 'chasse_left', regex: /chasse[_-]?l|strafe[_-]?l|shuffle[_-]?l|left/i },
      { slot: 'rear_bh', regex: /rear[_-]?bh|backhand[_-]?retreat|bh[_-]?back/i },
      { slot: 'rear_fh', regex: /rear[_-]?fh|retreat|back|backward/i },
      { slot: 'lunge_brake', regex: /lunge|brake/i },
    ];
    const newlyBound: LocomotionMocapBinding[] = [];
    for (const name of this.clips.keys()) {
      for (const { slot, regex } of patterns) {
        if (!this.locoBindings.has(slot) && regex.test(name)) {
          if (this.bindLocomotionClip(slot, name, 1.0)) {
            newlyBound.push(this.locoBindings.get(slot)!);
          }
          break;
        }
      }
    }
    return newlyBound;
  }

  /**
   * Velocity-matched 2D directional locomotion blend space driving lower-body mocap bones,
   * while `applyPose` keeps the upper body & strokes 100% crisp on top.
   * Aggregates weights by unique clipName so shared clips (e.g. rear_fh & rear_bh) never cancel each other out.
   */
  public updateLocomotion(
    mode: string,
    dt: number,
    isStroking: boolean,
    localVx = 0,
    localVz = 0,
    speed = 0
  ): boolean {
    this.locomotionUpdatedThisFrame = true;
    const hasDirectionalBindings = DIRECTIONAL_SLOTS.some((s) => this.locoBindings.has(s));
    const speedThreshold = this.locoBlendWeight > 0.25 ? 0.14 : 0.30;
    const wantsMocapLegs =
      !isStroking &&
      mode !== 'idle' &&
      mode !== 'split_step' &&
      mode !== 'lunge_brake' &&
      mode !== 'brake_stop' &&
      speed > speedThreshold &&
      hasDirectionalBindings;

    const targetBlend = wantsMocapLegs ? MathUtils.clamp((speed - 0.25) / 1.15, 0, 1) : 0;
    if (targetBlend > this.locoBlendWeight) {
      this.locoBlendWeight = Math.min(targetBlend, this.locoBlendWeight + dt / 0.16);
    } else {
      const decayDur = isStroking ? 0.08 : 0.14;
      this.locoBlendWeight = Math.max(targetBlend, this.locoBlendWeight - dt / decayDur);
    }

    // Athletic pelvis turn matching badminton footwork direction
    // (normalized strafe clips already carry ±35.5° yaw, so keep extra offset subtle)
    let targetYaw = 0;
    if (wantsMocapLegs) {
      if (mode === 'rear_fh') targetYaw = -0.24;
      else if (mode === 'rear_bh') targetYaw = 0.24;
      else if (mode === 'chasse_right') targetYaw = -0.04;
      else if (mode === 'chasse_left') targetYaw = 0.04;
      else if (mode === 'approach_forward') targetYaw = 0.06;
    }
    this.currentBodyYawOffset = MathUtils.lerp(this.currentBodyYawOffset, targetYaw, Math.min(1, dt * 10));

    if (this.locoBlendWeight <= 0.005 || !hasDirectionalBindings) {
      this.hasMocapSnapshot = false;
      this.clipCurrentWeights.clear();
      this.slotCurrentWeights.clear();
      if (!wantsMocapLegs && this.activeLocoAction) {
        this.activeLocoAction.fadeOut(0.14);
        this.activeLocoAction = null;
        this.activeLocoSlot = null;
      }
      return false;
    }

    // Compute normalized 2D directional weights per slot (facing -Z!)
    const rawFwd = Math.max(0, -localVz);
    const rawBack = Math.max(0, localVz);
    const rawRight = Math.max(0, localVx);
    const rawLeft = Math.max(0, -localVx);
    const sum = rawFwd + rawBack + rawRight + rawLeft;

    const slotTargets = new Map<LocomotionSlot, number>();
    const addSlotWeight = (s: LocomotionSlot, w: number) => {
      if (w <= 1e-5 || !this.locoBindings.has(s)) return;
      slotTargets.set(s, (slotTargets.get(s) ?? 0) + w);
    };

    if (sum > 1e-4) {
      addSlotWeight('approach_forward', rawFwd / sum);
      if (rawBack > 0) {
        const backNorm = rawBack / sum;
        const backSlot: LocomotionSlot = mode === 'rear_bh' && this.locoBindings.has('rear_bh') ? 'rear_bh' : 'rear_fh';
        const sideSlot: LocomotionSlot = backSlot === 'rear_bh' ? 'chasse_left' : 'chasse_right';
        if (this.locoBindings.has(sideSlot)) {
          addSlotWeight(backSlot, backNorm * 0.68);
          addSlotWeight(sideSlot, backNorm * 0.32);
        } else {
          addSlotWeight(backSlot, backNorm);
        }
      }
      addSlotWeight('chasse_right', rawRight / sum);
      addSlotWeight('chasse_left', rawLeft / sum);
    }

    // Fallback to matching slot if velocity was not passed explicitly (legacy caller compatibility)
    if (slotTargets.size === 0) {
      const slot = this.locoBindings.has(mode as LocomotionSlot) ? (mode as LocomotionSlot) : 'idle';
      addSlotWeight(slot, 1.0);
    }

    // Aggregate weights by UNIQUE clipName so shared clips never overwrite each other to 0!
    const clipTargets = new Map<string, { weight: number; speedScale: number; slot: LocomotionSlot }>();
    for (const [slot, w] of slotTargets) {
      const binding = this.locoBindings.get(slot);
      if (!binding) continue;
      const prev = clipTargets.get(binding.clipName);
      if (prev) {
        prev.weight = Math.min(1.0, prev.weight + w);
      } else {
        clipTargets.set(binding.clipName, {
          weight: Math.min(1.0, w),
          speedScale: binding.speedScale,
          slot,
        });
      }
    }

    // Track per-slot weights for UI/telemetry
    for (const slot of this.locoBindings.keys()) {
      const tW = slotTargets.get(slot) ?? 0;
      const curW = this.slotCurrentWeights.get(slot) ?? 0;
      this.slotCurrentWeights.set(slot, MathUtils.lerp(curW, tW, Math.min(1, dt * 12)));
    }

    // Read normalized cycle phase of dominant clip so newly activated clips stay stride-synced
    let domPhase = 0;
    if (this.activeLocoAction && this.activeLocoAction.isRunning()) {
      const domDur = this.activeLocoAction.getClip().duration;
      if (domDur > 0.05) {
        domPhase = ((this.activeLocoAction.time % domDur) + domDur) % domDur / domDur;
      }
    }

    // Configure each UNIQUE AnimationAction exactly ONCE per frame
    let dominantSlot: LocomotionSlot | null = null;
    let dominantW = -1;
    let anyActionActive = false;
    for (const [clipName, action] of this.locoActions) {
      const tgt = clipTargets.get(clipName);
      const tW = tgt ? tgt.weight : 0;
      const curW = this.clipCurrentWeights.get(clipName) ?? 0;
      const nextW = MathUtils.lerp(curW, tW, Math.min(1, dt * 12));
      this.clipCurrentWeights.set(clipName, nextW);

      if (nextW > 0.01) {
        anyActionActive = true;
        if (!action.isRunning()) action.play();
        if (curW <= 0.015 && nextW > 0.015 && action !== this.activeLocoAction) {
          const clipDur = action.getClip().duration;
          if (clipDur > 0.05) {
            action.time = domPhase * clipDur;
          }
        }
        action.enabled = true;
        action.setEffectiveWeight(nextW);
        const nativeSpd = this.getClipNativeSpeed(clipName);
        const sScale = tgt ? tgt.speedScale : 1.0;
        const timeScale = speed > 0.2 ? MathUtils.clamp((speed / nativeSpd) * sScale, 0.55, 1.45) : sScale;
        action.setEffectiveTimeScale(timeScale);
        if (nextW > dominantW) {
          dominantW = nextW;
          dominantSlot = tgt ? tgt.slot : this.activeLocoSlot;
          this.activeLocoAction = action;
          this.activeLocoSlot = dominantSlot;
        }
      } else {
        action.setEffectiveWeight(0);
        if (action.isRunning()) action.enabled = false;
      }
    }

    if (!anyActionActive) {
      this.hasMocapSnapshot = false;
      return false;
    }

    // Advance mixer when no full-body stroke clip is already driving it
    if (!(this.activeAction && this.activeClipTimer > 0)) {
      this.mixer.update(dt);
    }

    // Snapshot lower-body local quaternions driven by the 2D mocap blend space
    for (const key of LOWER_BODY_KEYS) {
      const bone = this.bones[key];
      if (!bone) continue;
      let snap = this.mocapLowerSnapshot.get(key);
      if (!snap) {
        snap = new Quaternion();
        this.mocapLowerSnapshot.set(key, snap);
      }
      snap.copy(bone.quaternion);
    }
    if (this.bones.hips) {
      this.mocapHipsY = MathUtils.clamp(
        this.bones.hips.position.y,
        this.restHipsPos.y * 0.55,
        this.restHipsPos.y * 1.30
      );
    }
    this.hasMocapSnapshot = true;
    return true;
  }

  public playClip(clipName: string, speedScale = 1.0): number | null {
    const action = this.actions.get(clipName);
    const clip = this.clips.get(clipName);
    if (!action || !clip) return null;

    if (this.activeAction && this.activeAction !== action) {
      this.activeAction.fadeOut(0.1);
    }
    action.reset();
    action.setEffectiveTimeScale(speedScale);
    action.setEffectiveWeight(1.0);
    action.fadeIn(0.08);
    action.play();

    this.activeAction = action;
    this.activeClipTimer = clip.duration / Math.max(0.1, speedScale);
    return this.activeClipTimer;
  }

  public stopClip(): void {
    if (this.activeAction) {
      this.activeAction.stop();
      this.activeAction = null;
    }
    this.activeClipTimer = 0;
  }

  public sampleClipAt(clipName: string, u01: number): boolean {
    const action = this.actions.get(clipName);
    const clip = this.clips.get(clipName);
    if (!action || !clip) return false;

    this.mixer.stopAllAction();
    action.reset();
    action.play();
    action.paused = true;
    action.time = Math.max(0, Math.min(1, u01)) * clip.duration;
    this.mixer.update(0);
    this.activeAction = action;
    this.activeClipTimer = 999; // hold pose while scrubbing
    return true;
  }

  private applyCharWorld(key: HumanoidBoneKey, desiredCharQuat: Quaternion): void {
    const bone = this.bones[key];
    const qCanon = this.canonicalCharQuat.get(key);
    if (!bone || !qCanon) return;
    if (bone.parent) {
      bone.parent.updateMatrixWorld(true);
      bone.parent.getWorldQuaternion(this._qParentWorld);
      this._qParentChar.copy(this._qRootInv).multiply(this._qParentWorld);
      this._qTargetLocal.copy(this._qParentChar).invert().multiply(desiredCharQuat).multiply(qCanon);
    } else {
      this._qTargetLocal.copy(desiredCharQuat).multiply(qCanon);
    }
    bone.quaternion.copy(this._qTargetLocal);
    bone.updateMatrixWorld(true);
  }

  private applyFingerGripCurl(bone: Bone | undefined, curlRad: number): void {
    if (!bone) return;
    const rest = this.restQuats.get(bone);
    if (!rest) return;
    this._euler.set(curlRad, 0, 0, 'XYZ');
    this._qTmp.setFromEuler(this._euler);
    bone.quaternion.copy(rest).multiply(this._qTmp);
  }

  private applyCanonicalUpperBody(
    pose: SkeletonPose,
    grip: GripVisualState,
    dampTorsoTwist = false,
    armIK?: ArmIKTarget
  ): void {
    let spineYaw = pose.spineRot[1];
    let chestYaw = pose.chestRot[1];
    let headYaw = pose.headRot[1];
    if (dampTorsoTwist) {
      const actualHipsYaw = this._euler.setFromQuaternion(this._qHips, 'YXZ').y;
      const counterYaw = MathUtils.clamp(-actualHipsYaw * 0.55, -0.40, 0.40) * this.locoBlendWeight;
      spineYaw = MathUtils.clamp(spineYaw + counterYaw * 0.55, -0.36, 0.36);
      chestYaw = MathUtils.clamp(chestYaw + counterYaw * 0.45, -0.32, 0.32);
      headYaw = MathUtils.clamp(headYaw - actualHipsYaw * 0.25 * this.locoBlendWeight, -0.45, 0.45);
    }

    this._qSpine.copy(this._qHips).multiply(this._qTmp.setFromEuler(this._euler.set(pose.spineRot[0], spineYaw, pose.spineRot[2], 'XYZ')));
    this.applyCharWorld('spine', this._qSpine);

    this._qChest.copy(this._qSpine).multiply(this._qTmp.setFromEuler(this._euler.set(pose.chestRot[0], chestYaw, pose.chestRot[2], 'XYZ')));
    this.applyCharWorld('chest', this._qChest);

    // Keep un-authored neck bone cleanly at rest quaternion so stroke clips never leave it tilted
    if (this.bones.neck) {
      const neckRest = this.restQuats.get(this.bones.neck);
      if (neckRest) this.bones.neck.quaternion.copy(neckRest);
    }

    this._qHead.copy(this._qChest).multiply(this._qTmp.setFromEuler(this._euler.set(pose.headRot[0], headYaw, pose.headRot[2], 'XYZ')));
    this.applyCharWorld('head', this._qHead);

    // Scapulohumeral rhythm on clavicles
    const rElevate = MathUtils.clamp((pose.rShoulderRot[0] - 0.5) * 0.16, -0.08, 0.34);
    const rProtract = MathUtils.clamp(pose.rShoulderRot[0] * 0.10 + pose.rShoulderRot[1] * 0.18, -0.18, 0.22);
    this._qRClav.copy(this._qChest).multiply(this._qTmp.setFromEuler(this._euler.set(0, rProtract, rElevate, 'XYZ')));
    this.applyCharWorld('rShoulder', this._qRClav);

    const lElevate = MathUtils.clamp((pose.lShoulderRot[0] - 0.5) * 0.16, -0.08, 0.30);
    const lProtract = MathUtils.clamp(pose.lShoulderRot[0] * 0.10 - pose.lShoulderRot[1] * 0.18, -0.18, 0.22);
    this._qLClav.copy(this._qChest).multiply(this._qTmp.setFromEuler(this._euler.set(0, -lProtract, -lElevate, 'XYZ')));
    this.applyCharWorld('lShoulder', this._qLClav);

    // Right (racket) arm
    this._qRUpper.copy(this._qRClav).multiply(this._qTmp.setFromEuler(this._euler.set(pose.rShoulderRot[0], pose.rShoulderRot[1], pose.rShoulderRot[2], 'XYZ')));
    this.applyCharWorld('rUpperArm', this._qRUpper);

    this._qRFore.copy(this._qRUpper)
      .multiply(this._qTmp.setFromEuler(this._euler.set(pose.rElbowFlex, 0, 0, 'XYZ')))
      .multiply(this._qTmp.setFromEuler(this._euler.set(0, pose.rForearmTwist, 0, 'XYZ')));
    this.applyCharWorld('rForearm', this._qRFore);

    this._qRHand.copy(this._qRFore).multiply(this._qTmp.setFromEuler(this._euler.set(pose.rWristRot[0], pose.rWristRot[1], pose.rWristRot[2], 'XYZ')));
    this.applyCharWorld('rHand', this._qRHand);

    // Analytical 2-Bone Right-Arm IK (places racket sweet spot on live contact point cleanly)
    if (armIK && armIK.weight > 0.01 && this.bones.rUpperArm && this.bones.rForearm && this.bones.rHand) {
      const w = MathUtils.clamp(armIK.weight, 0, 1);
      this.root.updateMatrixWorld(true);
      const shoulderWorld = this.bones.rUpperArm.getWorldPosition(this._rHipSocketWorld);
      const handWorld = this.bones.rHand.getWorldPosition(this._lHipSocketWorld);
      const headWorld = this.racket.headPoint.getWorldPosition(this._worldPos);
      const sol = solveTwoBoneArmIK(
        shoulderWorld,
        handWorld,
        headWorld,
        this.root.quaternion,
        this._qRHand,
        armIK,
        this.armDims,
        pose.rForearmTwist
      );
      if (w < 0.99) {
        this._qRUpper.slerp(sol.upperArmCharQuat, w);
        this._qRFore.slerp(sol.forearmCharQuat, w);
        this._qRHand.slerp(sol.handCharQuat, w);
      } else {
        this._qRUpper.copy(sol.upperArmCharQuat);
        this._qRFore.copy(sol.forearmCharQuat);
        this._qRHand.copy(sol.handCharQuat);
      }
      this.applyCharWorld('rUpperArm', this._qRUpper);
      this.applyCharWorld('rForearm', this._qRFore);
      this.applyCharWorld('rHand', this._qRHand);
    }

    // Wrap skinned right-hand fingers convincingly around the octagonal handle (grip-specific thumb & trigger index)
    const activeGrip = grip.activeGrip;
    const isBackhand = activeGrip === 'backhand_thumb' || grip.thumbBase[0] < 0;
    const isForehand = activeGrip === 'forehand_v';
    const isRelaxed = activeGrip === 'relaxed_ready' && pose.fingerSqueeze < 0.05;

    let baseCurl: number;
    let indexCurl: number;
    let thumb1Curl: number;
    let thumb2Curl: number;

    if (isBackhand) {
      // Backhand thumb grip: thumb flattened straight up along the wide bevel, four fingers tightly wrapped
      baseCurl = 1.05 + grip.lowerFingersCurl * 0.44 + pose.fingerSqueeze * 0.16;
      indexCurl = baseCurl * 0.96;
      thumb1Curl = -0.06 + pose.fingerSqueeze * 0.08;
      thumb2Curl = -0.04;
    } else if (isForehand) {
      // Forehand V grip: trigger-spaced index finger, thumb gently wrapped, decisive lower-3 wrap
      baseCurl = 1.02 + grip.lowerFingersCurl * 0.44 + pose.fingerSqueeze * 0.18;
      indexCurl = 0.62 + grip.indexCurl * 0.36 + pose.fingerSqueeze * 0.18;
      thumb1Curl = 0.38 + pose.fingerSqueeze * 0.20;
      thumb2Curl = 0.28 + pose.fingerSqueeze * 0.18;
    } else if (isRelaxed) {
      // Softened ready hold preserving palm breathing space for fast grip changes
      baseCurl = 0.72 + grip.lowerFingersCurl * 0.40;
      indexCurl = 0.56 + grip.indexCurl * 0.36;
      thumb1Curl = 0.26;
      thumb2Curl = 0.18;
    } else {
      // Panhandle kill or active squeeze fallback
      baseCurl = 1.00 + grip.lowerFingersCurl * 0.42 + pose.fingerSqueeze * 0.16;
      indexCurl = 0.80 + grip.indexCurl * 0.40 + pose.fingerSqueeze * 0.16;
      thumb1Curl = 0.34 + pose.fingerSqueeze * 0.20;
      thumb2Curl = 0.24 + pose.fingerSqueeze * 0.18;
    }

    this.applyFingerGripCurl(this.bones.rThumb1, thumb1Curl);
    this.applyFingerGripCurl(this.bones.rThumb2, thumb2Curl);
    this.applyFingerGripCurl(this.bones.rIndex1, indexCurl);
    this.applyFingerGripCurl(this.bones.rIndex2, indexCurl * 0.98);
    this.applyFingerGripCurl(this.bones.rMiddle1, baseCurl);
    this.applyFingerGripCurl(this.bones.rMiddle2, baseCurl * 0.98);
    this.applyFingerGripCurl(this.bones.rRing1, baseCurl * 1.02);
    this.applyFingerGripCurl(this.bones.rRing2, baseCurl * 0.98);
    this.applyFingerGripCurl(this.bones.rPinky1, baseCurl * 1.04);
    this.applyFingerGripCurl(this.bones.rPinky2, baseCurl * 0.98);

    // Left (balance / sighting / serve shuttle-holding) arm
    this._qLUpper.copy(this._qLClav).multiply(this._qTmp.setFromEuler(this._euler.set(pose.lShoulderRot[0], pose.lShoulderRot[1], pose.lShoulderRot[2], 'XYZ')));
    this.applyCharWorld('lUpperArm', this._qLUpper);

    this._qLFore.copy(this._qLUpper).multiply(this._qTmp.setFromEuler(this._euler.set(pose.lElbowFlex, 0, 0, 'XYZ')));
    this.applyCharWorld('lForearm', this._qLFore);

    this._qLHand.copy(this._qLFore).multiply(this._qTmp.setFromEuler(this._euler.set(pose.lWristRot[0], pose.lWristRot[1], pose.lWristRot[2], 'XYZ')));
    this.applyCharWorld('lHand', this._qLHand);

    // Articulate left-hand fingers (relaxed athletic semi-curl during play, thumb+index shuttle pinch on serve)
    const pinch = MathUtils.clamp(pose.leftHandPinch ?? 0, 0, 1);
    this.applyFingerGripCurl(this.bones.lThumb1, MathUtils.lerp(0.24, 0.56, pinch));
    this.applyFingerGripCurl(this.bones.lThumb2, MathUtils.lerp(0.18, 0.42, pinch));
    this.applyFingerGripCurl(this.bones.lIndex1, MathUtils.lerp(0.38, 0.78, pinch));
    this.applyFingerGripCurl(this.bones.lIndex2, MathUtils.lerp(0.32, 0.68, pinch));
    this.applyFingerGripCurl(this.bones.lMiddle1, MathUtils.lerp(0.44, 0.36, pinch));
    this.applyFingerGripCurl(this.bones.lMiddle2, MathUtils.lerp(0.36, 0.30, pinch));
    this.applyFingerGripCurl(this.bones.lRing1, MathUtils.lerp(0.50, 0.40, pinch));
    this.applyFingerGripCurl(this.bones.lRing2, MathUtils.lerp(0.42, 0.34, pinch));
    this.applyFingerGripCurl(this.bones.lPinky1, MathUtils.lerp(0.56, 0.46, pinch));
    this.applyFingerGripCurl(this.bones.lPinky2, MathUtils.lerp(0.46, 0.38, pinch));
  }

  private applyHipsCharacterOffset(offX: number, offY: number, offZ: number): void {
    if (!this.bones.hips) return;
    // Transform character-space offset vector into hips.parent local space
    this._vTmp.set(offX, offY, offZ).transformDirection(this.hipsParentInvMat);
    const len = Math.hypot(offX, offY, offZ);
    const scaleEst = this._vTmp.length() > 1e-6 ? 1 : 0;
    if (scaleEst > 0) {
      // Exact linear offset using matrix upper 3x3 (handles facingPivot rotation & Armature 0.01 scale!)
      const m = this.hipsParentInvMat.elements;
      const lx = m[0] * offX + m[4] * offY + m[8] * offZ;
      const ly = m[1] * offX + m[5] * offY + m[9] * offZ;
      const lz = m[2] * offX + m[6] * offY + m[10] * offZ;
      this.bones.hips.position.set(
        this.restHipsPos.x + lx,
        this.restHipsPos.y + ly,
        this.restHipsPos.z + lz
      );
    } else if (len === 0) {
      this.bones.hips.position.copy(this.restHipsPos);
    }
    this.bones.hips.updateMatrixWorld(true);
  }

  private applyCanonicalLowerBody(
    pose: SkeletonPose,
    legIK?: LegIKFrame,
    useMocapBlend = false
  ): void {
    // Always compute canonical FK leg character-space quaternions first for smooth partial IK blending
    const fkRThigh = this._qRThigh.copy(this._qHips).multiply(this._qTmp.setFromEuler(this._euler.set(pose.rHipRot[0], pose.rHipRot[1], pose.rHipRot[2], 'XYZ')));
    const fkRShin = this._qRShin.copy(fkRThigh).multiply(this._qTmp.setFromEuler(this._euler.set(-pose.rKneeFlex, 0, 0, 'XYZ')));
    const fkRFoot = this._qRFoot.copy(fkRShin).multiply(this._qTmp.setFromEuler(this._euler.set(pose.rAnkleRot, 0, 0, 'XYZ')));

    const fkLThigh = this._qLThigh.copy(this._qHips).multiply(this._qTmp.setFromEuler(this._euler.set(pose.lHipRot[0], pose.lHipRot[1], pose.lHipRot[2], 'XYZ')));
    const fkLShin = this._qLShin.copy(fkLThigh).multiply(this._qTmp.setFromEuler(this._euler.set(-pose.lKneeFlex, 0, 0, 'XYZ')));
    const fkLFoot = this._qLFoot.copy(fkLShin).multiply(this._qTmp.setFromEuler(this._euler.set(pose.lAnkleRot, 0, 0, 'XYZ')));

    if (legIK && legIK.weight > 0.01 && this.bones.hips) {
      const w = MathUtils.clamp(legIK.weight, 0, 1);
      this.root.updateMatrixWorld(true);
      this.bones.hips.getWorldPosition(this._worldPos);
      this._qHipsWorld.copy(this.root.quaternion).multiply(this._qHips);

      // Compute exact world hip socket positions matching GLB skeleton
      this._rHipSocketWorld.set(this.legDims.hipSocketX, this.legDims.hipSocketY, 0).applyQuaternion(this._qHipsWorld).add(this._worldPos);
      this._lHipSocketWorld.set(-this.legDims.hipSocketX, this.legDims.hipSocketY, 0).applyQuaternion(this._qHipsWorld).add(this._worldPos);

      // Lower hips naturally when planted feet approach max leg reach (pure procedural LegIK only;
      // mocap locomotion already supplies authentic pelvis bounce height via mocapHipsY)
      if (!useMocapBlend) {
        const hipDrop = computeClampedHipDrop(
          this._rHipSocketWorld,
          this._lHipSocketWorld,
          legIK.left,
          legIK.right,
          this.legDims
        );
        if (hipDrop > 1e-4) {
          const appliedDrop = hipDrop * w;
          const m = this.hipsParentInvMat.elements;
          this.bones.hips.position.x -= m[4] * appliedDrop;
          this.bones.hips.position.y -= m[5] * appliedDrop;
          this.bones.hips.position.z -= m[6] * appliedDrop;
          this.bones.hips.updateMatrixWorld(true);
          this.bones.hips.getWorldPosition(this._worldPos);
          this._rHipSocketWorld.set(this.legDims.hipSocketX, this.legDims.hipSocketY, 0).applyQuaternion(this._qHipsWorld).add(this._worldPos);
          this._lHipSocketWorld.set(-this.legDims.hipSocketX, this.legDims.hipSocketY, 0).applyQuaternion(this._qHipsWorld).add(this._worldPos);
        }
      }

      const rSol = solveTwoBoneLegIK(this._rHipSocketWorld, this._qHipsWorld, legIK.right, true, this.legDims);
      const lSol = solveTwoBoneLegIK(this._lHipSocketWorld, this._qHipsWorld, legIK.left, false, this.legDims);

      // Compute IK character-space quaternions (reuse scratch quaternions safely)
      const qIkRThigh = this._qParentChar.copy(this._qHips).multiply(rSol.hipQuat);
      const qIkRShin = this._qTargetLocal.copy(qIkRThigh).multiply(this._qTmp.setFromEuler(this._euler.set(-rSol.kneeFlex, 0, 0, 'XYZ')));
      const qIkRFoot = this._qParentWorld.copy(qIkRShin).multiply(rSol.ankleQuat);

      if (w < 0.99) {
        fkRThigh.slerp(qIkRThigh, w);
        fkRShin.slerp(qIkRShin, w);
        fkRFoot.slerp(qIkRFoot, w);
      } else {
        fkRThigh.copy(qIkRThigh);
        fkRShin.copy(qIkRShin);
        fkRFoot.copy(qIkRFoot);
      }

      const qIkLThigh = this._qParentChar.copy(this._qHips).multiply(lSol.hipQuat);
      const qIkLShin = this._qTargetLocal.copy(qIkLThigh).multiply(this._qTmp.setFromEuler(this._euler.set(-lSol.kneeFlex, 0, 0, 'XYZ')));
      const qIkLFoot = this._qParentWorld.copy(qIkLShin).multiply(lSol.ankleQuat);

      if (w < 0.99) {
        fkLThigh.slerp(qIkLThigh, w);
        fkLShin.slerp(qIkLShin, w);
        fkLFoot.slerp(qIkLFoot, w);
      } else {
        fkLThigh.copy(qIkLThigh);
        fkLShin.copy(qIkLShin);
        fkLFoot.copy(qIkLFoot);
      }

      this.applyCharWorld('rThigh', fkRThigh);
      this.applyCharWorld('rShin', fkRShin);
      this.applyCharWorld('rFoot', fkRFoot);
      this.applyCharWorld('lThigh', fkLThigh);
      this.applyCharWorld('lShin', fkLShin);
      this.applyCharWorld('lFoot', fkLFoot);
      if (!useMocapBlend) {
        if (this.bones.rToe) {
          const rRest = this.restQuats.get(this.bones.rToe);
          if (rRest) this.bones.rToe.quaternion.copy(rRest);
        }
        if (this.bones.lToe) {
          const lRest = this.restQuats.get(this.bones.lToe);
          if (lRest) this.bones.lToe.quaternion.copy(lRest);
        }
      }

      if (w < 0.99) {
        this.clampFeetAboveFloor(true);
      }
      return;
    }

    // Pure FK legs fallback (strokes, airborne jump smash, diving saves)
    this.applyCharWorld('rThigh', fkRThigh);
    this.applyCharWorld('rShin', fkRShin);
    this.applyCharWorld('rFoot', fkRFoot);
    this.applyCharWorld('lThigh', fkLThigh);
    this.applyCharWorld('lShin', fkLShin);
    this.applyCharWorld('lFoot', fkLFoot);
    if (!useMocapBlend) {
      if (this.bones.rToe) {
        const rRest = this.restQuats.get(this.bones.rToe);
        if (rRest) this.bones.rToe.quaternion.copy(rRest);
      }
      if (this.bones.lToe) {
        const lRest = this.restQuats.get(this.bones.lToe);
        if (lRest) this.bones.lToe.quaternion.copy(lRest);
      }
    }

    this.clampFeetAboveFloor(false);
  }

  /** Clamps ankles & toes to true athletic joint limits so shoes never roll or twist sideways on reversals/stops. */
  private stabilizeAnklesAndToes(): boolean {
    let adjusted = false;
    const footKeys: HumanoidBoneKey[] = ['rFoot', 'lFoot'];
    for (const k of footKeys) {
      const bone = this.bones[k];
      const rest = bone ? this.restQuats.get(bone) : undefined;
      if (!bone || !rest) continue;
      this._qTmp.copy(rest).invert().multiply(bone.quaternion);
      this._euler.setFromQuaternion(this._qTmp, 'YXZ');
      const cx = MathUtils.clamp(this._euler.x, -0.74, 0.62);
      const cy = MathUtils.clamp(this._euler.y, -0.23, 0.23);
      const cz = MathUtils.clamp(this._euler.z, -0.21, 0.21);
      if (
        Math.abs(cx - this._euler.x) > 1e-4 ||
        Math.abs(cy - this._euler.y) > 1e-4 ||
        Math.abs(cz - this._euler.z) > 1e-4
      ) {
        this._euler.set(cx, cy, cz, 'YXZ');
        this._qTmp.setFromEuler(this._euler);
        bone.quaternion.copy(rest).multiply(this._qTmp);
        adjusted = true;
      }
    }
    const toeKeys: HumanoidBoneKey[] = ['rToe', 'lToe'];
    for (const k of toeKeys) {
      const bone = this.bones[k];
      const rest = bone ? this.restQuats.get(bone) : undefined;
      if (!bone || !rest) continue;
      this._qTmp.copy(rest).invert().multiply(bone.quaternion);
      this._euler.setFromQuaternion(this._qTmp, 'YXZ');
      const cx = MathUtils.clamp(this._euler.x, -0.32, 0.36);
      if (
        Math.abs(cx - this._euler.x) > 1e-4 ||
        Math.abs(this._euler.y) > 1e-4 ||
        Math.abs(this._euler.z) > 1e-4
      ) {
        this._euler.set(cx, 0, 0, 'YXZ');
        this._qTmp.setFromEuler(this._euler);
        bone.quaternion.copy(rest).multiply(this._qTmp);
        adjusted = true;
      }
    }
    if (adjusted) {
      for (const k of ['rFoot', 'lFoot', 'rToe', 'lToe'] as HumanoidBoneKey[]) {
        const bone = this.bones[k];
        if (!bone) continue;
        let prev = this.prevLowerLocalQuat.get(k);
        if (prev) prev.copy(bone.quaternion);
        else this.prevLowerLocalQuat.set(k, bone.quaternion.clone());
      }
    }
    return adjusted;
  }

  /** Ensures feet, toes (and optionally hips/chest during dives) stay cleanly above the court floor y = 0. */
  private clampFeetAboveFloor(includeBody: boolean): void {
    this.root.updateMatrixWorld(true);
    let minY = Infinity;
    if (this.bones.rFoot) {
      this.bones.rFoot.getWorldPosition(this._worldPos);
      minY = Math.min(minY, this._worldPos.y - this.legDims.ankleSoleY);
    }
    if (this.bones.lFoot) {
      this.bones.lFoot.getWorldPosition(this._worldPos);
      minY = Math.min(minY, this._worldPos.y - this.legDims.ankleSoleY);
    }
    if (this.bones.rToe) {
      this.bones.rToe.getWorldPosition(this._worldPos);
      minY = Math.min(minY, this._worldPos.y - 0.025);
    }
    if (this.bones.lToe) {
      this.bones.lToe.getWorldPosition(this._worldPos);
      minY = Math.min(minY, this._worldPos.y - 0.025);
    }
    if (includeBody) {
      if (this.bones.hips) {
        this.bones.hips.getWorldPosition(this._worldPos);
        minY = Math.min(minY, this._worldPos.y - 0.12);
      }
      if (this.bones.chest) {
        this.bones.chest.getWorldPosition(this._worldPos);
        minY = Math.min(minY, this._worldPos.y - 0.14);
      }
      if (this.bones.rShin) {
        this.bones.rShin.getWorldPosition(this._worldPos);
        minY = Math.min(minY, this._worldPos.y - 0.065);
      }
      if (this.bones.lShin) {
        this.bones.lShin.getWorldPosition(this._worldPos);
        minY = Math.min(minY, this._worldPos.y - 0.065);
      }
      if (this.bones.head) {
        this.bones.head.getWorldPosition(this._worldPos);
        minY = Math.min(minY, this._worldPos.y - 0.13);
      }
      if (this.bones.lHand) {
        this.bones.lHand.getWorldPosition(this._worldPos);
        minY = Math.min(minY, this._worldPos.y - 0.038);
      }
    }
    if (minY < 0 && this.bones.hips) {
      const lift = -minY;
      const m = this.hipsParentInvMat.elements;
      this.bones.hips.position.x += m[4] * lift;
      this.bones.hips.position.y += m[5] * lift;
      this.bones.hips.position.z += m[6] * lift;
      this.bones.hips.updateMatrixWorld(true);
    }
  }

  private clampUpperBodyAboveFloor(): void {
    this.root.updateMatrixWorld(true);
    let minY = Infinity;
    if (this.bones.hips) {
      this.bones.hips.getWorldPosition(this._worldPos);
      minY = Math.min(minY, this._worldPos.y - 0.12);
    }
    if (this.bones.chest) {
      this.bones.chest.getWorldPosition(this._worldPos);
      minY = Math.min(minY, this._worldPos.y - 0.14);
    }
    if (this.bones.rShin) {
      this.bones.rShin.getWorldPosition(this._worldPos);
      minY = Math.min(minY, this._worldPos.y - 0.065);
    }
    if (this.bones.lShin) {
      this.bones.lShin.getWorldPosition(this._worldPos);
      minY = Math.min(minY, this._worldPos.y - 0.065);
    }
    if (this.bones.head) {
      this.bones.head.getWorldPosition(this._worldPos);
      minY = Math.min(minY, this._worldPos.y - 0.13);
    }
    if (this.bones.lHand) {
      this.bones.lHand.getWorldPosition(this._worldPos);
      minY = Math.min(minY, this._worldPos.y - 0.042);
    }
    if (minY < 0 && this.bones.hips) {
      const lift = -minY;
      const m = this.hipsParentInvMat.elements;
      this.bones.hips.position.x += m[4] * lift;
      this.bones.hips.position.y += m[5] * lift;
      this.bones.hips.position.z += m[6] * lift;
      this.bones.hips.updateMatrixWorld(true);
    }
  }

  public applyPose(
    pose: SkeletonPose,
    grip: GripVisualState,
    dt = 0.016,
    legIK?: LegIKFrame,
    armIK?: ArmIKTarget
  ): void {
    // Prevent stale mocap snapshots from sticking when applyPose is called directly (e.g. Pose Lab).
    // Note: dt <= 0.0005 marks an in-frame contact-aim refinement pass, so preserve this frame's blend state.
    const isRefinementPass = dt <= 0.0005;
    const locoFresh = this.locomotionUpdatedThisFrame;
    if (!isRefinementPass) {
      this.locomotionUpdatedThisFrame = false;
      if (!locoFresh) {
        this.hasMocapSnapshot = false;
        this.locoBlendWeight = 0;
      }
    }

    // Always keep octagonal handle bevel rotation synced with current grip
    this.racket.handlePivot.rotation.copy(grip.racketEuler);

    // If an imported full-body stroke mocap clip is currently playing, advance mixer
    if (this.activeAction && this.activeClipTimer > 0) {
      this.activeClipTimer -= dt;
      if (this.activeClipTimer > 0) {
        this.mixer.update(dt);
        return;
      }
      this.activeAction.fadeOut(0.14);
      this.activeAction = null;
    }

    this.root.updateMatrixWorld(true);
    this._qRootInv.copy(this.root.quaternion).invert();

    // Base hips placement & canonical orientation
    this.applyHipsCharacterOffset(pose.hipOffsetX, pose.hipOffsetY, pose.hipOffsetZ);
    this._qHips.setFromEuler(this._euler.set(pose.hipsRot[0], pose.hipsRot[1], pose.hipsRot[2], 'XYZ'));
    this.applyCharWorld('hips', this._qHips);

    // Lower body: keep legIK continuously blended underneath mocap so crossing locoBlendWeight=0.005 never snaps!
    const useMocapBlend = this.hasMocapSnapshot && this.locoBlendWeight > 0.005;
    this.applyCanonicalLowerBody(pose, legIK, useMocapBlend);

    // Smoothly blend lower body toward 2D mocap locomotion snapshot (upper body stays crisp over actual pelvis!)
    if (useMocapBlend) {
      const w = this.locoBlendWeight;
      for (const key of LOWER_BODY_KEYS) {
        const bone = this.bones[key];
        const snap = this.mocapLowerSnapshot.get(key);
        if (bone && snap) {
          bone.quaternion.slerp(snap, w);
        }
      }
      // Keep natural mocap hips height (NO -0.09 sinking offset!)
      if (this.bones.hips) {
        this.bones.hips.position.y = MathUtils.lerp(
          this.bones.hips.position.y,
          this.mocapHipsY,
          w
        );
      }
      // Apply smooth athletic pelvis yaw turn matching side-on badminton footwork
      if (this.bones.hips && Math.abs(this.currentBodyYawOffset) > 1e-4) {
        const qHipsCanon = this.canonicalCharQuat.get('hips');
        if (qHipsCanon) {
          this.bones.hips.getWorldQuaternion(this._qTmp);
          this._qHips.copy(this._qRootInv).multiply(this._qTmp).multiply(this._qParentWorld.copy(qHipsCanon).invert());
          this._qTmp.setFromEuler(this._euler.set(0, this.currentBodyYawOffset * w, 0, 'XYZ'));
          this._qHips.premultiply(this._qTmp);
          this.applyCharWorld('hips', this._qHips);
        }
      }
      // Clamp shoes & toes strictly above court floor y = 0 AFTER mocap blend
      this.clampFeetAboveFloor(false);
    }

    // Lower-body local-quaternion slew-rate continuity filter (blocks single-frame pops on any transition).
    // On dt <= 0.0005 contact-aim refinement passes, re-apply the already-clamped lower-body quats
    // so aim adjustments never undo the slew-rate guard and snap hips/thighs!
    if (!isRefinementPass) {
      const maxStep = dt * 15.0; // ~14.3°/frame at 60 fps
      let clampedAny = false;
      for (const key of LOWER_BODY_KEYS) {
        const bone = this.bones[key];
        if (!bone) continue;
        let prev = this.prevLowerLocalQuat.get(key);
        if (prev) {
          const angle = prev.angleTo(bone.quaternion);
          if (angle > maxStep) {
            // IMPORTANT: copy target to scratch BEFORE overwriting bone.quaternion (avoid self-aliasing freeze!)
            this._qTmp.copy(bone.quaternion);
            bone.quaternion.copy(prev).rotateTowards(this._qTmp, maxStep);
            clampedAny = true;
          }
          prev.copy(bone.quaternion);
        } else {
          prev = bone.quaternion.clone();
          this.prevLowerLocalQuat.set(key, prev);
        }
      }
      if (clampedAny) {
        this.root.updateMatrixWorld(true);
        this.clampFeetAboveFloor(false);
      }
      if (this.stabilizeAnklesAndToes()) {
        this.root.updateMatrixWorld(true);
        this.clampFeetAboveFloor(false);
      }
    } else if (this.prevLowerLocalQuat.size > 0) {
      for (const key of LOWER_BODY_KEYS) {
        const bone = this.bones[key];
        const prev = this.prevLowerLocalQuat.get(key);
        if (bone && prev) {
          bone.quaternion.copy(prev);
        }
      }
      this.stabilizeAnklesAndToes();
      this.clampFeetAboveFloor(false);
    }

    // Recompute ACTUAL hips character-space quaternion after mocap blend + slew-rate guard
    // so upper body always sits cleanly atop the actual pelvis without waist-wrench!
    const qHipsCanon = this.canonicalCharQuat.get('hips');
    if (this.bones.hips && qHipsCanon) {
      this.bones.hips.getWorldQuaternion(this._qTmp);
      this._qHips.copy(this._qRootInv).multiply(this._qTmp).multiply(this._qParentWorld.copy(qHipsCanon).invert());
    }

    // Upper body (always 1.0 weight): spine, chest, head, clavicles, arms, racket & fingers
    this.applyCanonicalUpperBody(pose, grip, useMocapBlend, armIK);
    if (!useMocapBlend && (!legIK || legIK.weight < 0.99)) {
      this.clampUpperBodyAboveFloor();
    }
  }

  public getRacketHeadWorldPosition(): Vector3 {
    this.racket.headPoint.getWorldPosition(this._worldPos);
    return this._worldPos.clone();
  }

  public getRacketHeadWorldTransform(outPos: Vector3, outQuat: Quaternion): void {
    this.racket.headPoint.getWorldPosition(outPos);
    this.racket.headPoint.getWorldQuaternion(outQuat);
  }

  public getRacketHandWorldPosition(): Vector3 {
    const anchor = this.bones.rHand ?? this.racketMount;
    anchor.getWorldPosition(this._worldPos);
    return this._worldPos.clone();
  }

  public getLeftHandWorldPosition(): Vector3 {
    this.root.updateMatrixWorld(true);
    if (this.bones.lIndex1) {
      this.bones.lIndex1.getWorldPosition(this._worldPos);
      return this._worldPos.clone();
    }
    if (this.bones.lHand) {
      this._vTmp.set(0, -0.075, 0).applyMatrix4(this.bones.lHand.matrixWorld);
      return this._vTmp.clone();
    }
    this._worldPos.set(-0.18, 1.05, -0.35).applyQuaternion(this.root.quaternion).add(this.root.position);
    return this._worldPos.clone();
  }

  public getRightShoulderWorldPosition(): Vector3 {
    this.root.updateMatrixWorld(true);
    const anchor = this.bones.rUpperArm ?? this.bones.rShoulder;
    if (anchor) {
      anchor.getWorldPosition(this._worldPos);
      return this._worldPos.clone();
    }
    this._worldPos.set(0.18, 1.42, 0).applyQuaternion(this.root.quaternion).add(this.root.position);
    return this._worldPos.clone();
  }

  public getRacketWorldPoint(out: Vector3): Vector3 {
    this.racket.headPoint.getWorldPosition(out);
    return out;
  }

  public getJointWorldPositions(): Partial<Record<OverlayJointKey, Vector3>> {
    this.root.updateMatrixWorld(true);
    const out: Partial<Record<OverlayJointKey, Vector3>> = {};
    const add = (k: OverlayJointKey, bone: Bone | undefined) => {
      if (bone) out[k] = bone.getWorldPosition(new Vector3());
    };
    add('hips', this.bones.hips);
    add('spine', this.bones.spine);
    add('chest', this.bones.chest);
    add('head', this.bones.head);
    add('lShoulder', this.bones.lUpperArm);
    add('lElbow', this.bones.lForearm);
    add('lWrist', this.bones.lHand);
    add('rShoulder', this.bones.rUpperArm);
    add('rElbow', this.bones.rForearm);
    add('rWrist', this.bones.rHand);
    add('lHip', this.bones.lThigh);
    add('lKnee', this.bones.lShin);
    add('lAnkle', this.bones.lFoot);
    add('lToe', this.bones.lToe);
    add('rHip', this.bones.rThigh);
    add('rKnee', this.bones.rShin);
    add('rAnkle', this.bones.rFoot);
    add('rToe', this.bones.rToe);
    return out;
  }

  /**
   * Builds a crisp vertex-weighted jersey mask (aKitMask) from actual SkinnedMesh bone weights
   * and patches MeshStandardMaterial via onBeforeCompile so the athlete wears a high-contrast
   * BWF tournament kit (shoulder gradient + crisp spine stripe) while preserving skin, face,
   * hair, pants, shoes, creases, shadows, and PMREM reflections untouched.
   */
  private setupTournamentKitShader(isOpponent: boolean): void {
    const kitKeys: HumanoidBoneKey[] = [
      'spine',
      'chest',
      'rShoulder',
      'lShoulder',
      'rUpperArm',
      'lUpperArm',
    ];
    const headBlockKeys: HumanoidBoneKey[] = ['neck', 'head'];
    const lowerBlockKeys: HumanoidBoneKey[] = ['hips', 'rThigh', 'lThigh', 'rForearm', 'lForearm'];

    // Default broadcast tournament palettes (player overridden instantaneously by setAppearance)
    const setVecHex = (v: Vector3, hex: string) => {
      const n = parseInt(hex.replace('#', ''), 16);
      const toLin = (c: number) => Math.pow(c / 255, 2.2);
      v.set(toLin((n >> 16) & 255), toLin((n >> 8) & 255), toLin(n & 255));
    };
    if (isOpponent) {
      setVecHex(this.kitUniforms.uKitBase.value, '#f8fafc');
      setVecHex(this.kitUniforms.uKitTop.value, '#e11d48');
      setVecHex(this.kitUniforms.uKitAccent.value, '#fbbf24');
    } else {
      setVecHex(this.kitUniforms.uKitBase.value, '#2563eb');
      setVecHex(this.kitUniforms.uKitTop.value, '#1e3a8a');
      setVecHex(this.kitUniforms.uKitAccent.value, '#38bdf8');
    }

    let patchedCount = 0;
    this.modelRoot.traverse((obj) => {
      const skinned = obj as {
        isSkinnedMesh?: boolean;
        geometry?: {
          attributes?: Record<string, { count: number; getX: (i: number) => number; getY: (i: number) => number; getZ: (i: number) => number; getW: (i: number) => number }>;
          setAttribute?: (name: string, attr: unknown) => void;
        };
        skeleton?: { bones?: Bone[] };
        material?: MeshStandardMaterial | MeshStandardMaterial[];
      };
      if (!skinned.isSkinnedMesh || !skinned.geometry?.attributes || !skinned.skeleton?.bones) return;
      const attrs = skinned.geometry.attributes;
      const posAttr = attrs.position;
      const jiAttr = attrs.skinIndex;
      const jwAttr = attrs.skinWeight;
      if (!posAttr || !jiAttr || !jwAttr || !skinned.geometry.setAttribute) return;

      const skelBones = skinned.skeleton.bones;
      const boneKeyByIdx = skelBones.map((b) => {
        for (const [k, mb] of Object.entries(this.bones) as [HumanoidBoneKey, Bone | undefined][]) {
          if (mb === b) return k;
        }
        return null;
      });

      const kitSet = new Set<HumanoidBoneKey>(kitKeys);
      const headSet = new Set<HumanoidBoneKey>(headBlockKeys);
      const lowerSet = new Set<HumanoidBoneKey>(lowerBlockKeys);
      const mask = new Float32Array(posAttr.count);
      const kitYArr = new Float32Array(posAttr.count);
      const kitXArr = new Float32Array(posAttr.count);
      const hipsBindY = this.restHipsPos.y;
      const tmpVert = new Vector3();

      // Convert raw vertex height into normalized ~[0..1.78] character meters for reliable sleeve/hem cuts
      const scaleY = this.modelRoot.scale.y || 1;
      for (let i = 0; i < posAttr.count; i++) {
        tmpVert.set(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i));
        const charY = tmpVert.y * scaleY;
        const charX = tmpVert.x * scaleY;
        kitYArr[i] = charY;
        kitXArr[i] = charX;

        const idxs = [jiAttr.getX(i), jiAttr.getY(i), jiAttr.getZ(i), jiAttr.getW(i)];
        const ws = [jwAttr.getX(i), jwAttr.getY(i), jwAttr.getZ(i), jwAttr.getW(i)];
        let wKit = 0;
        let wHead = 0;
        let wLower = 0;
        let wUpperArm = 0;
        for (let k = 0; k < 4; k++) {
          const bk = boneKeyByIdx[idxs[k]];
          if (!bk) continue;
          if (kitSet.has(bk)) wKit += ws[k];
          if (headSet.has(bk)) wHead += ws[k];
          if (lowerSet.has(bk)) wLower += ws[k];
          if (bk === 'rUpperArm' || bk === 'lUpperArm') wUpperArm += ws[k];
        }

        // Strict torso + short-sleeve mask: excludes face, neck, bare arms, forearms, hands & pants cleanly
        const aboveWaist = charY > Math.max(1.00, hipsBindY * scaleY + 0.08);
        const belowCollar = charY < 1.50;
        const insideSleeve = wUpperArm < 0.35 && Math.abs(charX) < 0.225;
        if (aboveWaist && belowCollar && insideSleeve && wKit > 0.62 && wHead < 0.22 && wLower < 0.32) {
          mask[i] = MathUtils.clamp((wKit - 0.62) / 0.22, 0, 1);
        } else {
          mask[i] = 0;
        }
      }

      // Apply BufferAttribute only if Three's runtime BufferAttribute is available on existing posAttr constructor
      const AttrCtor = (posAttr as unknown as { constructor: new (arr: Float32Array, itemSize: number) => unknown }).constructor;
      if (typeof AttrCtor === 'function') {
        skinned.geometry.setAttribute('aKitMask', new AttrCtor(mask, 1));
        skinned.geometry.setAttribute('aKitY', new AttrCtor(kitYArr, 1));
        skinned.geometry.setAttribute('aKitX', new AttrCtor(kitXArr, 1));
      }

      const mats = Array.isArray(skinned.material) ? skinned.material : [skinned.material];
      for (const m of mats) {
        if (!m || (!('isMeshStandardMaterial' in m) && !('isMeshBasicMaterial' in m))) continue;
        const mat = m as MeshStandardMaterial;
        const prevCacheKey = mat.customProgramCacheKey?.bind(mat);
        mat.customProgramCacheKey = () =>
          `${prevCacheKey ? prevCacheKey() : ''}_rk_kit_v2_${isOpponent ? 'o' : 'p'}`;
        mat.onBeforeCompile = (shader) => {
          shader.uniforms.uKitBase = this.kitUniforms.uKitBase;
          shader.uniforms.uKitTop = this.kitUniforms.uKitTop;
          shader.uniforms.uKitAccent = this.kitUniforms.uKitAccent;
          shader.vertexShader = shader.vertexShader
            .replace(
              '#include <common>',
              `#include <common>
attribute float aKitMask;
attribute float aKitY;
attribute float aKitX;
varying float vKitMask;
varying float vKitY;
varying float vKitX;`
            )
            .replace(
              '#include <begin_vertex>',
              `#include <begin_vertex>
vKitMask = aKitMask;
vKitY = aKitY;
vKitX = aKitX;`
            );
          shader.fragmentShader = shader.fragmentShader
            .replace(
              '#include <common>',
              `#include <common>
uniform vec3 uKitBase;
uniform vec3 uKitTop;
uniform vec3 uKitAccent;
varying float vKitMask;
varying float vKitY;
varying float vKitX;`
            )
            .replace(
              '#include <map_fragment>',
              `#include <map_fragment>
if (vKitMask > 0.01) {
  float origLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
  float skinLike = smoothstep(0.05, 0.16, diffuseColor.r - diffuseColor.b) * smoothstep(0.18, 0.38, diffuseColor.r);
  float kitW = vKitMask * (1.0 - skinLike) * 0.96;
  float shade = clamp(0.76 + origLum * 0.65, 0.72, 1.18);
  float gradT = smoothstep(1.18, 1.46, vKitY);
  vec3 kitCol = mix(uKitBase, uKitTop, gradT);
  float centerStripe = smoothstep(0.026, 0.016, abs(vKitX));
  float sidePiping = smoothstep(0.162, 0.146, abs(vKitX)) * (1.0 - smoothstep(0.146, 0.132, abs(vKitX)));
  float shoulderBand = smoothstep(1.41, 1.44, vKitY) * (1.0 - smoothstep(1.46, 1.49, vKitY));
  float accentMask = clamp(max(centerStripe * 0.78, max(sidePiping * 0.9, shoulderBand * 0.65)), 0.0, 1.0);
  kitCol = mix(kitCol, uKitAccent, accentMask);
  float weave = (sin(vKitX * 260.0) * sin(vKitY * 260.0)) * 0.032;
  kitCol *= (1.0 + weave);
  diffuseColor.rgb = mix(diffuseColor.rgb, kitCol * shade, kitW);
}`
            );
        };
        mat.needsUpdate = true;
        patchedCount++;
      }
    });
    if (patchedCount > 0) {
      this.kitUniforms.uKitEnabled.value = 1.0;
    }
  }

  public setAppearance(palette: RigAppearancePalette): void {
    this.racket.setPalette({
      frameColor: palette.frameColor,
      tipColor: palette.tipColor,
      gripColor: palette.gripColor,
    });
    this.bandMat.color.set(palette.bandColor);
    const setVecHex = (v: Vector3, hex: string) => {
      const n = parseInt(hex.replace('#', ''), 16);
      const toLin = (c: number) => Math.pow(c / 255, 2.2);
      v.set(toLin((n >> 16) & 255), toLin((n >> 8) & 255), toLin(n & 255));
    };
    setVecHex(this.kitUniforms.uKitBase.value, palette.jerseyMid);
    setVecHex(this.kitUniforms.uKitTop.value, palette.jerseyTop);
    setVecHex(this.kitUniforms.uKitAccent.value, palette.jerseyAccent);
  }

  public setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  public dispose(): void {
    this.mixer.stopAllAction();
    this.scene.remove(this.root);
  }
}
