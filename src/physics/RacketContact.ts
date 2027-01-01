import { MathUtils, Quaternion, Vector3 } from 'three';
import type { TimingQuality } from '../config/constants.ts';

export type ContactZone = 'sweet' | 'off_center' | 'frame';

export interface RacketPoseSample {
  center: Vector3;
  quat: Quaternion;
}

export interface RacketContactInfo {
  zone: ContactZone;
  /** Normalized horizontal stringbed coordinate (-1..+1 along oval width Z) */
  u: number;
  /** Normalized vertical stringbed coordinate (-1..+1 along oval length Y) */
  v: number;
  /** Normalized elliptical radius hypot(u, v) */
  rho: number;
  /** World-space contact point on the racket plane / shuttle path */
  point: Vector3;
  /** Instantaneous linear speed of the contact point on the racket (m/s) */
  racketSpeedMs: number;
  /** Stringbed face pitch angle relative to horizon (deg, + = tilted upward) */
  faceAngleDeg: number;
  /** Energy transfer factor (1.0 sweet -> 0.76 off-center -> 0.42 frame rim) */
  restitution: number;
  /** True when caught by continuous 3D swept collision prior to scheduled impactU */
  wasSweptHit: boolean;
  /** Normalized interpolation fraction [0..1] between prev & curr frame */
  frac: number;
}

export interface ContactTimingBias {
  timingOffsetSec?: number;
  quality?: TimingQuality;
  reachDistXZ?: number;
  incomingSpeedKmh?: number;
  isSuperSmash?: boolean;
  isBackhandOverhead?: boolean;
  isDiving?: boolean;
  sweetRhoScale?: number;
}

/**
 * Matches RacketBuilder.ts isometric headPoint local frame:
 * +X = stringbed face normal, +Y = 12 o'clock shaft axis, +Z = oval width axis.
 */
export const RACKET_OVAL = {
  HALF_WIDTH: 0.105,
  HALF_LENGTH: 0.135,
  SWEET_RHO: 0.48,
  STRING_MAX_RHO: 0.86,
  FRAME_MAX_RHO: 1.14,
  STRING_PLANE_TOL: 0.028,
  FRAME_PLANE_TOL: 0.032,
} as const;

// Pre-allocated scratch math objects (zero GC per frame)
const _qInterp = new Quaternion();
const _qInv = new Quaternion();
const _cInterp = new Vector3();
const _bInterp = new Vector3();
const _dLocal = new Vector3();
const _rel0 = new Vector3();
const _relDelta = new Vector3();
const _closest = new Vector3();
const _localPt = new Vector3();
const _pPrev = new Vector3();
const _pCurr = new Vector3();
const _normal = new Vector3();

/** Measures world-space linear speed (m/s) of the sweet-spot / upper racket head between two frames. */
export function measureRacketHeadTipSpeed(
  prevCenter: Vector3,
  prevQuat: Quaternion,
  currCenter: Vector3,
  currQuat: Quaternion,
  dt: number
): number {
  _localPt.set(0, RACKET_OVAL.HALF_LENGTH * 0.55, 0);
  _pPrev.copy(_localPt).applyQuaternion(prevQuat).add(prevCenter);
  _pCurr.copy(_localPt).applyQuaternion(currQuat).add(currCenter);
  const safeDt = Math.max(1e-4, dt);
  return MathUtils.clamp(_pCurr.distanceTo(_pPrev) / safeDt, 0, 68);
}

/**
 * Reconciles live swept racket-head speed with real badminton COR energy transfer so the radar
 * always displays authentic impact head speed instead of artificially low hit-stop/IK deltas.
 */
export function computeEffectiveImpactRacketSpeed(
  measuredPeakMs: number,
  launchSpeedKmh: number,
  restitution: number
): number {
  const launchMs = Math.max(0, launchSpeedKmh / 3.6);
  const effCor = 0.68 * MathUtils.clamp(restitution, 0.38, 1.0);
  const corSpeedMs = launchMs / (1 + effCor);
  return MathUtils.clamp(
    Math.min(
      Math.max(measuredPeakMs, corSpeedMs * 0.92),
      Math.max(corSpeedMs * 1.18, 12.0)
    ),
    4.5,
    64.0
  );
}

function computeContactSpeedAndAngle(
  prevRacket: RacketPoseSample,
  currRacket: RacketPoseSample,
  qHit: Quaternion,
  u: number,
  v: number,
  dt: number,
  forwardSignZ: -1 | 1
): { racketSpeedMs: number; faceAngleDeg: number } {
  const rhoRaw = Math.hypot(u, v);
  const scale = rhoRaw > 1.05 ? 1.05 / rhoRaw : 1.0;
  _localPt.set(
    0,
    v * scale * RACKET_OVAL.HALF_LENGTH,
    u * scale * RACKET_OVAL.HALF_WIDTH
  );

  _pPrev.copy(_localPt).applyQuaternion(prevRacket.quat).add(prevRacket.center);
  _pCurr.copy(_localPt).applyQuaternion(currRacket.quat).add(currRacket.center);
  const safeDt = Math.max(1e-4, dt);
  const racketSpeedMs = MathUtils.clamp(_pCurr.distanceTo(_pPrev) / safeDt, 2.0, 62.0);

  _normal.set(1, 0, 0).applyQuaternion(qHit).normalize();
  if (_normal.z * forwardSignZ < 0) {
    _normal.negate();
  }
  const faceAngleDeg = Math.asin(MathUtils.clamp(_normal.y, -1, 1)) * (180 / Math.PI);
  return { racketSpeedMs, faceAngleDeg };
}

function classifyZoneAndRestitution(
  rho: number,
  sweetRhoScale = 1.0
): { zone: ContactZone; restitution: number } {
  const sweetLimit = MathUtils.clamp(RACKET_OVAL.SWEET_RHO * sweetRhoScale, 0.34, 0.66);
  if (rho <= sweetLimit) {
    return {
      zone: 'sweet',
      restitution: MathUtils.clamp(1.0 - 0.24 * rho * rho, 0.76, 1.0),
    };
  }
  if (rho <= RACKET_OVAL.STRING_MAX_RHO) {
    return {
      zone: 'off_center',
      restitution: MathUtils.clamp(1.0 - 0.24 * rho * rho, 0.76, 1.0),
    };
  }
  return {
    zone: 'frame',
    restitution: 0.42,
  };
}

/**
 * Continuous 3D swept elliptical stringbed + carbon rim collision detector.
 * Returns null if the shuttle misses the racket oval during [prev, curr].
 */
export function sweepRacketContact(
  prevRacket: RacketPoseSample,
  currRacket: RacketPoseSample,
  prevBall: Vector3,
  currBall: Vector3,
  dt: number,
  forwardSignZ: -1 | 1 = -1,
  sweetRhoScale = 1.0
): RacketContactInfo | null {
  // Broadphase relative segment sphere rejection (0.21m covers diagonal oval + cork radius)
  _rel0.subVectors(prevBall, prevRacket.center);
  _closest.subVectors(currBall, currRacket.center);
  _relDelta.subVectors(_closest, _rel0);
  const lenSq = _relDelta.lengthSq();
  const tClosest = lenSq > 1e-8 ? MathUtils.clamp(-_rel0.dot(_relDelta) / lenSq, 0, 1) : 0;
  _closest.copy(_rel0).addScaledVector(_relDelta, tClosest);
  if (_closest.lengthSq() > 0.21 * 0.21) {
    return null;
  }

  const ballTravel = prevBall.distanceTo(currBall);
  const headTravel = prevRacket.center.distanceTo(currRacket.center);
  const angleDelta = prevRacket.quat.angleTo(currRacket.quat);
  const substeps = MathUtils.clamp(
    Math.ceil((ballTravel + headTravel + 0.14 * angleDelta) / 0.006),
    2,
    48
  );

  const testAt = (s: number): { hit: boolean; isFrame: boolean; u: number; v: number; rho: number } => {
    _qInterp.copy(prevRacket.quat).slerp(currRacket.quat, s);
    _cInterp.lerpVectors(prevRacket.center, currRacket.center, s);
    _bInterp.lerpVectors(prevBall, currBall, s);
    _qInv.copy(_qInterp).invert();
    _dLocal.subVectors(_bInterp, _cInterp).applyQuaternion(_qInv);

    const planeDist = Math.abs(_dLocal.x);
    const u = _dLocal.z / RACKET_OVAL.HALF_WIDTH;
    const v = _dLocal.y / RACKET_OVAL.HALF_LENGTH;
    const rho = Math.hypot(u, v);

    const isStringHit = rho <= RACKET_OVAL.STRING_MAX_RHO && planeDist <= RACKET_OVAL.STRING_PLANE_TOL;
    const isFrameHit =
      rho > RACKET_OVAL.STRING_MAX_RHO &&
      rho <= RACKET_OVAL.FRAME_MAX_RHO &&
      planeDist <= RACKET_OVAL.FRAME_PLANE_TOL;
    return { hit: isStringHit || isFrameHit, isFrame: isFrameHit, u, v, rho };
  };

  for (let k = 0; k <= substeps; k++) {
    const sHiInit = k / substeps;
    const check = testAt(sHiInit);
    if (!check.hit) continue;

    // 8-iteration binary search to pinpoint exact first-contact fraction
    let lo = Math.max(0, (k - 1) / substeps);
    let hi = sHiInit;
    let best = check;
    if (k > 0) {
      for (let iter = 0; iter < 8; iter++) {
        const mid = 0.5 * (lo + hi);
        const mRes = testAt(mid);
        if (mRes.hit) {
          hi = mid;
          best = mRes;
        } else {
          lo = mid;
        }
      }
    }

    _qInterp.copy(prevRacket.quat).slerp(currRacket.quat, hi);
    _bInterp.lerpVectors(prevBall, currBall, hi);
    const { racketSpeedMs, faceAngleDeg } = computeContactSpeedAndAngle(
      prevRacket,
      currRacket,
      _qInterp,
      best.u,
      best.v,
      dt,
      forwardSignZ
    );
    const sweetLimit = MathUtils.clamp(RACKET_OVAL.SWEET_RHO * sweetRhoScale, 0.34, 0.66);
    const zone: ContactZone = best.isFrame
      ? 'frame'
      : best.rho <= sweetLimit
        ? 'sweet'
        : 'off_center';
    const restitution =
      zone === 'frame'
        ? 0.42
        : MathUtils.clamp(1.0 - 0.24 * best.rho * best.rho, 0.76, 1.0);

    return {
      zone,
      u: MathUtils.clamp(best.u, -1.08, 1.08),
      v: MathUtils.clamp(best.v, -1.08, 1.08),
      rho: Math.min(1.08, best.rho),
      point: _bInterp.clone(),
      racketSpeedMs,
      faceAngleDeg,
      restitution,
      wasSweptHit: true,
      frac: hi,
    };
  }

  return null;
}

/**
 * Evaluates closest approach across [prev, curr] on scheduled impact frames and
 * applies physically grounded timing/stretch drift for sweet, off-center, and frame hits.
 */
export function evaluateClosestRacketContact(
  prevRacket: RacketPoseSample,
  currRacket: RacketPoseSample,
  prevBall: Vector3,
  currBall: Vector3,
  dt: number,
  forwardSignZ: -1 | 1 = -1,
  bias?: ContactTimingBias
): RacketContactInfo {
  const STEPS = 16;
  let bestS = 1;
  let bestDistSq = Infinity;
  let rawU = 0;
  let rawV = 0;
  let rawPlaneDist = 0;

  for (let k = 0; k <= STEPS; k++) {
    const s = k / STEPS;
    _qInterp.copy(prevRacket.quat).slerp(currRacket.quat, s);
    _cInterp.lerpVectors(prevRacket.center, currRacket.center, s);
    _bInterp.lerpVectors(prevBall, currBall, s);
    _qInv.copy(_qInterp).invert();
    _dLocal.subVectors(_bInterp, _cInterp).applyQuaternion(_qInv);

    const distSq = _dLocal.lengthSq();
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestS = s;
      rawPlaneDist = Math.abs(_dLocal.x);
      rawU = _dLocal.z / RACKET_OVAL.HALF_WIDTH;
      rawV = _dLocal.y / RACKET_OVAL.HALF_LENGTH;
    }
  }

  _qInterp.copy(prevRacket.quat).slerp(currRacket.quat, bestS);
  _bInterp.lerpVectors(prevBall, currBall, bestS);

  let u = MathUtils.clamp(rawU, -1.08, 1.08);
  let v = MathUtils.clamp(rawV, -1.08, 1.08);
  let rho = Math.hypot(u, v);

  if (bias?.isSuperSmash) {
    if (rho > 0.24) {
      const s = 0.24 / rho;
      u *= s;
      v *= s;
      rho = 0.24;
    }
    const { racketSpeedMs, faceAngleDeg } = computeContactSpeedAndAngle(
      prevRacket,
      currRacket,
      _qInterp,
      u,
      v,
      dt,
      forwardSignZ
    );
    return {
      zone: 'sweet',
      u,
      v,
      rho,
      point: _bInterp.clone(),
      racketSpeedMs,
      faceAngleDeg,
      restitution: 1.0,
      wasSweptHit: false,
      frac: bestS,
    };
  }

  const quality = bias?.quality ?? 'perfect';
  const timingOffsetSec = bias?.timingOffsetSec ?? 0;

  // Cap raw IK residual drift gently for crisp centered shots inside sweet-spot window
  if (quality === 'perfect' && Math.abs(timingOffsetSec) <= 0.068 && !bias?.isDiving) {
    if (rawPlaneDist < 0.14 && rho > 0.45) {
      const s = 0.45 / rho;
      u *= s;
      v *= s;
    }
  } else {
    // Timing error drifts vertically along the swing arc
    if (quality !== 'perfect' || Math.abs(timingOffsetSec) > 0.07) {
      v += MathUtils.clamp(timingOffsetSec * 4.2, -0.58, 0.58);
    }
    // Stretch / dive / high-speed incoming smash pushes contact outward toward the carbon rim
    let stretchFactor = bias?.isDiving
      ? 0.78
      : quality === 'stretch'
        ? 0.62
        : quality === 'late'
          ? 0.34
          : quality === 'early'
            ? 0.22
            : 0;
    if ((bias?.incomingSpeedKmh ?? 0) > 210 && stretchFactor > 0) {
      stretchFactor += 0.18;
    }
    const uSign = u >= 0 ? 1 : -1;
    u += uSign * stretchFactor * 0.52;
  }

  rho = Math.hypot(u, v);
  if (rho > 1.08) {
    const s = 1.08 / rho;
    u *= s;
    v *= s;
    rho = 1.08;
  }

  const { racketSpeedMs, faceAngleDeg } = computeContactSpeedAndAngle(
    prevRacket,
    currRacket,
    _qInterp,
    u,
    v,
    dt,
    forwardSignZ
  );
  const { zone, restitution } = classifyZoneAndRestitution(rho, bias?.sweetRhoScale ?? 1.0);

  return {
    zone,
    u,
    v,
    rho,
    point: _bInterp.clone(),
    racketSpeedMs,
    faceAngleDeg,
    restitution,
    wasSweptHit: false,
    frac: bestS,
  };
}
