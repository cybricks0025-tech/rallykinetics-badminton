import type { RigAppearancePalette } from '../character/RigAdapter.ts';

export type PlayerArchetypeId = 'power_attacker' | 'defensive_rally' | 'net_speed';

export interface PlayerArchetypeRatings {
  power: number;
  speed: number;
  stamina: number;
  sweetSpot: number;
}

export interface PlayerArchetypeSpec {
  id: PlayerArchetypeId;
  label: string;
  shortLabel: string;
  tagline: string;
  description: string;
  speedScale: number;
  accelScale: number;
  lungeSpeedScale: number;
  staminaDrainScale: number;
  sweetSpotWindowScale: number;
  sweetSpotRadiusScale: number;
  smashPowerScale: number;
  ratings: PlayerArchetypeRatings;
  appearance: RigAppearancePalette;
}

export const PLAYER_ARCHETYPES: Record<PlayerArchetypeId, PlayerArchetypeSpec> = {
  power_attacker: {
    id: 'power_attacker',
    label: '重砲攻擊型',
    shortLabel: '重砲',
    tagline: '超寬殺球甜區 · 極致重扣',
    description: '後場重殺速度與甜區容錯最強，連續跑動耗體較高',
    speedScale: 0.96,
    accelScale: 0.95,
    lungeSpeedScale: 0.98,
    staminaDrainScale: 1.14,
    sweetSpotWindowScale: 1.24,
    sweetSpotRadiusScale: 1.18,
    smashPowerScale: 1.07,
    ratings: {
      power: 96,
      speed: 78,
      stamina: 72,
      sweetSpot: 95,
    },
    appearance: {
      frameColor: '#dc2626',
      tipColor: '#facc15',
      gripColor: '#18181b',
      bandColor: '#dc2626',
      jerseyTop: '#991b1b',
      jerseyMid: '#dc2626',
      jerseyAccent: '#facc15',
      shoeColor: '#ef4444',
    },
  },
  defensive_rally: {
    id: 'defensive_rally',
    label: '防守拉吊型',
    shortLabel: '拉吊',
    tagline: '超強體力續航 · 穩健均衡',
    description: '耐久度最高且移動平穩，適合長多拍拉吊消耗戰',
    speedScale: 1.03,
    accelScale: 1.04,
    lungeSpeedScale: 1.04,
    staminaDrainScale: 0.76,
    sweetSpotWindowScale: 1.02,
    sweetSpotRadiusScale: 1.06,
    smashPowerScale: 0.97,
    ratings: {
      power: 80,
      speed: 86,
      stamina: 96,
      sweetSpot: 84,
    },
    appearance: {
      frameColor: '#0284c7',
      tipColor: '#38bdf8',
      gripColor: '#0f172a',
      bandColor: '#0ea5e9',
      jerseyTop: '#1e3a8a',
      jerseyMid: '#2563eb',
      jerseyAccent: '#38bdf8',
      shoeColor: '#38bdf8',
    },
  },
  net_speed: {
    id: 'net_speed',
    label: '網前速度型',
    shortLabel: '網速',
    tagline: '極速起動上網 · 精準控球',
    description: '第一步起動與撲救最敏捷，但殺球甜區較嚴格',
    speedScale: 1.09,
    accelScale: 1.24,
    lungeSpeedScale: 1.14,
    staminaDrainScale: 0.96,
    sweetSpotWindowScale: 0.88,
    sweetSpotRadiusScale: 0.90,
    smashPowerScale: 0.95,
    ratings: {
      power: 74,
      speed: 96,
      stamina: 86,
      sweetSpot: 75,
    },
    appearance: {
      frameColor: '#10b981',
      tipColor: '#a7f3d0',
      gripColor: '#f1f5f9',
      bandColor: '#10b981',
      jerseyTop: '#065f46',
      jerseyMid: '#10b981',
      jerseyAccent: '#a7f3d0',
      shoeColor: '#34d399',
    },
  },
};

export const PLAYER_ARCHETYPE_LIST: PlayerArchetypeSpec[] = [
  PLAYER_ARCHETYPES.power_attacker,
  PLAYER_ARCHETYPES.defensive_rally,
  PLAYER_ARCHETYPES.net_speed,
];

export function isValidPlayerArchetype(v: string | null): v is PlayerArchetypeId {
  return v === 'power_attacker' || v === 'defensive_rally' || v === 'net_speed';
}
