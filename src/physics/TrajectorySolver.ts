import { MathUtils, Vector3 } from 'three';
import {
  SHOT_PROFILES,
  SHUTTLE,
  type ShotType,
  type TimingQuality,
  getNetHeightAtX,
} from '../config/constants.ts';
import type { ContactZone } from './RacketContact.ts';
import { rk4Step } from './ShuttlePhysics.ts';

interface RolloutResult {
  landX: number;
  landZ: number;
  range: number;
  flightTime: number;
  apexY: number;
  netY: number;
  crossedNet: boolean;
  netX: number;
}

export interface ShotRealismContext {
  /** Incoming shuttle speed at contact (km/h); fast smashes/drives increase error pressure */
  incomingSpeedKmh?: number;
  /** Player horizontal movement speed at contact (m/s); running fast reduces control */
  playerSpeedMs?: number;
  /** True for backhand overhead strokes (weaker power generation than forehand) */
  isBackhandOverhead?: boolean;
  /** True for diving save (desperate defensive lift with large variance) */
  isDiving?: boolean;
  /** Contact distance from player root in XZ (m) */
  reachDistXZ?: number;
  /** True when overhead forehand smash strikes dead-center in the sweet-spot window */
  isSuperSmash?: boolean;
  /** Signed timing error in seconds (>0 early, 0 = dead-center sweet spot, <0 late) */
  timingOffsetSec?: number;
  /** Physical 3D stringbed contact zone (sweet / off_center / frame) */
  contactZone?: ContactZone;
  /** Normalized horizontal stringbed contact coordinate (-1..+1) */
  contactU?: number;
  /** Normalized vertical stringbed contact coordinate (-1..+1) */
  contactV?: number;
  /** Normalized fatigue pressure [0..1] from stamina depletion (0 = fresh) */
  fatigue01?: number;
  /** Optional player archetype smash velocity multiplier (default 1.0) */
  smashPowerScale?: number;
  /** Deterministic noise in [-1, 1] for tests; falls back to Math.random() * 2 - 1 */
  rngElev?: number;
  rngYaw?: number;
  rngSpeed?: number;
}

export interface SolvedShot {
  velocity: Vector3;
  speedMs: number;
  speedKmh: number;
  apexY: number;
  netClearance: number;
  predictedLanding: Vector3;
  errorReason?: string;
}

function simulateRollout(
  start: Vector3,
  dirXZx: number,
  dirXZz: number,
  speed: number,
  elevRad: number,
  dt = 1 / 120
): RolloutResult {
  const cosE = Math.cos(elevRad);
  const sinE = Math.sin(elevRad);
  const pos = { x: start.x, y: start.y, z: start.z };
  const vel = {
    x: dirXZx * speed * cosE,
    y: speed * sinE,
    z: dirXZz * speed * cosE,
  };
  const prev = { x: pos.x, y: pos.y, z: pos.z };

  let t = 0;
  let apexY = pos.y;
  let crossedNet = false;
  let netY = 99;
  let netX = pos.x;

  while (t < 3.6) {
    prev.x = pos.x;
    prev.y = pos.y;
    prev.z = pos.z;
    rk4Step(pos, vel, dt);
    t += dt;

    if (pos.y > apexY) apexY = pos.y;

    if (!crossedNet && ((prev.z > 0 && pos.z <= 0) || (prev.z < 0 && pos.z >= 0))) {
      const dz = pos.z - prev.z;
      const f = Math.abs(dz) > 1e-6 ? -prev.z / dz : 0.5;
      netX = prev.x + (pos.x - prev.x) * f;
      netY = prev.y + (pos.y - prev.y) * f;
      crossedNet = true;
    }

    if (pos.y <= SHUTTLE.FLOOR_RADIUS && t > 0.02) {
      const dy = prev.y - pos.y;
      const f = dy > 1e-6 ? (prev.y - SHUTTLE.FLOOR_RADIUS) / dy : 1;
      const landX = prev.x + (pos.x - prev.x) * f;
      const landZ = prev.z + (pos.z - prev.z) * f;
      const range = Math.hypot(landX - start.x, landZ - start.z);
      return {
        landX,
        landZ,
        range,
        flightTime: t - dt * (1 - f),
        apexY,
        netY,
        crossedNet,
        netX,
      };
    }
  }

  return {
    landX: pos.x,
    landZ: pos.z,
    range: Math.hypot(pos.x - start.x, pos.z - start.z),
    flightTime: t,
    apexY,
    netY,
    crossedNet,
    netX,
  };
}

function getTimingModifiers(quality: TimingQuality, shotType: ShotType): {
  speedScale: number;
  spreadX: number;
  spreadZ: number;
} {
  switch (quality) {
    case 'perfect':
      return { speedScale: 1.0, spreadX: 0, spreadZ: 0 };
    case 'early':
      return {
        speedScale: shotType === 'smash' ? 0.92 : 0.96,
        spreadX: 0.22,
        spreadZ: 0.28,
      };
    case 'late':
      return {
        speedScale: shotType === 'smash' ? 0.87 : 0.93,
        spreadX: 0.28,
        spreadZ: -0.35,
      };
    case 'stretch':
      return {
        speedScale: 0.82,
        spreadX: 0.42,
        spreadZ: shotType === 'net' ? 0.25 : -0.55,
      };
  }
}

export function solveShotVelocity(
  startPos: Vector3,
  targetPos: Vector3,
  shotType: ShotType,
  quality: TimingQuality = 'perfect',
  isJumpSmash = false,
  realism?: ShotRealismContext
): SolvedShot {
  const profile = SHOT_PROFILES[shotType];
  const mod = getTimingModifiers(quality, shotType);

  const adjustedTarget = targetPos.clone();
  const dx = adjustedTarget.x - startPos.x;
  const dz = adjustedTarget.z - startPos.z;
  const targetRange = Math.max(0.4, Math.hypot(dx, dz));
  let dirX = dx / targetRange;
  let dirZ = dz / targetRange;

  // Target elevation angle choice tailored for authentic badminton aerodynamics
  let elevDeg: number;
  if (shotType === 'clear') {
    elevDeg = 52;
  } else if (shotType === 'lift') {
    elevDeg = 61;
  } else if (shotType === 'net') {
    // Compute minimal arc that clears net cleanly from low forecourt contact
    const distToNet = Math.max(0.25, Math.abs(startPos.z));
    const netXEst = startPos.x + dirX * Math.min(distToNet, targetRange);
    const neededY = getNetHeightAtX(netXEst) + profile.netMargin;
    const rise = Math.max(0.05, neededY - startPos.y);
    elevDeg = Math.min(
      profile.preferredElevDegMax,
      Math.max(profile.preferredElevDegMin, (Math.atan2(rise * 1.55, distToNet) * 180) / Math.PI)
    );
  } else if (shotType === 'smash') {
    // Steep downward smash clearing the net tape with crisp margin
    const distToNet = Math.max(0.4, Math.abs(startPos.z));
    const netXEst = startPos.x + dirX * Math.min(distToNet, targetRange);
    const minNetY = getNetHeightAtX(netXEst) + profile.netMargin;
    const directAngle = (Math.atan2(-startPos.y + 0.05, targetRange) * 180) / Math.PI;
    const netSafeAngle = (Math.atan2(minNetY - startPos.y + 0.08, distToNet) * 180) / Math.PI;
    elevDeg = Math.max(
      profile.preferredElevDegMin,
      Math.min(profile.preferredElevDegMax, Math.max(directAngle, netSafeAngle))
    );
  } else if (shotType === 'drop') {
    const distToNet = Math.max(0.4, Math.abs(startPos.z));
    const netXEst = startPos.x + dirX * Math.min(distToNet, targetRange);
    const minNetY = getNetHeightAtX(netXEst) + profile.netMargin;
    const netAngle = (Math.atan2(minNetY - startPos.y + 0.14, distToNet) * 180) / Math.PI;
    elevDeg = Math.max(profile.preferredElevDegMin, Math.min(profile.preferredElevDegMax, netAngle + 3.5));
  } else {
    // Drive
    const distToNet = Math.max(0.4, Math.abs(startPos.z));
    const netXEst = startPos.x + dirX * Math.min(distToNet, targetRange);
    const minNetY = getNetHeightAtX(netXEst) + profile.netMargin;
    const netAngle = (Math.atan2(minNetY - startPos.y + 0.05, distToNet) * 180) / Math.PI;
    elevDeg = Math.max(profile.preferredElevDegMin, Math.min(profile.preferredElevDegMax, netAngle + 2.5));
  }

  let bestSpeed = (profile.minSpeedMs + profile.maxSpeedMs) * 0.5;
  let bestElev = (elevDeg * Math.PI) / 180;
  let bestRes = simulateRollout(startPos, dirX, dirZ, bestSpeed, bestElev);

  // Outer loop raises elevation slightly if net is clipped; inner loop solves exact range via bisection
  for (let outer = 0; outer < 6; outer++) {
    let low = profile.minSpeedMs * (shotType === 'smash' ? 0.72 : 0.65);
    let high = profile.maxSpeedMs * (isJumpSmash && shotType === 'smash' ? 1.12 : 1.35);

    if (shotType === 'smash') {
      const isSuper = Boolean(realism?.isSuperSmash);
      const pScale = realism?.smashPowerScale ?? 1.0;
      // Super Smash launches into authentic BWF peak velocity (367–414 km/h) with razor-tight net margin
      const heightBonus = isSuper
        ? Math.max(0, Math.min(13, (startPos.y - 2.15) * 14))
        : Math.max(-5, Math.min(10, (startPos.y - 2.15) * 8));
      const baseSpeed = (isSuper
        ? 102 + heightBonus
        : ((isJumpSmash ? 92 : 82) + heightBonus) * mod.speedScale) * pScale;
      const maxCap = isSuper ? Math.min(122, 115 * pScale) : Math.min(112, 106 * pScale);
      bestSpeed = Math.min(maxCap, Math.max(64, baseSpeed));
      const smashNetMargin = isSuper ? 0.065 : profile.netMargin;

      let eLow = (-20 * Math.PI) / 180;
      let eHigh = (14 * Math.PI) / 180;
      for (let i = 0; i < 12; i++) {
        const mid = 0.5 * (eLow + eHigh);
        const r = simulateRollout(startPos, dirX, dirZ, bestSpeed, mid);
        const reqNet = r.crossedNet ? getNetHeightAtX(r.netX) + smashNetMargin : -99;
        if (r.crossedNet && r.netY < reqNet) {
          eLow = mid;
        } else if (r.range < targetRange) {
          eLow = mid;
        } else {
          eHigh = mid;
        }
        bestElev = mid;
        bestRes = r;
      }
      // Ensure net clearance is respected on final smash
      if (bestRes.crossedNet && bestRes.netY < getNetHeightAtX(bestRes.netX) + (isSuper ? 0.055 : 0.08)) {
        bestElev += ((isSuper ? 1.6 : 2.5) * Math.PI) / 180;
        bestRes = simulateRollout(startPos, dirX, dirZ, bestSpeed, bestElev);
      }
      break;
    }

    // Bisection on launch speed for clear, lift, drop, net, drive
    for (let iter = 0; iter < 12; iter++) {
      const mid = 0.5 * (low + high);
      const r = simulateRollout(startPos, dirX, dirZ, mid, bestElev);
      if (r.range < targetRange) {
        low = mid;
      } else {
        high = mid;
      }
      bestSpeed = mid;
      bestRes = r;
    }

    const reqNet = bestRes.crossedNet ? getNetHeightAtX(bestRes.netX) + profile.netMargin : -99;
    if (!bestRes.crossedNet || bestRes.netY >= reqNet) {
      break;
    }
    // Lift elevation slightly to clear the net cleanly and re-solve range
    bestElev += (5.0 * Math.PI) / 180;
  }

  // Physical post-solve launch-vector perturbation driven by timing, contact height, incoming speed & footwork momentum
  const isSuperSmash = shotType === 'smash' && Boolean(realism?.isSuperSmash);
  const incomingPressure = MathUtils.clamp(((realism?.incomingSpeedKmh ?? 0) - 115) / 185, 0, 1);
  const momentumPressure = MathUtils.clamp(((realism?.playerSpeedMs ?? 0) - 2.3) / 3.2, 0, 1);
  const timingOffsetSec = realism?.timingOffsetSec ?? 0;
  const timingSeverity =
    realism?.timingOffsetSec !== undefined && quality !== 'perfect'
      ? MathUtils.clamp(Math.abs(timingOffsetSec) / 0.16, 0, 0.45)
      : 0;
  const fatiguePressure = MathUtils.clamp(realism?.fatigue01 ?? 0, 0, 1);
  const qualitySeverity =
    quality === 'perfect' ? 0 : quality === 'early' ? 0.42 : quality === 'late' ? 0.62 : 0.92;
  const stress = isSuperSmash
    ? 0
    : MathUtils.clamp(
        qualitySeverity +
          timingSeverity +
          (realism?.isDiving ? 0.18 : 0) +
          incomingPressure * 0.42 +
          momentumPressure * 0.28 +
          fatiguePressure * 0.28,
        0,
        1.45
      );

  let errorReason: string | undefined = undefined;
  const isCleanDeterministicPerfect = (quality === 'perfect' && !realism) || isSuperSmash;

  const hasContactPenalty =
    !isSuperSmash && (realism?.contactZone === 'frame' || realism?.contactZone === 'off_center');

  if (
    !isCleanDeterministicPerfect &&
    (stress > 0.08 ||
      hasContactPenalty ||
      (realism?.isBackhandOverhead && (shotType === 'clear' || shotType === 'lift')))
  ) {
    const rE = realism?.rngElev ?? (Math.random() * 2 - 1);
    const rY = realism?.rngYaw ?? (Math.random() * 2 - 1);
    const rS = realism?.rngSpeed ?? (Math.random() * 2 - 1);

    let dElevDeg = 0;
    let dYawDeg = 0;
    let speedMul = 1.0;

    if (shotType === 'smash') {
      const lowContact = MathUtils.clamp((2.08 - startPos.y) / 0.55, 0, 1);
      if (lowContact > 0.15 || quality === 'late' || quality === 'stretch') {
        const lateClipBias = timingOffsetSec < -0.05 ? Math.min(2.6, Math.abs(timingOffsetSec) * 18) : 0;
        dElevDeg = -lowContact * 3.4 + (quality === 'late' ? -1.8 : 0) - lateClipBias + rE * (2.6 * stress);
        dYawDeg = rY * (3.2 * stress);
        speedMul = 1 - stress * 0.14 - lowContact * 0.10 + rS * 0.04;
        errorReason =
          lowContact > 0.3
            ? '擊球點偏低 · 難壓角度'
            : quality === 'late'
              ? '擊球偏晚 · 下壓失準'
              : '勉強重殺 · 拍面偏移';
      } else if (quality === 'early') {
        const earlyLiftBias = timingOffsetSec > 0.06 ? Math.min(2.4, timingOffsetSec * 14) : 0;
        dElevDeg = 1.4 + earlyLiftBias + rE * 2.2;
        dYawDeg = rY * 2.4;
        speedMul = 0.97 + rS * 0.05;
        errorReason = '迎球搶早 · 殺球易偏長';
      } else if (stress > 0.2) {
        dElevDeg = rE * (1.8 * stress);
        dYawDeg = rY * (2.2 * stress);
        speedMul = 1 - stress * 0.06 + rS * 0.03;
      }
    } else if (shotType === 'net') {
      const lowNet = MathUtils.clamp((1.05 - startPos.y) / 0.55, 0, 1);
      if (stress > 0.08) {
        dElevDeg = (quality === 'stretch' ? -2.2 : 0) - lowNet * 2.0 + rE * (5.8 * stress + lowNet * 3.5);
        speedMul = 1 - (quality === 'stretch' ? 0.10 : 0) + rS * (0.14 * stress + lowNet * 0.08);
        dYawDeg = rY * (4.5 * stress);
        errorReason =
          lowNet > 0.35
            ? '低點放網 · 過網容錯極低'
            : momentumPressure > 0.45
              ? '急跑上網 · 手感失穩'
              : '網前微控偏差';
      }
    } else if (shotType === 'drop') {
      const lateClipBias = timingOffsetSec < -0.05 ? Math.min(2.2, Math.abs(timingOffsetSec) * 16) : 0;
      dElevDeg = (quality === 'late' || quality === 'stretch' ? -1.4 : 0) - lateClipBias + rE * (3.4 * stress);
      speedMul = 1 - stress * 0.10 + rS * (0.10 * stress);
      dYawDeg = rY * (3.6 * stress);
      errorReason = quality === 'stretch' ? '勉強切球 · 切面不穩' : '切球控力偏差';
    } else if (shotType === 'drive') {
      const lowDrive = MathUtils.clamp((1.42 - startPos.y) / 0.5, 0, 1);
      const lateClipBias = timingOffsetSec < -0.05 ? Math.min(2.4, Math.abs(timingOffsetSec) * 16) : 0;
      dElevDeg = -lowDrive * 2.2 + (quality === 'late' ? -1.2 : 0) - lateClipBias + rE * (3.4 * stress + lowDrive * 2.0);
      dYawDeg = rY * (4.8 * stress);
      speedMul = 1 - stress * 0.08 + rS * (0.09 * stress);
      errorReason =
        incomingPressure > 0.5
          ? '強行反抽快球 · 拍面受壓'
          : lowDrive > 0.3
            ? '低位平抽 · 易掛網'
            : '平抽節奏偏急';
    } else {
      // clear / lift
      const bhPenalty = realism?.isBackhandOverhead ? (quality === 'perfect' ? 0.06 : 0.12) : 0;
      if (quality === 'stretch' || quality === 'late' || realism?.isDiving) {
        speedMul = 1 - stress * 0.16 - bhPenalty + rS * 0.05;
        dElevDeg = rE * (3.2 * stress);
        dYawDeg = rY * (4.2 * stress);
        errorReason = realism?.isDiving
          ? '魚躍救球 · 回球偏短'
          : realism?.isBackhandOverhead
            ? '反手被動高遠 · 深度不足'
            : '被動回球 · 球質偏短';
      } else if (quality === 'early') {
        // Rushed early swing with forward momentum flattens the clear arc and adds speed -> real long OUT risk!
        const earlyFlatBias = timingOffsetSec > 0.06 ? Math.min(2.2, timingOffsetSec * 12) : 0;
        speedMul = 1.09 + momentumPressure * 0.11 - bhPenalty + rS * 0.08;
        dElevDeg = -3.8 * (0.4 + momentumPressure * 0.6) - earlyFlatBias + rE * (1.8 * stress);
        dYawDeg = rY * (3.2 * stress);
        errorReason = '擊球偏早 · 出拍過長風險';
      } else if (bhPenalty > 0) {
        speedMul = 1 - bhPenalty;
        dYawDeg = rY * 1.6;
        errorReason = '反手高遠 · 發力受限';
      } else if (stress > 0.18) {
        speedMul = 1 - stress * 0.07 + rS * 0.04;
        dElevDeg = rE * (2.0 * stress);
        dYawDeg = rY * (2.8 * stress);
        errorReason = incomingPressure > 0.5 ? '高速來球壓迫 · 控球偏散' : '跑動擊球 · 穩定度下降';
      }
    }

    if (fatiguePressure > 0.05) {
      speedMul *= 1 - fatiguePressure * 0.06;
    }

    // Physical stringbed / carbon-rim contact deflection (frame shank & off-center torque)
    if (realism?.contactZone === 'frame') {
      const uSign = (realism.contactU ?? 0) >= 0 ? 1 : -1;
      const uMag = Math.min(1.1, Math.abs(realism.contactU ?? 0.9));
      const vVal = MathUtils.clamp(realism.contactV ?? 0, -1.1, 1.1);
      speedMul *= MathUtils.clamp(0.62 - 0.08 * Math.abs(rS), 0.48, 0.70);
      dYawDeg += uSign * (13.5 + 7.5 * uMag + rY * 4.5);
      dElevDeg += vVal * 13.0 + rE * 7.5;
      errorReason = '拍框擦框 · 球路失控側偏';
    } else if (realism?.contactZone === 'off_center') {
      const rhoEst = Math.min(0.95, Math.hypot(realism.contactU ?? 0.6, realism.contactV ?? 0));
      speedMul *= 1 - 0.095 * rhoEst;
      dYawDeg += (realism.contactU ?? 0) * 3.8;
      dElevDeg += (realism.contactV ?? 0) * 2.2;
      if (!errorReason) {
        errorReason = '拍面偏心 · 球質微減';
      }
    }

    const yawRad = (dYawDeg * Math.PI) / 180;
    const cosY = Math.cos(yawRad);
    const sinY = Math.sin(yawRad);
    const newDirX = dirX * cosY - dirZ * sinY;
    const newDirZ = dirX * sinY + dirZ * cosY;
    dirX = newDirX;
    dirZ = newDirZ;

    bestElev = MathUtils.clamp(bestElev + (dElevDeg * Math.PI) / 180, (-28 * Math.PI) / 180, (78 * Math.PI) / 180);
    bestSpeed = MathUtils.clamp(bestSpeed * speedMul, 4.0, 115.0);
    bestRes = simulateRollout(startPos, dirX, dirZ, bestSpeed, bestElev);
  }

  const cosE = Math.cos(bestElev);
  const sinE = Math.sin(bestElev);
  const velocity = new Vector3(
    dirX * bestSpeed * cosE,
    bestSpeed * sinE,
    dirZ * bestSpeed * cosE
  );

  const netClearance = bestRes.crossedNet
    ? bestRes.netY - getNetHeightAtX(bestRes.netX)
    : 0;

  return {
    velocity,
    speedMs: bestSpeed,
    speedKmh: bestSpeed * 3.6,
    apexY: bestRes.apexY,
    netClearance,
    predictedLanding: new Vector3(bestRes.landX, SHUTTLE.FLOOR_RADIUS, bestRes.landZ),
    errorReason,
  };
}
