export const COURT = {
  LENGTH: 13.4,
  HALF_LENGTH: 6.7,
  DOUBLES_WIDTH: 6.1,
  HALF_DOUBLES_WIDTH: 3.05,
  SINGLES_WIDTH: 5.18,
  HALF_SINGLES_WIDTH: 2.59,
  SHORT_SERVICE_LINE: 1.98,
  DOUBLES_LONG_SERVICE_LINE: 5.94,
  LINE_WIDTH: 0.04,
  MAT_LENGTH: 15.6,
  MAT_WIDTH: 8.4,
  NET_POST_X: 3.05,
  NET_POST_HEIGHT: 1.55,
  NET_CENTER_HEIGHT: 1.524,
  NET_DEPTH: 0.76,
  NET_TAPE_HEIGHT: 0.075,
} as const;

export function getNetHeightAtX(x: number): number {
  const ratio = Math.min(1, Math.abs(x) / COURT.NET_POST_X);
  return COURT.NET_CENTER_HEIGHT + (COURT.NET_POST_HEIGHT - COURT.NET_CENTER_HEIGHT) * ratio * ratio;
}

export const SHUTTLE = {
  MASS: 0.005, // kg (5.0 g standard tournament feather shuttle)
  GRAVITY: 9.81, // m/s^2
  TERMINAL_VELOCITY: 6.75, // m/s (realistic BWF feather shuttle Vt ≈ 6.5–7.0 m/s)
  DRAG_K: 9.81 / (6.75 * 6.75), // ≈ 0.2153 /m, a = -g - k*|v|*v
  SUBSTEP: 1 / 240,
  FLOOR_RADIUS: 0.025,
  FLIP_DURATION: 0.048, // post-impact cork turnaround duration (s)
  SPIN_RATE_RAD: 18, // axial rotation rad/s around shuttle flight axis
} as const;

export const PLAYER = {
  HEIGHT: 1.78,
  BASE_SPEED: 4.35, // m/s (authentic court speed matching human cadence)
  LUNGE_SPEED: 6.15, // m/s (explosive split-step & lunge burst)
  ACCEL: 20.0,
  DECEL: 18.0,
  SPLIT_STEP_DURATION: 0.22,
  SPLIT_STEP_BOOST_WINDOW: 0.45,
  REACH_RADIUS: 1.18,
  OVERHEAD_REACH_Y: 2.95,
  BOUNDS_X: 3.45,
  BOUNDS_Z_MIN: 0.42,
  BOUNDS_Z_MAX: 7.25,
  READY_HOME_X: 0,
  READY_HOME_Z: 4.35,
} as const;

export type ShotType = 'clear' | 'smash' | 'drop' | 'net' | 'drive' | 'lift';

export type TimingQuality = 'perfect' | 'early' | 'late' | 'stretch';

export interface ShotProfile {
  label: string;
  minApexY: number;
  maxApexY: number;
  netMargin: number; // clearance over net tape (m)
  minSpeedMs: number;
  maxSpeedMs: number;
  preferredElevDegMin: number;
  preferredElevDegMax: number;
}

export const SHOT_PROFILES: Record<ShotType, ShotProfile> = {
  clear: {
    label: '高遠球',
    minApexY: 6.8,
    maxApexY: 9.0,
    netMargin: 1.8,
    minSpeedMs: 46,
    maxSpeedMs: 74,
    preferredElevDegMin: 44,
    preferredElevDegMax: 60,
  },
  smash: {
    label: '殺球',
    minApexY: 1.5,
    maxApexY: 3.4,
    netMargin: 0.10,
    minSpeedMs: 74,
    maxSpeedMs: 102,
    preferredElevDegMin: -18,
    preferredElevDegMax: 6,
  },
  drop: {
    label: '切球',
    minApexY: 2.4,
    maxApexY: 4.0,
    netMargin: 0.11,
    minSpeedMs: 20,
    maxSpeedMs: 44,
    preferredElevDegMin: 4,
    preferredElevDegMax: 24,
  },
  net: {
    label: '網前小球',
    minApexY: 1.62,
    maxApexY: 1.98,
    netMargin: 0.06,
    minSpeedMs: 5.5,
    maxSpeedMs: 18,
    preferredElevDegMin: 18,
    preferredElevDegMax: 62,
  },
  drive: {
    label: '平抽球',
    minApexY: 1.65,
    maxApexY: 2.25,
    netMargin: 0.13,
    minSpeedMs: 36,
    maxSpeedMs: 58,
    preferredElevDegMin: -4,
    preferredElevDegMax: 16,
  },
  lift: {
    label: '挑球',
    minApexY: 5.5,
    maxApexY: 7.8,
    netMargin: 1.1,
    minSpeedMs: 28,
    maxSpeedMs: 56,
    preferredElevDegMin: 44,
    preferredElevDegMax: 64,
  },
};

export const TIMING_LABELS: Record<TimingQuality, string> = {
  perfect: '甜蜜點完美',
  early: '偏早搶點',
  late: '偏晚被動',
  stretch: '勉強救球',
};

export const SLOW_MO_LEVELS = [1.0, 0.3, 0.15] as const;

export type CameraMode = 'immersive' | 'bwf' | 'biomechanics';

export const CAMERA_MODE_LABELS: Record<CameraMode, string> = {
  immersive: '臨場背後',
  bwf: 'BWF 轉播',
  biomechanics: '握拍/動作特寫',
};

export type DrillMode = 'clear' | 'net' | 'drive' | 'footwork' | 'ai';

export const DRILL_MODE_LABELS: Record<DrillMode, string> = {
  clear: '高遠球多球',
  net: '網前小球多球',
  drive: '平抽快球多球',
  footwork: '米字步隨機',
  ai: 'AI 對打模式',
};
