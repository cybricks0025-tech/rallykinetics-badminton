import {
  CanvasTexture,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  type Group,
  type Quaternion,
  type Scene,
  type Vector3,
} from 'three';
import type { ArmIKTarget } from './ArmIKSolver.ts';
import type { GripVisualState } from './GripSystem.ts';
import type { SkeletonPose } from './HumanoidRig.ts';
import type { FootIKTarget } from './LegIKSolver.ts';
import type { StrokeId } from './StrokeKinematics.ts';

export interface LegIKFrame {
  left: FootIKTarget;
  right: FootIKTarget;
  /** 0 = pure FK pose legs (e.g., airborne jump smash), 1 = fully locked ground IK */
  weight: number;
}

export interface RecordedPoseClip {
  name: string;
  duration: number;
  frames: { u: number; pose: SkeletonPose }[];
}

export interface MocapBinding {
  clipName: string;
  strokeId: StrokeId;
  /** Normalized time [0..1] inside the clip when the shuttle is struck */
  impactU: number;
  speedScale: number;
  source?: 'glb' | 'video';
}

export type LocomotionSlot =
  | 'idle'
  | 'approach_forward'
  | 'chasse_right'
  | 'chasse_left'
  | 'rear_fh'
  | 'rear_bh'
  | 'lunge_brake';

export interface LocomotionMocapBinding {
  slot: LocomotionSlot;
  clipName: string;
  speedScale: number;
}

export interface RigAppearancePalette {
  frameColor: string;
  tipColor: string;
  gripColor: string;
  bandColor: string;
  jerseyTop: string;
  jerseyMid: string;
  jerseyAccent: string;
  shoeColor: string;
}

export type OverlayJointKey =
  | 'hips'
  | 'spine'
  | 'chest'
  | 'head'
  | 'lShoulder'
  | 'lElbow'
  | 'lWrist'
  | 'rShoulder'
  | 'rElbow'
  | 'rWrist'
  | 'lHip'
  | 'lKnee'
  | 'lAnkle'
  | 'lToe'
  | 'rHip'
  | 'rKnee'
  | 'rAnkle'
  | 'rToe';

export interface ICharacterRig {
  readonly root: Group;
  setAppearance?(palette: RigAppearancePalette): void;
  applyPose(
    pose: SkeletonPose,
    grip: GripVisualState,
    dt?: number,
    legIK?: LegIKFrame,
    armIK?: ArmIKTarget
  ): void;
  updateLocomotion?(
    mode: string,
    dt: number,
    isStroking: boolean,
    localVx?: number,
    localVz?: number,
    speed?: number
  ): boolean;
  resetLocomotionBlend?(): void;
  getRacketHeadWorldPosition(): Vector3;
  getRacketHeadWorldTransform(outPos: Vector3, outQuat: Quaternion): void;
  getRacketHandWorldPosition(): Vector3;
  getLeftHandWorldPosition(): Vector3;
  getRightShoulderWorldPosition(): Vector3;
  getRacketWorldPoint(out: Vector3): Vector3;
  getJointWorldPositions?(): Partial<Record<OverlayJointKey, Vector3>>;
  setVisible(visible: boolean): void;
  dispose(): void;
}

export interface ContactShadowHandle {
  mesh: Mesh;
  update: (
    x: number,
    z: number,
    hipOffsetY: number,
    visible: boolean,
    spreadScale?: number
  ) => void;
}

/** Grounded soft radial contact shadow that widens and fades cleanly when airborne. */
export function createContactShadow(scene: Scene): ContactShadowHandle {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(4, 10, 18, 0.56)');
  grad.addColorStop(0.55, 'rgba(4, 10, 18, 0.24)');
  grad.addColorStop(1, 'rgba(4, 10, 18, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new CanvasTexture(canvas);
  const mat = new MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    opacity: 0.9,
  });
  const mesh = new Mesh(new PlaneGeometry(0.95, 0.95), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.006;
  scene.add(mesh);

  return {
    mesh,
    update(
      x: number,
      z: number,
      hipOffsetY: number,
      visible: boolean,
      spreadScale = 1.0
    ) {
      mesh.visible = visible;
      if (!visible) return;
      mesh.position.x = x;
      mesh.position.z = z;
      const lift = Math.max(0, hipOffsetY - 0.05);
      const scale = 1.0 + Math.min(0.65, lift * 0.95);
      mesh.scale.set(
        scale * spreadScale,
        scale * Math.min(1.35, 0.85 + spreadScale * 0.15),
        1
      );
      mat.opacity = Math.max(0.28, 0.92 - lift * 0.95);
    },
  };
}
