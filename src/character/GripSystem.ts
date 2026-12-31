import { Euler, MathUtils } from 'three';

export type GripType = 'relaxed_ready' | 'forehand_v' | 'backhand_thumb' | 'panhandle_kill';

export interface GripInfo {
  id: GripType;
  label: string;
  shortLabel: string;
  description: string;
  cssClass: string;
  /** Rotation of racket handle inside the palm (Y rotates the octagonal handle bevels!) */
  racketLocalEuler: [number, number, number];
  /** Thumb proximal & distal angles so thumb forms V or presses wide gold bevel */
  thumbBaseRot: [number, number, number];
  thumbTipRot: [number, number, number];
  /** Index finger curl (lower = trigger finger extended slightly forward) */
  indexCurl: number;
  /** Base curl of middle/ring/pinky fingers (squeeze tightens this at impact) */
  lowerFingersCurl: number;
}

export const GRIP_LIBRARY: Record<GripType, GripInfo> = {
  relaxed_ready: {
    id: 'relaxed_ready',
    label: '放鬆待機握拍',
    shortLabel: '待機',
    description: '中性稜面待機，掌心保留空隙、虎口放鬆，隨時依來球滾動八角柄切換正反手',
    cssClass: 'grip-ready',
    racketLocalEuler: [0.0, 0.14, 0.0],
    thumbBaseRot: [0.24, -0.25, -0.28],
    thumbTipRot: [0.18, 0, 0],
    indexCurl: 0.72,
    lowerFingersCurl: 0.85,
  },
  forehand_v: {
    id: 'forehand_v',
    label: '正手握拍 (V字虎口·內旋)',
    shortLabel: '正手 V 字',
    description: '如握手般握住八角柄，虎口對準綠色窄稜；拍框窄邊朝前，靠前臂內旋把拍面甩正擊球',
    cssClass: 'grip-forehand_v',
    racketLocalEuler: [0.0, 0.0, 0.0],
    thumbBaseRot: [0.32, -0.45, -0.35],
    thumbTipRot: [0.24, 0, 0],
    indexCurl: 0.52, // distinct trigger-finger spacing!
    lowerFingersCurl: 0.82,
  },
  backhand_thumb: {
    id: 'backhand_thumb',
    label: '反手握拍 (拇指頂寬面·外旋)',
    shortLabel: '反手拇指',
    description: '八角柄轉約 45°，金色寬面轉至拇指正下方，指腹平貼頂拍搭配前臂外旋推出',
    cssClass: 'grip-backhand_thumb',
    racketLocalEuler: [0.0, -0.78, 0.0],
    thumbBaseRot: [-0.12, 0.08, -0.14], // thumb flattened straight up along wide gold bevel
    thumbTipRot: [-0.06, 0, 0],
    indexCurl: 0.92,
    lowerFingersCurl: 0.95,
  },
  panhandle_kill: {
    id: 'panhandle_kill',
    label: '網前撲球握拍 (蒼蠅拍微調)',
    shortLabel: '撲球平拍',
    description: '八角柄轉至約 83°，拍面正對球網，專供網前高點撲球與快速下壓',
    cssClass: 'grip-panhandle_kill',
    racketLocalEuler: [0.0, -1.45, 0.0],
    thumbBaseRot: [0.18, -0.22, -0.28],
    thumbTipRot: [0.2, 0, 0],
    indexCurl: 0.85,
    lowerFingersCurl: 0.96,
  },
};

export interface GripVisualState {
  activeGrip?: GripType;
  racketEuler: Euler;
  thumbBase: [number, number, number];
  thumbTip: [number, number, number];
  indexCurl: number;
  lowerFingersCurl: number;
  fingerSqueeze: number;
}

export class GripController {
  public currentGrip: GripType = 'relaxed_ready';
  public targetGrip: GripType = 'relaxed_ready';
  public manualOverrideGrip: GripType | null = null;

  private readonly state: GripVisualState = {
    activeGrip: 'relaxed_ready',
    racketEuler: new Euler(0.06, 0.08, -0.04),
    thumbBase: [0.22, -0.35, 0.52],
    thumbTip: [0.28, 0, 0],
    indexCurl: 0.72,
    lowerFingersCurl: 0.85,
    fingerSqueeze: 0,
  };

  public setTargetGrip(grip: GripType): void {
    this.targetGrip = grip;
  }

  public cycleManualPreview(): GripType | null {
    const order: (GripType | null)[] = ['forehand_v', 'backhand_thumb', 'panhandle_kill', null];
    const idx = order.indexOf(this.manualOverrideGrip);
    this.manualOverrideGrip = order[(idx + 1) % order.length];
    if (this.manualOverrideGrip) {
      this.targetGrip = this.manualOverrideGrip;
    }
    return this.manualOverrideGrip;
  }

  public update(dt: number, fingerSqueeze: number): GripVisualState {
    const desired = this.manualOverrideGrip ?? this.targetGrip;
    const info = GRIP_LIBRARY[desired];
    const blend = Math.min(1, dt * 15); // ~120ms crisp grip switch

    this.state.racketEuler.x = MathUtils.lerp(this.state.racketEuler.x, info.racketLocalEuler[0], blend);
    this.state.racketEuler.y = MathUtils.lerp(this.state.racketEuler.y, info.racketLocalEuler[1], blend);
    this.state.racketEuler.z = MathUtils.lerp(this.state.racketEuler.z, info.racketLocalEuler[2], blend);

    for (let i = 0; i < 3; i++) {
      this.state.thumbBase[i] = MathUtils.lerp(this.state.thumbBase[i], info.thumbBaseRot[i], blend);
      this.state.thumbTip[i] = MathUtils.lerp(this.state.thumbTip[i], info.thumbTipRot[i], blend);
    }

    this.state.indexCurl = MathUtils.lerp(this.state.indexCurl, info.indexCurl + fingerSqueeze * 0.25, blend);
    this.state.lowerFingersCurl = MathUtils.lerp(
      this.state.lowerFingersCurl,
      info.lowerFingersCurl + fingerSqueeze * 0.36,
      Math.min(1, dt * 22)
    );
    this.state.fingerSqueeze = fingerSqueeze;
    this.currentGrip = desired;
    this.state.activeGrip = desired;

    return this.state;
  }

  public getInfo(): GripInfo {
    return GRIP_LIBRARY[this.currentGrip];
  }
}
