import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';

export const LEG_IK = {
  THIGH_LEN: 0.44,
  SHIN_LEN: 0.41,
  ANKLE_SOLE_Y: 0.058, // height of ankle pivot above gum-rubber sole bottom
  HIP_SOCKET_Y: -0.04,
  HIP_SOCKET_X: 0.098,
  MIN_REACH: 0.22,
  MAX_REACH: 0.838, // slightly < THIGH_LEN + SHIN_LEN (0.85) to prevent knee lock snap
} as const;

export interface LegIKDimensions {
  thighLen: number;
  shinLen: number;
  ankleSoleY: number;
  minReach: number;
  maxReach: number;
}

export interface FootIKTarget {
  /** World-space position of the SOLE center (y = 0 rests squarely on court mat) */
  worldPos: Vector3;
  /** World-space heading yaw in radians (0 = facing -Z net, + = left, - = right) */
  footYaw: number;
  /** World-space pitch in radians (+ = heel down / toes up, - = heel up / toe-off) */
  footPitch: number;
  /** Lateral outward knee bias in radians (prevents valgus collapse) */
  kneeOutBias: number;
}

export interface LegIKSolution {
  hipQuat: Quaternion;
  kneeFlex: number; // >= 0, applied as knee.rotation.set(-kneeFlex, 0, 0)
  ankleQuat: Quaternion;
}

const _ankleWorld = new Vector3();
const _vLocal = new Vector3();
const _vHat = new Vector3();
const _hipsInv = new Quaternion();
const _hipsFwdWorld = new Vector3();
const _fwdWorld = new Vector3();
const _poleLocal = new Vector3();
const _thighDir = new Vector3();
const _yAxis = new Vector3();
const _zHint = new Vector3();
const _xAxis = new Vector3();
const _zAxis = new Vector3();
const _basis = new Matrix4();
const _xWorld = new Vector3(1, 0, 0);
const _qKnee = new Quaternion();
const _qShinWorld = new Quaternion();
const _qFootWorld = new Quaternion();
const _footEuler = new Euler();

function shortestAngleDiff(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Exact analytical 2-bone leg IK solver with 3-DOF ground-leveled ankle orientation.
 * Operates strictly in hips-local space so hips yaw/pitch/roll work seamlessly.
 */
export function solveTwoBoneLegIK(
  hipSocketWorld: Vector3,
  hipsWorldQuat: Quaternion,
  target: FootIKTarget,
  isRight: boolean,
  dims?: Partial<LegIKDimensions>
): LegIKSolution {
  const L1 = dims?.thighLen ?? LEG_IK.THIGH_LEN;
  const L2 = dims?.shinLen ?? LEG_IK.SHIN_LEN;
  const ankleSoleY = dims?.ankleSoleY ?? LEG_IK.ANKLE_SOLE_Y;
  const minReach = dims?.minReach ?? LEG_IK.MIN_REACH;
  const maxReach = dims?.maxReach ?? (dims ? (L1 + L2) * 0.985 : LEG_IK.MAX_REACH);

  // Target ankle joint lifts geometrically as foot pitches so heel & forefoot never clip below court mat
  const L_TOE = 0.105; // metatarsal ball forward offset
  const L_HEEL = 0.055; // heel contact backward offset
  const p = target.footPitch;
  const minLocalY = Math.min(
    -ankleSoleY * Math.cos(p) + L_TOE * Math.sin(p),
    -ankleSoleY * Math.cos(p) - L_HEEL * Math.sin(p)
  );
  const effectiveAnkleLift = Math.min(ankleSoleY + 0.025, Math.max(ankleSoleY, -minLocalY));
  _ankleWorld.set(target.worldPos.x, target.worldPos.y + effectiveAnkleLift, target.worldPos.z);

  // Express hip→ankle vector in hips-local space
  _hipsInv.copy(hipsWorldQuat).invert();
  _vLocal.subVectors(_ankleWorld, hipSocketWorld).applyQuaternion(_hipsInv);

  let d = _vLocal.length();
  if (d < 1e-4) {
    _vLocal.set(0, -minReach, 0);
    d = minReach;
  }
  const dClamped = MathUtils.clamp(d, minReach, maxReach);
  _vHat.copy(_vLocal).multiplyScalar(1 / d);

  // Law of cosines for knee flexion angle & thigh forward offset angle (alpha)
  const cosKneeInner = MathUtils.clamp((L1 * L1 + L2 * L2 - dClamped * dClamped) / (2 * L1 * L2), -1, 1);
  const kneeFlex = Math.PI - Math.acos(cosKneeInner);

  const cosAlpha = MathUtils.clamp((L1 * L1 + dClamped * dClamped - L2 * L2) / (2 * L1 * dClamped), -1, 1);
  const alpha = Math.acos(cosAlpha);

  // Build anatomical forward knee pole vector tracking foot direction + slight outward bias (knee over 2nd toe),
  // clamped relative to pelvis heading to prevent knee-pole flips during extreme yaw differences.
  const biasYaw = target.footYaw + (isRight ? -target.kneeOutBias : target.kneeOutBias);
  _hipsFwdWorld.set(0, 0, -1).applyQuaternion(hipsWorldQuat);
  const hipsYaw = Math.atan2(-_hipsFwdWorld.x, -_hipsFwdWorld.z);
  let yawDelta = (biasYaw - hipsYaw) % (Math.PI * 2);
  if (yawDelta > Math.PI) yawDelta -= Math.PI * 2;
  if (yawDelta < -Math.PI) yawDelta += Math.PI * 2;
  const clampedYaw = hipsYaw + MathUtils.clamp(yawDelta, -1.15, 1.15);
  _fwdWorld.set(-Math.sin(clampedYaw), 0, -Math.cos(clampedYaw));
  _poleLocal.copy(_fwdWorld).applyQuaternion(_hipsInv);

  // Project pole perpendicular to V_hat
  const dotPV = _poleLocal.dot(_vHat);
  _poleLocal.addScaledVector(_vHat, -dotPV);
  if (_poleLocal.lengthSq() < 1e-5) {
    // Fallback strictly forward (-Z local)
    _poleLocal.set(0, 0, -1);
    _poleLocal.addScaledVector(_vHat, -_poleLocal.dot(_vHat));
  }
  _poleLocal.normalize();

  // Compute exact thigh direction tilting forward from V_hat by alpha along poleLocal
  _thighDir
    .copy(_vHat)
    .multiplyScalar(Math.cos(alpha))
    .addScaledVector(_poleLocal, Math.sin(alpha))
    .normalize();

  // Build orthonormal right-handed hip basis matrix: local -Y = thighDir, local -Z = forward knee bend
  _yAxis.copy(_thighDir).negate();
  _zHint.copy(_poleLocal).negate();
  _xAxis.crossVectors(_yAxis, _zHint);
  if (_xAxis.lengthSq() < 1e-5) {
    _xAxis.set(1, 0, 0);
  } else {
    _xAxis.normalize();
  }
  _zAxis.crossVectors(_xAxis, _yAxis).normalize();
  _basis.makeBasis(_xAxis, _yAxis, _zAxis);

  const hipQuat = new Quaternion().setFromRotationMatrix(_basis);

  // Compute 3-DOF ground-leveled ankle quaternion clamped to anatomical athletic limits
  // so running reversals or wide pivots never twist or roll shoes sideways
  const safeFootYaw = clampedYaw + MathUtils.clamp(shortestAngleDiff(clampedYaw, target.footYaw), -0.24, 0.24);
  _qKnee.setFromAxisAngle(_xWorld, -kneeFlex);
  _qShinWorld.copy(hipsWorldQuat).multiply(hipQuat).multiply(_qKnee);
  _footEuler.set(target.footPitch, safeFootYaw, 0, 'YXZ');
  _qFootWorld.setFromEuler(_footEuler);

  const ankleQuat = _qShinWorld.clone().invert().multiply(_qFootWorld);
  _footEuler.setFromQuaternion(ankleQuat, 'YXZ');
  _footEuler.x = MathUtils.clamp(_footEuler.x, -0.72, 0.58);
  _footEuler.y = MathUtils.clamp(_footEuler.y, -0.24, 0.24);
  _footEuler.z = MathUtils.clamp(_footEuler.z, -0.38, 0.38);
  ankleQuat.setFromEuler(_footEuler);

  return { hipQuat, kneeFlex, ankleQuat };
}

const _dropAnkle = new Vector3();

/**
 * Returns the minimum non-negative world Y drop (0..0.24m) required on the hips so
 * neither planted foot exceeds 99.2% of max leg reach during wide lunges or scissor landings.
 */
export function computeClampedHipDrop(
  rHipSocketWorld: Vector3,
  lHipSocketWorld: Vector3,
  leftTarget: FootIKTarget,
  rightTarget: FootIKTarget,
  dims?: Partial<LegIKDimensions>
): number {
  const L1 = dims?.thighLen ?? LEG_IK.THIGH_LEN;
  const L2 = dims?.shinLen ?? LEG_IK.SHIN_LEN;
  const ankleSoleY = dims?.ankleSoleY ?? LEG_IK.ANKLE_SOLE_Y;
  const safeMax = (dims?.maxReach ?? (L1 + L2) * 0.985) * 0.992;

  let requiredDrop = 0;
  const pairs: [Vector3, FootIKTarget][] = [
    [lHipSocketWorld, leftTarget],
    [rHipSocketWorld, rightTarget],
  ];

  for (let i = 0; i < pairs.length; i++) {
    const hip = pairs[i][0];
    const tgt = pairs[i][1];
    _dropAnkle.set(tgt.worldPos.x, tgt.worldPos.y + ankleSoleY, tgt.worldPos.z);
    const dx = hip.x - _dropAnkle.x;
    const dz = hip.z - _dropAnkle.z;
    const horizSq = dx * dx + dz * dz;
    const dy = hip.y - _dropAnkle.y;
    const distSq = horizSq + dy * dy;
    if (distSq > safeMax * safeMax) {
      const allowedDy = Math.sqrt(Math.max(0.04, safeMax * safeMax - horizSq));
      const drop = dy - allowedDy;
      if (drop > requiredDrop) {
        requiredDrop = drop;
      }
    }
  }

  return MathUtils.clamp(requiredDrop, 0, 0.24);
}
