import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import type { StrokeId } from './StrokeKinematics.ts';

export type ArmStrokeCategory =
  | 'fh_overhead'
  | 'bh_overhead'
  | 'fh_drive'
  | 'bh_drive'
  | 'fh_net'
  | 'bh_net'
  | 'fh_lift'
  | 'bh_lift';

export interface ArmIKTarget {
  /** World-space position where the racket head sweet spot should meet the shuttle */
  contactWorldPos: Vector3;
  /** Blend weight [0..1] from authored FK arm pose to exact analytical IK */
  weight: number;
  /** Stroke family governing anatomical elbow pole & shaft aim blend */
  category: ArmStrokeCategory;
  /** Optional desired outgoing shuttle direction in world space for subtle face alignment */
  shotDirWorld?: Vector3;
  /** Optional forearm pronation/supination twist override (rad) */
  forearmTwist?: number;
}

export interface ArmIKDimensions {
  upperArmLen: number;
  forearmLen: number;
}

export interface ArmIKSolution {
  upperArmCharQuat: Quaternion;
  forearmCharQuat: Quaternion;
  handCharQuat: Quaternion;
  elbowFlex: number;
}

export function classifyArmCategory(strokeId: StrokeId): ArmStrokeCategory {
  switch (strokeId) {
    case 'fh_clear':
    case 'fh_smash':
    case 'fh_jump_smash':
    case 'fh_drop':
      return 'fh_overhead';
    case 'bh_clear':
    case 'bh_drop':
      return 'bh_overhead';
    case 'bh_drive':
      return 'bh_drive';
    case 'fh_drive':
    case 'fh_dive_save':
      return 'fh_drive';
    case 'bh_dive_save':
      return 'bh_drive';
    case 'bh_net':
      return 'bh_net';
    case 'fh_net':
      return 'fh_net';
    case 'bh_lift':
      return 'bh_lift';
    case 'fh_lift':
    default:
      return 'fh_lift';
  }
}

const ELBOW_POLES: Record<ArmStrokeCategory, Vector3> = {
  fh_overhead: new Vector3(0.65, -0.15, 0.74).normalize(),
  bh_overhead: new Vector3(-0.72, 0.12, 0.68).normalize(),
  fh_drive: new Vector3(0.78, -0.45, 0.42).normalize(),
  bh_drive: new Vector3(-0.55, -0.48, 0.68).normalize(),
  fh_net: new Vector3(0.58, -0.72, 0.38).normalize(),
  bh_net: new Vector3(-0.35, -0.75, 0.56).normalize(),
  fh_lift: new Vector3(0.58, -0.72, 0.38).normalize(),
  bh_lift: new Vector3(-0.35, -0.75, 0.56).normalize(),
};

const SHAFT_AIM_BLEND: Record<ArmStrokeCategory, number> = {
  fh_overhead: 0.72,
  bh_overhead: 0.72,
  fh_drive: 0.65,
  bh_drive: 0.65,
  fh_net: 0.58,
  bh_net: 0.58,
  fh_lift: 0.60,
  bh_lift: 0.60,
};

// Pre-allocated scratch math objects (zero GC per frame)
const _qRootInv = new Quaternion();
const _qHandCharInv = new Quaternion();
const _shoulderChar = new Vector3();
const _handChar = new Vector3();
const _headChar = new Vector3();
const _contactChar = new Vector3();
const _vHandToHead = new Vector3();
const _vLocal = new Vector3();
const _shaftCur = new Vector3();
const _shaftToTarget = new Vector3();
const _shaftDes = new Vector3();
const _qAlign = new Quaternion();
const _alignAxis = new Vector3();
const _racketVecDes = new Vector3();
const _wristChar = new Vector3();
const _v = new Vector3();
const _vHat = new Vector3();
const _polePerp = new Vector3();
const _upperDir = new Vector3();
const _xAxis = new Vector3();
const _yAxis = new Vector3();
const _zAxis = new Vector3();
const _basis = new Matrix4();
const _euler = new Euler();
const _qTmp = new Quaternion();
const _qTwist = new Quaternion();
const _shotDirChar = new Vector3();
const _faceNormalCur = new Vector3();
const _shotProj = new Vector3();
const _normProj = new Vector3();
const _cross = new Vector3();
const _qRelHand = new Quaternion();
const _qHandOut = new Quaternion();
const _qForeInv = new Quaternion();

function clampQuatAngle(q: Quaternion, maxAngle: number): Quaternion {
  if (q.w < 0) {
    q.set(-q.x, -q.y, -q.z, -q.w);
  }
  const angle = 2 * Math.acos(MathUtils.clamp(q.w, -1, 1));
  if (angle <= maxAngle || angle < 1e-5) {
    return q;
  }
  const sinHalf = Math.sqrt(Math.max(1e-8, 1 - q.w * q.w));
  _alignAxis.set(q.x / sinHalf, q.y / sinHalf, q.z / sinHalf);
  return q.setFromAxisAngle(_alignAxis, maxAngle);
}

/**
 * Exact analytical 2-bone right-arm IK solver with stroke-specific anatomical elbow pole
 * and racket-shaft / stringbed orientation aiming. Operates in canonical character space
 * (facing -Z, +Y up, +X right) so it handles both Player (yaw 0) and AI Opponent (yaw PI).
 */
export function solveTwoBoneArmIK(
  shoulderWorld: Vector3,
  handWorld: Vector3,
  headWorld: Vector3,
  rootWorldQuat: Quaternion,
  currentHandCharQuat: Quaternion,
  target: ArmIKTarget,
  dims: ArmIKDimensions,
  defaultForearmTwist: number
): ArmIKSolution {
  _qRootInv.copy(rootWorldQuat).invert();

  _shoulderChar.copy(shoulderWorld).applyQuaternion(_qRootInv);
  _handChar.copy(handWorld).applyQuaternion(_qRootInv);
  _headChar.copy(headWorld).applyQuaternion(_qRootInv);
  _contactChar.copy(target.contactWorldPos).applyQuaternion(_qRootInv);

  // Live local hand-to-racket-head vector inside canonical rHand frame
  _vHandToHead.subVectors(_headChar, _handChar);
  const racketLen = _vHandToHead.length();
  if (racketLen < 0.15) {
    // Safety fallback if racket world transform is degenerate
    _vHandToHead.set(0, 0.56, 0);
  }
  _qHandCharInv.copy(currentHandCharQuat).invert();
  _vLocal.copy(_vHandToHead).applyQuaternion(_qHandCharInv);

  // Desired racket shaft orientation blending authored swing arc toward target direction
  _shaftCur.copy(_vHandToHead).normalize();
  _shaftToTarget.subVectors(_contactChar, _handChar).add(_vHandToHead);
  if (_shaftToTarget.lengthSq() < 1e-5) {
    _shaftToTarget.subVectors(_contactChar, _shoulderChar);
  }
  if (_shaftToTarget.lengthSq() < 1e-5) {
    _shaftToTarget.copy(_shaftCur);
  } else {
    _shaftToTarget.normalize();
  }

  const blend = SHAFT_AIM_BLEND[target.category];
  _shaftDes.copy(_shaftCur).lerp(_shaftToTarget, blend);
  if (_shaftDes.lengthSq() < 1e-5) {
    _shaftDes.copy(_shaftCur);
  } else {
    _shaftDes.normalize();
  }

  _qAlign.setFromUnitVectors(_shaftCur, _shaftDes);
  clampQuatAngle(_qAlign, 0.62);
  _qHandOut.copy(_qAlign).multiply(currentHandCharQuat);

  // Subtle clamped face-aim twist around desired shaft axis toward outgoing shot direction
  if (target.shotDirWorld && target.shotDirWorld.lengthSq() > 1e-4) {
    _shotDirChar.copy(target.shotDirWorld).applyQuaternion(_qRootInv).normalize();
    // Estimate stringbed forward normal perpendicular to shaft (character -Z rotated by hand alignment)
    _faceNormalCur.set(0, 0, -1).applyQuaternion(_qHandOut);
    _normProj.copy(_faceNormalCur).addScaledVector(_shaftDes, -_faceNormalCur.dot(_shaftDes));
    _shotProj.copy(_shotDirChar).addScaledVector(_shaftDes, -_shotDirChar.dot(_shaftDes));
    if (_normProj.lengthSq() > 1e-4 && _shotProj.lengthSq() > 1e-4) {
      _normProj.normalize();
      _shotProj.normalize();
      const dot = MathUtils.clamp(_normProj.dot(_shotProj), -1, 1);
      _cross.crossVectors(_normProj, _shotProj);
      const sign = _cross.dot(_shaftDes) >= 0 ? 1 : -1;
      const faceTwist = MathUtils.clamp(sign * Math.acos(dot) * 0.45, -0.24, 0.24);
      _qTwist.setFromAxisAngle(_shaftDes, faceTwist);
      _qHandOut.premultiply(_qTwist);
    }
  }

  // Exact target wrist position placing the racket sweet spot on contactWorldPos
  _racketVecDes.copy(_vLocal).applyQuaternion(_qHandOut);
  _wristChar.subVectors(_contactChar, _racketVecDes);

  // Analytical 2-bone arm IK from shoulderChar to wristChar
  const L1 = Math.max(0.18, dims.upperArmLen);
  const L2 = Math.max(0.16, dims.forearmLen);
  _v.subVectors(_wristChar, _shoulderChar);
  let dRaw = _v.length();
  if (dRaw < 1e-4) {
    _v.set(0, -0.25, -0.25);
    dRaw = _v.length();
  }
  const d = MathUtils.clamp(dRaw, 0.14, (L1 + L2) * 0.985);
  _vHat.copy(_v).multiplyScalar(1 / dRaw);

  const cosAlpha = MathUtils.clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
  const alpha = Math.acos(cosAlpha);

  const cosElbowInner = MathUtils.clamp((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2), -1, 1);
  const elbowFlex = MathUtils.clamp(Math.PI - Math.acos(cosElbowInner), 0.08, 2.35);

  // Project stroke-specific anatomical elbow pole orthogonal to shoulder→wrist line
  _polePerp.copy(ELBOW_POLES[target.category]);
  _polePerp.addScaledVector(_vHat, -_polePerp.dot(_vHat));
  if (_polePerp.lengthSq() < 1e-5) {
    _polePerp.set(0.5, -0.5, 0.7).normalize();
    _polePerp.addScaledVector(_vHat, -_polePerp.dot(_vHat));
  }
  if (_polePerp.lengthSq() < 1e-5) {
    _polePerp.set(0, 0, 1);
  } else {
    _polePerp.normalize();
  }

  _upperDir
    .copy(_vHat)
    .multiplyScalar(Math.cos(alpha))
    .addScaledVector(_polePerp, Math.sin(alpha))
    .normalize();

  // Right-handed upper-arm basis: local -Y = upperDir, local +Z = elbow protrusion (so Rx(+elbowFlex) bends toward -Z)
  _yAxis.copy(_upperDir).negate();
  _zAxis.copy(_polePerp).addScaledVector(_upperDir, -_polePerp.dot(_upperDir));
  if (_zAxis.lengthSq() < 1e-5) {
    _zAxis.set(0, 0, 1);
  } else {
    _zAxis.normalize();
  }
  _xAxis.crossVectors(_yAxis, _zAxis).normalize();
  _zAxis.crossVectors(_xAxis, _yAxis).normalize();
  _basis.makeBasis(_xAxis, _yAxis, _zAxis);

  const upperArmCharQuat = new Quaternion().setFromRotationMatrix(_basis);

  const twist = target.forearmTwist ?? defaultForearmTwist;
  const forearmCharQuat = upperArmCharQuat
    .clone()
    .multiply(_qTmp.setFromEuler(_euler.set(elbowFlex, 0, 0, 'XYZ')))
    .multiply(_qTmp.setFromEuler(_euler.set(0, twist, 0, 'XYZ')));

  // Hand orientation keeps exact alignment with the solved wrist target so the racket head hits contactWorldPos
  // (clamped smoothly earlier via _qAlign <= 0.62 rad & faceTwist <= 0.24 rad to prevent unnatural wrist breaks)
  const handCharQuat = _qHandOut.clone();
  void _qForeInv;
  void _qRelHand;

  return {
    upperArmCharQuat,
    forearmCharQuat,
    handCharQuat,
    elbowFlex,
  };
}
