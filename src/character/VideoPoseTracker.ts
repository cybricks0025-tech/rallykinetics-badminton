import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import { MathUtils, Vector3 } from 'three';
import { type SkeletonPose, type Vec3Tuple } from './HumanoidRig.ts';
import { type RecordedPoseClip } from './RigAdapter.ts';
import { READY_POSE } from './StrokeKinematics.ts';

export interface PoseLandmarkLike {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

const POSE_WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm';
const POSE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';

// MediaPipe 33-landmark indices
const LM = {
  NOSE: 0,
  L_SHOULDER: 11,
  R_SHOULDER: 12,
  L_ELBOW: 13,
  R_ELBOW: 14,
  L_WRIST: 15,
  R_WRIST: 16,
  R_INDEX: 20,
  L_HIP: 23,
  R_HIP: 24,
  L_KNEE: 25,
  R_KNEE: 26,
  L_ANKLE: 27,
  R_ANKLE: 28,
} as const;

const SKELETON_EDGES: [number, number][] = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [24, 26], [26, 28],
];

function toCharVec(lm: PoseLandmarkLike): Vector3 {
  // MediaPipe worldLandmarks: +Y down, +Z away from camera, subject's right is -X when facing camera.
  // Convert to our character frame: +X right, +Y up, -Z forward.
  return new Vector3(-lm.x, -lm.y, lm.z);
}

function clampAngle(v: number, min: number, max: number): number {
  return Number.isFinite(v) ? MathUtils.clamp(v, min, max) : 0;
}

function jointFlexAngle(a: Vector3, b: Vector3, c: Vector3): number {
  const v1 = new Vector3().subVectors(a, b);
  const v2 = new Vector3().subVectors(c, b);
  const len = v1.length() * v2.length();
  if (len < 1e-5) return 0;
  const cosTheta = MathUtils.clamp(v1.dot(v2) / len, -1, 1);
  // 0 = straight limb, PI = fully folded
  return Math.PI - Math.acos(cosTheta);
}

function armDirToShoulderEuler(dir: Vector3, isRight: boolean): Vec3Tuple {
  const n = dir.clone().normalize();
  // Neutral hanging arm points along (0, -1, 0).
  // pitchX > 0 swings arm forward (-Z) and up (+Y); abdZ swings outward (+X right / -X left).
  const pitchX = Math.atan2(-n.z, -n.y);
  const normalizedPitch = pitchX < -0.7 ? pitchX + Math.PI * 2 : pitchX;
  const abdZ = isRight
    ? Math.asin(MathUtils.clamp(n.x, -0.95, 0.95))
    : Math.asin(MathUtils.clamp(n.x, -0.95, 0.95));
  return [
    clampAngle(normalizedPitch, -1.0, 3.05),
    0,
    clampAngle(isRight ? abdZ : abdZ, isRight ? -0.9 : -1.55, isRight ? 1.55 : 0.9),
  ];
}

function legDirToHipEuler(dir: Vector3): Vec3Tuple {
  const n = dir.clone().normalize();
  const pitchX = Math.atan2(-n.z, -n.y);
  const abdZ = Math.asin(MathUtils.clamp(n.x, -0.85, 0.85));
  return [
    clampAngle(pitchX, -1.05, 1.35),
    0,
    clampAngle(abdZ, -0.65, 0.65),
  ];
}

/**
 * Pure converter: transforms MediaPipe 33 3D `poseWorldLandmarks` into our safe clamped `SkeletonPose`.
 */
export function landmarksToSkeletonPose(worldLandmarks: PoseLandmarkLike[]): SkeletonPose {
  if (!worldLandmarks || worldLandmarks.length < 29) {
    return { ...READY_POSE };
  }

  const nose = toCharVec(worldLandmarks[LM.NOSE]);
  const lSh = toCharVec(worldLandmarks[LM.L_SHOULDER]);
  const rSh = toCharVec(worldLandmarks[LM.R_SHOULDER]);
  const lEl = toCharVec(worldLandmarks[LM.L_ELBOW]);
  const rEl = toCharVec(worldLandmarks[LM.R_ELBOW]);
  const lWr = toCharVec(worldLandmarks[LM.L_WRIST]);
  const rWr = toCharVec(worldLandmarks[LM.R_WRIST]);
  const rIdx = toCharVec(worldLandmarks[LM.R_INDEX]);
  const lHp = toCharVec(worldLandmarks[LM.L_HIP]);
  const rHp = toCharVec(worldLandmarks[LM.R_HIP]);
  const lKn = toCharVec(worldLandmarks[LM.L_KNEE]);
  const rKn = toCharVec(worldLandmarks[LM.R_KNEE]);
  const lAn = toCharVec(worldLandmarks[LM.L_ANKLE]);
  const rAn = toCharVec(worldLandmarks[LM.R_ANKLE]);

  const hipMid = new Vector3().addVectors(lHp, rHp).multiplyScalar(0.5);
  const shMid = new Vector3().addVectors(lSh, rSh).multiplyScalar(0.5);
  const torsoVec = new Vector3().subVectors(shMid, hipMid);

  // Torso pitch (negative X = forward lean, positive X = back arch 反弓)
  const torsoPitchX = clampAngle(-Math.atan2(-torsoVec.z, Math.max(0.15, torsoVec.y)), -0.55, 0.45);
  const hipLine = new Vector3().subVectors(rHp, lHp);
  const shLine = new Vector3().subVectors(rSh, lSh);
  const hipsYawY = clampAngle(-Math.atan2(hipLine.z, Math.max(0.05, Math.abs(hipLine.x))) * Math.sign(hipLine.x || 1), -1.65, 2.25);
  const shYawY = clampAngle(-Math.atan2(shLine.z, Math.max(0.05, Math.abs(shLine.x))) * Math.sign(shLine.x || 1) - hipsYawY, -0.85, 0.85);

  const headDir = new Vector3().subVectors(nose, shMid);
  const headPitchX = clampAngle(Math.atan2(headDir.y - 0.14, Math.max(0.08, Math.abs(headDir.z))), -0.45, 0.65);

  const rUpperDir = new Vector3().subVectors(rEl, rSh);
  const lUpperDir = new Vector3().subVectors(lEl, lSh);
  const rForeDir = new Vector3().subVectors(rWr, rEl);
  const rHandDir = new Vector3().subVectors(rIdx, rWr);

  const rElbowFlex = clampAngle(jointFlexAngle(rSh, rEl, rWr), 0.04, 2.25);
  const lElbowFlex = clampAngle(jointFlexAngle(lSh, lEl, lWr), 0.04, 2.15);

  // Approximate forearm pronation/supination twist from wrist-index deviation
  const twistCross = new Vector3().crossVectors(rForeDir, rHandDir);
  const rForearmTwist = clampAngle(twistCross.y * 28, -1.25, 1.35);

  const rThighDir = new Vector3().subVectors(rKn, rHp);
  const lThighDir = new Vector3().subVectors(lKn, lHp);
  const rKneeFlex = clampAngle(jointFlexAngle(rHp, rKn, rAn), 0.04, 1.65);
  const lKneeFlex = clampAngle(jointFlexAngle(lHp, lKn, lAn), 0.04, 1.65);

  // Estimate hip vertical offset from lowest ankle relative to standing hip height
  const lowestAnkleY = Math.min(lAn.y, rAn.y);
  const hipAboveAnkle = hipMid.y - lowestAnkleY;
  const hipOffsetY = clampAngle(hipAboveAnkle - 0.86, -0.28, 0.50);

  return {
    hipOffsetY,
    hipOffsetZ: 0,
    hipOffsetX: 0,
    hipsRot: [torsoPitchX * 0.45, hipsYawY, 0],
    spineRot: [torsoPitchX * 0.55, shYawY * 0.55, 0],
    chestRot: [torsoPitchX * 0.25, shYawY * 0.45, 0],
    headRot: [headPitchX, -shYawY * 0.35, 0],
    rShoulderRot: armDirToShoulderEuler(rUpperDir, true),
    rElbowFlex,
    rForearmTwist,
    rWristRot: [-0.22, 0, 0.06],
    lShoulderRot: armDirToShoulderEuler(lUpperDir, false),
    lElbowFlex,
    lWristRot: [0, 0, 0],
    rHipRot: legDirToHipEuler(rThighDir),
    rKneeFlex,
    rAnkleRot: 0.1,
    lHipRot: legDirToHipEuler(lThighDir),
    lKneeFlex,
    lAnkleRot: 0.1,
    fingerSqueeze: rElbowFlex < 0.45 ? 0.9 : 0.2,
  };
}

/**
 * Weighted moving-average smoothing to remove single-frame AI tracking jitter
 * while keeping explosive badminton whip peaks responsive.
 */
export function smoothPoseSequence(
  frames: { u: number; pose: SkeletonPose }[],
  radius = 1
): { u: number; pose: SkeletonPose }[] {
  if (frames.length <= 2 || radius <= 0) return frames;

  const avgNum = (idx: number, get: (p: SkeletonPose) => number): number => {
    let sum = 0;
    let wSum = 0;
    for (let k = -radius; k <= radius; k++) {
      const i = MathUtils.clamp(idx + k, 0, frames.length - 1);
      const w = radius + 1 - Math.abs(k);
      sum += get(frames[i].pose) * w;
      wSum += w;
    }
    return sum / wSum;
  };

  const avgVec3 = (idx: number, get: (p: SkeletonPose) => Vec3Tuple): Vec3Tuple => [
    avgNum(idx, (p) => get(p)[0]),
    avgNum(idx, (p) => get(p)[1]),
    avgNum(idx, (p) => get(p)[2]),
  ];

  return frames.map((f, i) => ({
    u: f.u,
    pose: {
      hipOffsetY: avgNum(i, (p) => p.hipOffsetY),
      hipOffsetZ: avgNum(i, (p) => p.hipOffsetZ),
      hipOffsetX: avgNum(i, (p) => p.hipOffsetX),
      hipsRot: avgVec3(i, (p) => p.hipsRot),
      spineRot: avgVec3(i, (p) => p.spineRot),
      chestRot: avgVec3(i, (p) => p.chestRot),
      headRot: avgVec3(i, (p) => p.headRot),
      rShoulderRot: avgVec3(i, (p) => p.rShoulderRot),
      rElbowFlex: avgNum(i, (p) => p.rElbowFlex),
      rForearmTwist: avgNum(i, (p) => p.rForearmTwist),
      rWristRot: avgVec3(i, (p) => p.rWristRot),
      lShoulderRot: avgVec3(i, (p) => p.lShoulderRot),
      lElbowFlex: avgNum(i, (p) => p.lElbowFlex),
      lWristRot: avgVec3(i, (p) => p.lWristRot),
      rHipRot: avgVec3(i, (p) => p.rHipRot),
      rKneeFlex: avgNum(i, (p) => p.rKneeFlex),
      rAnkleRot: avgNum(i, (p) => p.rAnkleRot),
      lHipRot: avgVec3(i, (p) => p.lHipRot),
      lKneeFlex: avgNum(i, (p) => p.lKneeFlex),
      lAnkleRot: avgNum(i, (p) => p.lAnkleRot),
      fingerSqueeze: avgNum(i, (p) => p.fingerSqueeze),
    },
  }));
}

export class VideoPoseTracker {
  private landmarker: PoseLandmarker | null = null;

  private async ensureLandmarker(onStatus: (status: string) => void): Promise<PoseLandmarker> {
    if (this.landmarker) return this.landmarker;
    onStatus('正在載入 MediaPipe 3D 骨架模型...');
    const vision = await FilesetResolver.forVisionTasks(POSE_WASM_CDN);
    try {
      this.landmarker = await PoseLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: POSE_MODEL_URL,
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        numPoses: 1,
        minPoseDetectionConfidence: 0.45,
        minPosePresenceConfidence: 0.45,
        minTrackingConfidence: 0.45,
      });
    } catch {
      this.landmarker = await PoseLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: POSE_MODEL_URL,
          delegate: 'CPU',
        },
        runningMode: 'VIDEO',
        numPoses: 1,
      });
    }
    return this.landmarker;
  }

  public async trackVideoFile(
    file: File,
    previewCanvas: HTMLCanvasElement,
    onProgress: (pct: number, status: string) => void
  ): Promise<RecordedPoseClip> {
    const landmarker = await this.ensureLandmarker((s) => onProgress(0, s));
    const url = URL.createObjectURL(file);

    const video = document.createElement('video');
    video.src = url;
    video.muted = true;
    video.playsInline = true;
    video.crossOrigin = 'anonymous';

    try {
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve();
        video.onerror = () => reject(new Error('無法解碼影片檔案（建議使用 H.264 MP4 或 WebM）'));
      });

      const duration = Math.min(8.0, Math.max(0.25, video.duration || 1));
      const fps = 24;
      const totalFrames = Math.max(4, Math.floor(duration * fps));
      const ctx = previewCanvas.getContext('2d')!;
      const rawFrames: { u: number; pose: SkeletonPose }[] = [];

      let lastTimestampMs = -1;
      for (let i = 0; i < totalFrames; i++) {
        const t = (i / (totalFrames - 1)) * duration;
        video.currentTime = t;
        await new Promise<void>((resolve) => {
          const onSeeked = () => {
            video.removeEventListener('seeked', onSeeked);
            resolve();
          };
          video.addEventListener('seeked', onSeeked);
        });

        // Draw video frame & live tracked skeleton overlay onto preview canvas
        ctx.drawImage(video, 0, 0, previewCanvas.width, previewCanvas.height);

        const tsMs = Math.max(lastTimestampMs + 1, Math.round(t * 1000));
        lastTimestampMs = tsMs;
        const result = landmarker.detectForVideo(video, tsMs);

        if (result.landmarks && result.landmarks[0]) {
          const lms = result.landmarks[0];
          ctx.strokeStyle = '#22c55e';
          ctx.lineWidth = 2;
          for (const [a, b] of SKELETON_EDGES) {
            const pA = lms[a];
            const pB = lms[b];
            if (!pA || !pB) continue;
            ctx.beginPath();
            ctx.moveTo(pA.x * previewCanvas.width, pA.y * previewCanvas.height);
            ctx.lineTo(pB.x * previewCanvas.width, pB.y * previewCanvas.height);
            ctx.stroke();
          }
          ctx.fillStyle = '#fbbf24';
          for (const pt of lms) {
            ctx.beginPath();
            ctx.arc(pt.x * previewCanvas.width, pt.y * previewCanvas.height, 2.2, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        if (result.worldLandmarks && result.worldLandmarks[0]) {
          rawFrames.push({
            u: i / (totalFrames - 1),
            pose: landmarksToSkeletonPose(result.worldLandmarks[0]),
          });
        }

        onProgress(
          Math.round(((i + 1) / totalFrames) * 100),
          `AI 追蹤中：${i + 1}/${totalFrames} 幀（已擷取 ${rawFrames.length} 幀骨架）`
        );
      }

      if (rawFrames.length === 0) {
        throw new Error('未在影片中偵測到清晰人物骨架，請改用單人全身側面影片');
      }

      const smoothed = smoothPoseSequence(rawFrames, 1);
      const baseName = file.name.replace(/\.[^.]+$/, '') || 'video_pose';
      return {
        name: `AI:${baseName}`,
        duration,
        frames: smoothed,
      };
    } finally {
      URL.revokeObjectURL(url);
      video.src = '';
    }
  }
}

export function sampleRecordedPoseClip(clip: RecordedPoseClip, u01: number): SkeletonPose {
  const frames = clip.frames;
  if (frames.length === 0) return { ...READY_POSE };
  if (frames.length === 1) return frames[0].pose;

  const u = MathUtils.clamp(u01, 0, 1);
  for (let i = 1; i < frames.length; i++) {
    if (u <= frames[i].u) {
      const a = frames[i - 1];
      const b = frames[i];
      const span = Math.max(1e-4, b.u - a.u);
      const t = (u - a.u) / span;
      return {
        hipOffsetY: MathUtils.lerp(a.pose.hipOffsetY, b.pose.hipOffsetY, t),
        hipOffsetZ: MathUtils.lerp(a.pose.hipOffsetZ, b.pose.hipOffsetZ, t),
        hipOffsetX: MathUtils.lerp(a.pose.hipOffsetX, b.pose.hipOffsetX, t),
        hipsRot: [
          MathUtils.lerp(a.pose.hipsRot[0], b.pose.hipsRot[0], t),
          MathUtils.lerp(a.pose.hipsRot[1], b.pose.hipsRot[1], t),
          MathUtils.lerp(a.pose.hipsRot[2], b.pose.hipsRot[2], t),
        ],
        spineRot: [
          MathUtils.lerp(a.pose.spineRot[0], b.pose.spineRot[0], t),
          MathUtils.lerp(a.pose.spineRot[1], b.pose.spineRot[1], t),
          MathUtils.lerp(a.pose.spineRot[2], b.pose.spineRot[2], t),
        ],
        chestRot: [
          MathUtils.lerp(a.pose.chestRot[0], b.pose.chestRot[0], t),
          MathUtils.lerp(a.pose.chestRot[1], b.pose.chestRot[1], t),
          MathUtils.lerp(a.pose.chestRot[2], b.pose.chestRot[2], t),
        ],
        headRot: [
          MathUtils.lerp(a.pose.headRot[0], b.pose.headRot[0], t),
          MathUtils.lerp(a.pose.headRot[1], b.pose.headRot[1], t),
          MathUtils.lerp(a.pose.headRot[2], b.pose.headRot[2], t),
        ],
        rShoulderRot: [
          MathUtils.lerp(a.pose.rShoulderRot[0], b.pose.rShoulderRot[0], t),
          MathUtils.lerp(a.pose.rShoulderRot[1], b.pose.rShoulderRot[1], t),
          MathUtils.lerp(a.pose.rShoulderRot[2], b.pose.rShoulderRot[2], t),
        ],
        rElbowFlex: MathUtils.lerp(a.pose.rElbowFlex, b.pose.rElbowFlex, t),
        rForearmTwist: MathUtils.lerp(a.pose.rForearmTwist, b.pose.rForearmTwist, t),
        rWristRot: [
          MathUtils.lerp(a.pose.rWristRot[0], b.pose.rWristRot[0], t),
          MathUtils.lerp(a.pose.rWristRot[1], b.pose.rWristRot[1], t),
          MathUtils.lerp(a.pose.rWristRot[2], b.pose.rWristRot[2], t),
        ],
        lShoulderRot: [
          MathUtils.lerp(a.pose.lShoulderRot[0], b.pose.lShoulderRot[0], t),
          MathUtils.lerp(a.pose.lShoulderRot[1], b.pose.lShoulderRot[1], t),
          MathUtils.lerp(a.pose.lShoulderRot[2], b.pose.lShoulderRot[2], t),
        ],
        lElbowFlex: MathUtils.lerp(a.pose.lElbowFlex, b.pose.lElbowFlex, t),
        lWristRot: [
          MathUtils.lerp(a.pose.lWristRot[0], b.pose.lWristRot[0], t),
          MathUtils.lerp(a.pose.lWristRot[1], b.pose.lWristRot[1], t),
          MathUtils.lerp(a.pose.lWristRot[2], b.pose.lWristRot[2], t),
        ],
        rHipRot: [
          MathUtils.lerp(a.pose.rHipRot[0], b.pose.rHipRot[0], t),
          MathUtils.lerp(a.pose.rHipRot[1], b.pose.rHipRot[1], t),
          MathUtils.lerp(a.pose.rHipRot[2], b.pose.rHipRot[2], t),
        ],
        rKneeFlex: MathUtils.lerp(a.pose.rKneeFlex, b.pose.rKneeFlex, t),
        rAnkleRot: MathUtils.lerp(a.pose.rAnkleRot, b.pose.rAnkleRot, t),
        lHipRot: [
          MathUtils.lerp(a.pose.lHipRot[0], b.pose.lHipRot[0], t),
          MathUtils.lerp(a.pose.lHipRot[1], b.pose.lHipRot[1], t),
          MathUtils.lerp(a.pose.lHipRot[2], b.pose.lHipRot[2], t),
        ],
        lKneeFlex: MathUtils.lerp(a.pose.lKneeFlex, b.pose.lKneeFlex, t),
        lAnkleRot: MathUtils.lerp(a.pose.lAnkleRot, b.pose.lAnkleRot, t),
        fingerSqueeze: MathUtils.lerp(a.pose.fingerSqueeze, b.pose.fingerSqueeze, t),
      };
    }
  }
  return frames[frames.length - 1].pose;
}
