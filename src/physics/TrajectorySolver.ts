import { Vector3 } from 'three';
import {
  SHOT_PROFILES,
  SHUTTLE,
  type ShotType,
  type TimingQuality,
  getNetHeightAtX,
} from '../config/constants.ts';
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

export interface SolvedShot {
  velocity: Vector3;
  speedMs: number;
  speedKmh: number;
  apexY: number;
  netClearance: number;
  predictedLanding: Vector3;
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
  isJumpSmash = false
): SolvedShot {
  const profile = SHOT_PROFILES[shotType];
  const mod = getTimingModifiers(quality, shotType);

  // Subtle deterministic-safe variance for imperfect timing
  const adjustedTarget = targetPos.clone();
  if (quality !== 'perfect') {
    adjustedTarget.x += (Math.random() - 0.5) * 2 * mod.spreadX;
    adjustedTarget.z += (Math.random() - 0.5) * mod.spreadZ;
  }

  const dx = adjustedTarget.x - startPos.x;
  const dz = adjustedTarget.z - startPos.z;
  const targetRange = Math.max(0.4, Math.hypot(dx, dz));
  const dirX = dx / targetRange;
  const dirZ = dz / targetRange;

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
      // For smash, scale speed with contact height (high jump smash launches faster & steeper!)
      const heightBonus = Math.max(-5, Math.min(10, (startPos.y - 2.15) * 8));
      const baseSpeed = ((isJumpSmash ? 92 : 82) + heightBonus) * mod.speedScale;
      bestSpeed = Math.min(106, Math.max(66, baseSpeed));

      let eLow = (-20 * Math.PI) / 180;
      let eHigh = (14 * Math.PI) / 180;
      for (let i = 0; i < 12; i++) {
        const mid = 0.5 * (eLow + eHigh);
        const r = simulateRollout(startPos, dirX, dirZ, bestSpeed, mid);
        const reqNet = r.crossedNet ? getNetHeightAtX(r.netX) + profile.netMargin : -99;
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
      if (bestRes.crossedNet && bestRes.netY < getNetHeightAtX(bestRes.netX) + 0.08) {
        bestElev += (2.5 * Math.PI) / 180;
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

  // Apply gentle power variance for non-perfect timing on non-smash shots
  if (shotType !== 'smash' && quality !== 'perfect') {
    const variedSpeed = bestSpeed * (0.985 + 0.015 * mod.speedScale);
    bestSpeed = variedSpeed;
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
  };
}
