export type AiStyleId = 'aggressive' | 'defensive' | 'net_control';
export type AiDifficultyId = 'easy' | 'standard' | 'pro';

export interface AiStyleSpec {
  id: AiStyleId;
  label: string;
  shortLabel: string;
  description: string;
  homeZ: number;
  serveWeights: { lift: number; net: number; drive: number };
  midOverheadWeights: { smash: number; drop: number; clear: number };
  rearOverheadWeights: { smash: number; drop: number; clear: number };
  bhDropChance: number;
  forecourtNetChance: number;
  midCourtDriveChance: number;
  jumpSmashBias: number;
  speedMul: number;
  smashReachBonus: number;
  aimAwayBonus: number;
  tacticalFrontBackRead: boolean;
}

export interface AiDifficultySpec {
  id: AiDifficultyId;
  label: string;
  description: string;
  moveSpeed: number;
  reactionDelaySec: number;
  reachScale: number;
  aimAwayChance: number;
  sidelineMargin: number;
  unforcedErrorRate: number;
  jumpSmashAllowed: boolean;
  jumpSmashScale: number;
}

export interface AiProfileConfig {
  style: AiStyleId;
  difficulty: AiDifficultyId;
}

export const AI_STYLES: Record<AiStyleId, AiStyleSpec> = {
  aggressive: {
    id: 'aggressive',
    label: '進攻重扣',
    shortLabel: '進攻',
    description: '積極搶攻中場機會球，偏好陡角殺球與跳殺壓迫',
    homeZ: -3.55,
    serveWeights: { lift: 0.25, net: 0.45, drive: 0.30 },
    midOverheadWeights: { smash: 0.80, drop: 0.14, clear: 0.06 },
    rearOverheadWeights: { smash: 0.46, drop: 0.28, clear: 0.26 },
    bhDropChance: 0.45,
    forecourtNetChance: 0.38,
    midCourtDriveChance: 0.82,
    jumpSmashBias: 0.68,
    speedMul: 1.02,
    smashReachBonus: 0.0,
    aimAwayBonus: 0.04,
    tacticalFrontBackRead: false,
  },
  defensive: {
    id: 'defensive',
    label: '拉吊防守',
    shortLabel: '拉吊',
    description: '守中帶攻、覆蓋範圍大，善用高遠調動與長多拍消耗',
    homeZ: -4.15,
    serveWeights: { lift: 0.68, net: 0.24, drive: 0.08 },
    midOverheadWeights: { smash: 0.34, drop: 0.38, clear: 0.28 },
    rearOverheadWeights: { smash: 0.08, drop: 0.34, clear: 0.58 },
    bhDropChance: 0.28,
    forecourtNetChance: 0.22,
    midCourtDriveChance: 0.52,
    jumpSmashBias: 0.12,
    speedMul: 1.08,
    smashReachBonus: 0.12,
    aimAwayBonus: 0.10,
    tacticalFrontBackRead: true,
  },
  net_control: {
    id: 'net_control',
    label: '網前控球',
    shortLabel: '網控',
    description: '站位靠前、細膩放網與貼網切球，誘導你挑高後再突擊',
    homeZ: -3.30,
    serveWeights: { lift: 0.10, net: 0.68, drive: 0.22 },
    midOverheadWeights: { smash: 0.38, drop: 0.44, clear: 0.18 },
    rearOverheadWeights: { smash: 0.14, drop: 0.56, clear: 0.30 },
    bhDropChance: 0.62,
    forecourtNetChance: 0.74,
    midCourtDriveChance: 0.58,
    jumpSmashBias: 0.24,
    speedMul: 1.00,
    smashReachBonus: 0.03,
    aimAwayBonus: 0.06,
    tacticalFrontBackRead: true,
  },
};

export const AI_DIFFICULTIES: Record<AiDifficultyId, AiDifficultySpec> = {
  easy: {
    id: 'easy',
    label: '簡易',
    description: '反應較慢、失誤率較高，落點偏向安全區域',
    moveSpeed: 3.55,
    reactionDelaySec: 0.21,
    reachScale: 0.86,
    aimAwayChance: 0.38,
    sidelineMargin: 0.82,
    unforcedErrorRate: 0.26,
    jumpSmashAllowed: false,
    jumpSmashScale: 0,
  },
  standard: {
    id: 'standard',
    label: '標準',
    description: '均衡的反應與落點變化，適合日常對打練習',
    moveSpeed: 4.90,
    reactionDelaySec: 0.09,
    reachScale: 1.00,
    aimAwayChance: 0.66,
    sidelineMargin: 0.40,
    unforcedErrorRate: 0.09,
    jumpSmashAllowed: true,
    jumpSmashScale: 0.55,
  },
  pro: {
    id: 'pro',
    label: '職業',
    description: '極速起步與精準壓線調動，幾乎零非受迫失誤',
    moveSpeed: 6.15,
    reactionDelaySec: 0.02,
    reachScale: 1.08,
    aimAwayChance: 0.86,
    sidelineMargin: 0.20,
    unforcedErrorRate: 0.02,
    jumpSmashAllowed: true,
    jumpSmashScale: 1.0,
  },
};

export function pickWeightedShot<T extends string>(
  weights: Record<T, number>,
  roll: number = Math.random()
): T {
  const entries = Object.entries(weights) as [T, number][];
  let total = 0;
  for (const [, w] of entries) {
    if (w > 0) total += w;
  }
  if (total <= 1e-6) {
    return entries[0][0];
  }
  const target = Math.max(0, Math.min(0.999999, roll)) * total;
  let acc = 0;
  for (const [key, w] of entries) {
    if (w <= 0) continue;
    acc += w;
    if (target <= acc) return key;
  }
  return entries[entries.length - 1][0];
}
