import {
  BoxGeometry,
  CanvasTexture,
  CapsuleGeometry,
  CylinderGeometry,
  Group,
  MathUtils,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Scene,
  SphereGeometry,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
} from 'three';
import {
  solveTwoBoneArmIK,
  type ArmIKDimensions,
  type ArmIKTarget,
} from './ArmIKSolver.ts';
import { type GripVisualState } from './GripSystem.ts';
import { computeClampedHipDrop, LEG_IK, solveTwoBoneLegIK } from './LegIKSolver.ts';
import { buildDetailedRacket, type RacketAssembly } from './RacketBuilder.ts';
import { type ICharacterRig, type LegIKFrame, type OverlayJointKey, type RigAppearancePalette } from './RigAdapter.ts';

export type Vec3Tuple = [number, number, number];

export interface SkeletonPose {
  hipOffsetY: number; // relative to standing hip height (~0.94m)
  hipOffsetZ: number; // subtle forward/back lunge weight shift
  hipOffsetX: number;
  hipsRot: Vec3Tuple;
  spineRot: Vec3Tuple;
  chestRot: Vec3Tuple;
  headRot: Vec3Tuple;
  rShoulderRot: Vec3Tuple;
  rElbowFlex: number; // >= 0 bends elbow forward
  rForearmTwist: number; // negative = supination, positive = pronation
  rWristRot: Vec3Tuple;
  lShoulderRot: Vec3Tuple;
  lElbowFlex: number;
  lWristRot: Vec3Tuple;
  rHipRot: Vec3Tuple;
  rKneeFlex: number; // >= 0 bends shin backward
  rAnkleRot: number;
  lHipRot: Vec3Tuple;
  lKneeFlex: number;
  lAnkleRot: number;
  fingerSqueeze: number; // 0 = relaxed palm gap, 1 = tight impact squeeze (屈指發力)
  leftHandPinch?: number; // 0 = relaxed athletic semi-curl, 1 = thumb+index shuttle pinch (serve hold)
}

function createJerseyTexture(isOpponent: boolean, palette?: RigAppearancePalette): CanvasTexture {
  const width = 512;
  const height = 512;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  // Vertical tournament athletic gradient
  const grad = ctx.createLinearGradient(0, 0, 0, height);
  if (palette) {
    grad.addColorStop(0, palette.jerseyTop);
    grad.addColorStop(0.55, palette.jerseyMid);
    grad.addColorStop(1, '#0f172a');
  } else if (isOpponent) {
    grad.addColorStop(0, '#991b1b');
    grad.addColorStop(0.55, '#dc2626');
    grad.addColorStop(1, '#7f1d1d');
  } else {
    grad.addColorStop(0, '#1e3a8a');
    grad.addColorStop(0.55, '#2563eb');
    grad.addColorStop(1, '#0f172a');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Subtle diagonal modern speed-mesh stripes
  ctx.save();
  ctx.strokeStyle = isOpponent ? 'rgba(254, 202, 202, 0.14)' : 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 18;
  for (let i = -height; i < width + height; i += 46) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i - 180, height);
    ctx.stroke();
  }
  ctx.restore();

  // Horizontal chest tournament stripe
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 128, width, 26);
  ctx.fillStyle = palette ? palette.jerseyAccent : isOpponent ? '#fb923c' : '#38bdf8';
  ctx.fillRect(0, 154, width, 12);

  // Back jersey number (cylinder UV wraps seam around +Z/+X; paint on both front/back nicely)
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 124px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const num = isOpponent ? '2' : '1';
  ctx.fillText(num, width * 0.5, 290);

  ctx.font = '700 28px system-ui, sans-serif';
  ctx.fillStyle = palette ? palette.jerseyAccent : isOpponent ? '#fed7aa' : '#bae6fd';
  ctx.fillText(isOpponent ? 'RIVAL' : 'TAIWAN', width * 0.5, 206);

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

export class HumanoidRig implements ICharacterRig {
  public readonly root = new Group();
  private readonly hips = new Group();
  private readonly spine = new Group();
  private readonly chest = new Group();
  private readonly head = new Group();

  private readonly rClavicle = new Group();
  private readonly rShoulder = new Group();
  private readonly rElbow = new Group();
  private readonly rForearmTwist = new Group();
  private readonly rWrist = new Group();
  private readonly thumbBase = new Group();
  private readonly thumbTip = new Group();
  private readonly indexBase = new Group();
  private readonly indexTip = new Group();
  private readonly lowerFingers = new Group();
  private readonly racketMount = new Group();
  private readonly racket: RacketAssembly;

  private readonly lClavicle = new Group();
  private readonly lShoulder = new Group();
  private readonly lElbow = new Group();
  private readonly lWrist = new Group();

  private readonly rHip = new Group();
  private readonly rKnee = new Group();
  private readonly rAnkle = new Group();
  private readonly rToe = new Group();

  private readonly lHip = new Group();
  private readonly lKnee = new Group();
  private readonly lAnkle = new Group();
  private readonly lToe = new Group();

  private readonly scene: Scene;
  private readonly isOpponent: boolean;
  private currentJerseyTex: CanvasTexture;
  private readonly jerseyMat: MeshStandardMaterial;
  private readonly sleeveMat: MeshStandardMaterial;
  private readonly accentMat: MeshStandardMaterial;
  private readonly rShoeMat: MeshStandardMaterial;
  private readonly lShoeMat: MeshStandardMaterial;
  private readonly standingHipY = 0.94;
  private readonly armDims: ArmIKDimensions = { upperArmLen: 0.30, forearmLen: 0.265 };
  private readonly _worldPos = new Vector3();
  private readonly _hipsWorldQuat = new Quaternion();
  private readonly _rHipSocketWorld = new Vector3();
  private readonly _lHipSocketWorld = new Vector3();
  private readonly _soleCorner = new Vector3();
  private readonly _armShoulderWorld = new Vector3();
  private readonly _armHandWorld = new Vector3();
  private readonly _armHeadWorld = new Vector3();
  private readonly _qRootInv = new Quaternion();
  private readonly _qParentWorld = new Quaternion();
  private readonly _qHandChar = new Quaternion();
  private readonly _qTargetLocal = new Quaternion();
  private readonly _unusedMat = new Matrix4();

  constructor(scene: Scene, isOpponent = false) {
    this.scene = scene;
    this.isOpponent = isOpponent;

    const skinMat = new MeshStandardMaterial({ color: '#e6b89c', roughness: 0.62 });
    this.currentJerseyTex = createJerseyTexture(isOpponent);
    const jerseyMat = new MeshStandardMaterial({
      map: this.currentJerseyTex,
      roughness: 0.58,
      metalness: 0.04,
    });
    this.jerseyMat = jerseyMat;
    const sleeveMat = new MeshStandardMaterial({
      color: isOpponent ? '#991b1b' : '#1e3a8a',
      roughness: 0.58,
    });
    this.sleeveMat = sleeveMat;
    const trimMat = new MeshStandardMaterial({
      color: isOpponent ? '#fef2f2' : '#f8fafc',
      roughness: 0.5,
    });
    const accentMat = new MeshStandardMaterial({
      color: isOpponent ? '#fb923c' : '#38bdf8',
      roughness: 0.45,
    });
    this.accentMat = accentMat;
    const shortsMat = new MeshStandardMaterial({ color: '#0f172a', roughness: 0.68 });
    const hairMat = new MeshStandardMaterial({ color: '#1b1815', roughness: 0.78 });
    const rShoeMat = new MeshStandardMaterial({
      color: isOpponent ? '#f97316' : '#facc15',
      roughness: 0.42,
    });
    this.rShoeMat = rShoeMat;
    const lShoeMat = new MeshStandardMaterial({
      color: isOpponent ? '#fb923c' : '#38bdf8',
      roughness: 0.42,
    });
    this.lShoeMat = lShoeMat;
    const gumSoleMat = new MeshStandardMaterial({ color: '#b45309', roughness: 0.8 });
    const sockMat = new MeshStandardMaterial({ color: '#f8fafc', roughness: 0.72 });

    // Hips / pelvis (sculpted athletic shorts waistband)
    this.hips.position.y = this.standingHipY;
    this.root.add(this.hips);

    const pelvis = new Mesh(new CylinderGeometry(0.148, 0.152, 0.155, 16), shortsMat);
    pelvis.scale.set(1.04, 1, 0.72);
    pelvis.castShadow = true;
    this.hips.add(pelvis);

    const waistBand = new Mesh(new CylinderGeometry(0.146, 0.146, 0.03, 16), accentMat);
    waistBand.position.y = 0.068;
    waistBand.scale.set(1.04, 1, 0.72);
    this.hips.add(waistBand);

    // Spine / tapered abdomen
    this.spine.position.y = 0.08;
    this.hips.add(this.spine);
    const abdomen = new Mesh(new CylinderGeometry(0.142, 0.128, 0.245, 16), sleeveMat);
    abdomen.position.y = 0.122;
    abdomen.scale.set(1.06, 1, 0.70);
    abdomen.castShadow = true;
    this.spine.add(abdomen);

    // Chest (athletic V-tapered jersey + rounded shoulder yoke + V-neck collar)
    this.chest.position.y = 0.24;
    this.spine.add(this.chest);
    const torso = new Mesh(new CylinderGeometry(0.188, 0.142, 0.30, 18), jerseyMat);
    torso.scale.set(1.06, 1, 0.62);
    torso.rotation.y = Math.PI * 0.0; // back jersey number faces +Z cleanly
    torso.position.y = 0.14;
    torso.castShadow = true;
    this.chest.add(torso);

    const yoke = new Mesh(new CapsuleGeometry(0.072, 0.28, 6, 14), sleeveMat);
    yoke.rotation.z = Math.PI / 2;
    yoke.position.y = 0.245;
    yoke.scale.set(0.84, 1, 1.02);
    yoke.castShadow = true;
    this.chest.add(yoke);

    const collar = new Mesh(new TorusGeometry(0.066, 0.011, 8, 18), trimMat);
    collar.rotation.x = Math.PI / 2 + 0.18;
    collar.position.set(0, 0.288, -0.012);
    this.chest.add(collar);

    // Neck & sculpted athletic head
    const neck = new Mesh(new CylinderGeometry(0.050, 0.058, 0.095, 12), skinMat);
    neck.position.y = 0.315;
    this.chest.add(neck);

    this.head.position.y = 0.415;
    this.chest.add(this.head);

    const headMesh = new Mesh(new SphereGeometry(0.104, 20, 16), skinMat);
    headMesh.scale.set(0.90, 1.09, 0.98);
    headMesh.castShadow = true;
    this.head.add(headMesh);

    // Subtle nose bridge & ears for instant front/back silhouette readability
    const nose = new Mesh(new BoxGeometry(0.022, 0.042, 0.028), skinMat);
    nose.position.set(0, -0.008, -0.098);
    this.head.add(nose);

    for (const side of [-1, 1]) {
      const ear = new Mesh(new SphereGeometry(0.022, 8, 8), skinMat);
      ear.scale.set(0.55, 1.05, 0.72);
      ear.position.set(side * 0.094, -0.004, 0.004);
      this.head.add(ear);
    }

    // Layered athletic hair + headband
    const hair = new Mesh(new SphereGeometry(0.109, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.56), hairMat);
    hair.position.set(0, 0.018, 0.01);
    hair.scale.set(0.93, 1.05, 1.01);
    this.head.add(hair);

    const hairCrown = new Mesh(new CapsuleGeometry(0.044, 0.06, 6, 10), hairMat);
    hairCrown.rotation.x = Math.PI / 2 - 0.35;
    hairCrown.position.set(0, 0.098, -0.015);
    this.head.add(hairCrown);

    const headband = new Mesh(new TorusGeometry(0.098, 0.012, 8, 22), trimMat);
    headband.rotation.x = Math.PI / 2 - 0.14;
    headband.position.y = 0.045;
    this.head.add(headband);

    // === RIGHT ARM (Clavicle + Racket Arm with Deltoid Sleeve, Forearm Twist & Detailed Hand) ===
    this.rClavicle.position.set(0.055, 0.245, 0);
    this.chest.add(this.rClavicle);
    const rClavMesh = new Mesh(new CapsuleGeometry(0.052, 0.11, 4, 10), sleeveMat);
    rClavMesh.rotation.z = Math.PI / 2;
    rClavMesh.position.set(0.072, 0.0, 0);
    rClavMesh.scale.set(0.84, 1, 0.96);
    this.rClavicle.add(rClavMesh);

    this.rShoulder.position.set(0.140, -0.010, 0);
    this.rClavicle.add(this.rShoulder);

    // Deltoid short sleeve smoothly capping shoulder pivot
    const rSleeveCap = new Mesh(new SphereGeometry(0.056, 14, 12), sleeveMat);
    rSleeveCap.scale.set(1.04, 1.0, 0.96);
    this.rShoulder.add(rSleeveCap);
    const rSleeve = new Mesh(new CylinderGeometry(0.054, 0.049, 0.115, 14), sleeveMat);
    rSleeve.position.y = -0.055;
    rSleeve.castShadow = true;
    this.rShoulder.add(rSleeve);
    const rSleeveTrim = new Mesh(new CylinderGeometry(0.050, 0.050, 0.016, 14), trimMat);
    rSleeveTrim.position.y = -0.11;
    this.rShoulder.add(rSleeveTrim);

    const rUpperArm = new Mesh(new CapsuleGeometry(0.041, 0.18, 6, 12), skinMat);
    rUpperArm.position.y = -0.175;
    rUpperArm.castShadow = true;
    this.rShoulder.add(rUpperArm);

    this.rElbow.position.set(0, -0.30, 0);
    this.rShoulder.add(this.rElbow);

    const rElbowBall = new Mesh(new SphereGeometry(0.036, 10, 8), skinMat);
    this.rElbow.add(rElbowBall);

    // Dedicated forearm twist pivot for genuine pronation / supination
    this.rElbow.add(this.rForearmTwist);

    const rForearm = new Mesh(new CylinderGeometry(0.036, 0.028, 0.23, 12), skinMat);
    rForearm.position.y = -0.125;
    rForearm.castShadow = true;
    this.rForearmTwist.add(rForearm);

    const wristband = new Mesh(new CylinderGeometry(0.034, 0.031, 0.054, 12), accentMat);
    wristband.position.y = -0.235;
    this.rForearmTwist.add(wristband);

    const wristMarker = new Mesh(new BoxGeometry(0.018, 0.056, 0.014), trimMat);
    wristMarker.position.set(0, -0.235, -0.032);
    this.rForearmTwist.add(wristMarker);

    const forearmStripe = new Mesh(new BoxGeometry(0.01, 0.15, 0.008), trimMat);
    forearmStripe.position.set(0, -0.115, -0.032);
    this.rForearmTwist.add(forearmStripe);

    this.rWrist.position.set(0, -0.265, 0);
    this.rForearmTwist.add(this.rWrist);

    // Detailed Palm (right hand)
    const palm = new Mesh(new BoxGeometry(0.032, 0.088, 0.078), skinMat);
    palm.position.set(0, -0.044, -0.005);
    palm.castShadow = true;
    this.rWrist.add(palm);

    // Articulated Thumb (2 segments)
    this.thumbBase.position.set(-0.016, -0.025, -0.036);
    this.rWrist.add(this.thumbBase);
    const thumbSeg1 = new Mesh(new CapsuleGeometry(0.011, 0.032, 4, 8), skinMat);
    thumbSeg1.position.set(-0.008, -0.018, -0.008);
    this.thumbBase.add(thumbSeg1);

    this.thumbTip.position.set(-0.008, -0.038, -0.01);
    this.thumbBase.add(this.thumbTip);
    const thumbSeg2 = new Mesh(new CapsuleGeometry(0.0095, 0.024, 4, 8), skinMat);
    thumbSeg2.position.y = -0.016;
    this.thumbTip.add(thumbSeg2);

    // Articulated Index Finger (trigger finger for forehand V-grip!)
    this.indexBase.position.set(-0.008, -0.082, -0.032);
    this.rWrist.add(this.indexBase);
    const idxSeg1 = new Mesh(new CapsuleGeometry(0.0095, 0.032, 4, 8), skinMat);
    idxSeg1.position.y = -0.02;
    this.indexBase.add(idxSeg1);

    this.indexTip.position.set(0, -0.038, 0);
    this.indexBase.add(this.indexTip);
    const idxSeg2 = new Mesh(new CapsuleGeometry(0.0085, 0.024, 4, 8), skinMat);
    idxSeg2.position.y = -0.016;
    this.indexTip.add(idxSeg2);

    // Middle / Ring / Pinky finger cluster (squeezes tightly at impact for 屈指發力)
    this.lowerFingers.position.set(-0.008, -0.085, 0.008);
    this.rWrist.add(this.lowerFingers);
    for (let f = 0; f < 3; f++) {
      const fMesh = new Mesh(new CapsuleGeometry(0.0095 - f * 0.001, 0.056 - f * 0.008, 4, 8), skinMat);
      fMesh.position.set(0, -0.032, -0.012 + f * 0.022);
      this.lowerFingers.add(fMesh);
    }

    // Racket mount inside palm — natural handshake angle (~18.5° tilt from straight distal forearm -Y)
    this.racketMount.position.set(-0.014, -0.062, -0.012);
    this.racketMount.rotation.x = -2.82;
    this.rWrist.add(this.racketMount);

    this.racket = buildDetailedRacket(isOpponent);
    this.racketMount.add(this.racket.root);

    // === LEFT ARM (Clavicle + Counter-balance / Sighting Arm) ===
    this.lClavicle.position.set(-0.055, 0.245, 0);
    this.chest.add(this.lClavicle);
    const lClavMesh = new Mesh(new CapsuleGeometry(0.052, 0.11, 4, 10), sleeveMat);
    lClavMesh.rotation.z = Math.PI / 2;
    lClavMesh.position.set(-0.072, 0.0, 0);
    lClavMesh.scale.set(0.84, 1, 0.96);
    this.lClavicle.add(lClavMesh);

    this.lShoulder.position.set(-0.140, -0.010, 0);
    this.lClavicle.add(this.lShoulder);

    const lSleeveCap = new Mesh(new SphereGeometry(0.056, 14, 12), sleeveMat);
    lSleeveCap.scale.set(1.04, 1.0, 0.96);
    this.lShoulder.add(lSleeveCap);
    const lSleeve = new Mesh(new CylinderGeometry(0.054, 0.049, 0.115, 14), sleeveMat);
    lSleeve.position.y = -0.055;
    lSleeve.castShadow = true;
    this.lShoulder.add(lSleeve);
    const lSleeveTrim = new Mesh(new CylinderGeometry(0.050, 0.050, 0.016, 14), trimMat);
    lSleeveTrim.position.y = -0.11;
    this.lShoulder.add(lSleeveTrim);

    const lUpperArm = new Mesh(new CapsuleGeometry(0.041, 0.18, 6, 12), skinMat);
    lUpperArm.position.y = -0.175;
    lUpperArm.castShadow = true;
    this.lShoulder.add(lUpperArm);

    this.lElbow.position.set(0, -0.30, 0);
    this.lShoulder.add(this.lElbow);

    const lElbowBall = new Mesh(new SphereGeometry(0.035, 10, 8), skinMat);
    this.lElbow.add(lElbowBall);

    const lForearm = new Mesh(new CylinderGeometry(0.035, 0.027, 0.23, 12), skinMat);
    lForearm.position.y = -0.125;
    lForearm.castShadow = true;
    this.lElbow.add(lForearm);

    this.lWrist.position.set(0, -0.265, 0);
    this.lElbow.add(this.lWrist);

    const lHand = new Mesh(new BoxGeometry(0.031, 0.086, 0.068), skinMat);
    lHand.position.y = -0.043;
    this.lWrist.add(lHand);

    // === RIGHT & LEFT LEGS (Sculpted athletic shorts, muscles, crew socks & toe-break gum-sole shoes) ===
    this.buildLeg(this.rHip, this.rKnee, this.rAnkle, this.rToe, 0.098, skinMat, shortsMat, accentMat, sockMat, rShoeMat, gumSoleMat);
    this.buildLeg(this.lHip, this.lKnee, this.lAnkle, this.lToe, -0.098, skinMat, shortsMat, accentMat, sockMat, lShoeMat, gumSoleMat);

    scene.add(this.root);
  }

  private buildLeg(
    hip: Group,
    knee: Group,
    ankle: Group,
    toe: Group,
    xOffset: number,
    skinMat: MeshStandardMaterial,
    shortsMat: MeshStandardMaterial,
    accentMat: MeshStandardMaterial,
    sockMat: MeshStandardMaterial,
    shoeMat: MeshStandardMaterial,
    gumSoleMat: MeshStandardMaterial
  ): void {
    hip.position.set(xOffset, -0.04, 0);
    this.hips.add(hip);

    const shortLeg = new Mesh(new CylinderGeometry(0.088, 0.074, 0.23, 14), shortsMat);
    shortLeg.position.y = -0.105;
    shortLeg.castShadow = true;
    hip.add(shortLeg);

    // Side athletic stripe on shorts
    const sideStripe = new Mesh(new BoxGeometry(0.012, 0.20, 0.026), accentMat);
    sideStripe.position.set(Math.sign(xOffset) * 0.078, -0.105, 0);
    hip.add(sideStripe);

    const thigh = new Mesh(new CapsuleGeometry(0.061, 0.26, 6, 12), skinMat);
    thigh.position.y = -0.25;
    thigh.castShadow = true;
    hip.add(thigh);

    knee.position.set(0, -0.44, 0);
    hip.add(knee);

    const kneeCap = new Mesh(new SphereGeometry(0.052, 10, 8), skinMat);
    knee.add(kneeCap);

    // Tapered athletic calf musculature
    const calf = new Mesh(new CylinderGeometry(0.052, 0.036, 0.28, 12), skinMat);
    calf.position.y = -0.15;
    calf.castShadow = true;
    knee.add(calf);

    const sock = new Mesh(new CylinderGeometry(0.042, 0.037, 0.145, 12), sockMat);
    sock.position.y = -0.345;
    knee.add(sock);

    const sockBand = new Mesh(new CylinderGeometry(0.043, 0.043, 0.018, 12), accentMat);
    sockBand.position.y = -0.285;
    knee.add(sockBand);

    ankle.position.set(0, -0.41, 0);
    knee.add(ankle);

    // Sculpted badminton court shoe split at the metatarsal ball (z = -0.115) for real toe-break push-off!
    const midsoleMat = new MeshStandardMaterial({ color: '#f8fafc', roughness: 0.6 });

    // Heel & midfoot (attached to ankle)
    const shoeUpper = new Mesh(new BoxGeometry(0.088, 0.054, 0.155), shoeMat);
    shoeUpper.position.set(0, -0.022, -0.035);
    shoeUpper.castShadow = true;
    ankle.add(shoeUpper);

    const midsole = new Mesh(new BoxGeometry(0.094, 0.016, 0.160), midsoleMat);
    midsole.position.set(0, -0.044, -0.035);
    ankle.add(midsole);

    const gumSole = new Mesh(new BoxGeometry(0.096, 0.008, 0.162), gumSoleMat);
    gumSole.position.set(0, -0.054, -0.035);
    ankle.add(gumSole);

    // Forefoot / toe-box (hinged on toe group at bottom sole plane y = -ANKLE_SOLE_Y, z = -0.115)
    toe.position.set(0, -LEG_IK.ANKLE_SOLE_Y, -0.115);
    ankle.add(toe);

    const toeBox = new Mesh(new SphereGeometry(0.044, 12, 8), shoeMat);
    toeBox.scale.set(1.0, 0.60, 1.18);
    toeBox.position.set(0, 0.028, -0.032);
    toeBox.castShadow = true;
    toe.add(toeBox);

    const foreMidsole = new Mesh(new BoxGeometry(0.092, 0.015, 0.082), midsoleMat);
    foreMidsole.position.set(0, 0.014, -0.038);
    toe.add(foreMidsole);

    const foreGumSole = new Mesh(new BoxGeometry(0.094, 0.008, 0.084), gumSoleMat);
    foreGumSole.position.set(0, 0.004, -0.038);
    toe.add(foreGumSole);
  }

  public applyPose(
    pose: SkeletonPose,
    grip: GripVisualState,
    _dt?: number,
    legIK?: LegIKFrame,
    armIK?: ArmIKTarget
  ): void {
    this.hips.position.set(pose.hipOffsetX, this.standingHipY + pose.hipOffsetY, pose.hipOffsetZ);
    this.hips.rotation.set(pose.hipsRot[0], pose.hipsRot[1], pose.hipsRot[2]);
    this.spine.rotation.set(pose.spineRot[0], pose.spineRot[1], pose.spineRot[2]);
    this.chest.rotation.set(pose.chestRot[0], pose.chestRot[1], pose.chestRot[2]);
    this.head.rotation.set(pose.headRot[0], pose.headRot[1], pose.headRot[2]);

    // Authentic scapulohumeral rhythm: clavicles elevate & protract naturally with arm motion
    const rElevate = MathUtils.clamp((pose.rShoulderRot[0] - 0.5) * 0.16, -0.08, 0.34);
    const rProtract = MathUtils.clamp(pose.rShoulderRot[0] * 0.10 + pose.rShoulderRot[1] * 0.18, -0.18, 0.22);
    this.rClavicle.rotation.set(0, rProtract, rElevate);

    const lElevate = MathUtils.clamp((pose.lShoulderRot[0] - 0.5) * 0.16, -0.08, 0.30);
    const lProtract = MathUtils.clamp(pose.lShoulderRot[0] * 0.10 - pose.lShoulderRot[1] * 0.18, -0.18, 0.22);
    this.lClavicle.rotation.set(0, -lProtract, -lElevate);

    this.rShoulder.rotation.set(pose.rShoulderRot[0], pose.rShoulderRot[1], pose.rShoulderRot[2]);
    this.rElbow.rotation.set(pose.rElbowFlex, 0, 0);
    this.rForearmTwist.rotation.set(0, pose.rForearmTwist, 0);
    this.rWrist.rotation.set(pose.rWristRot[0], pose.rWristRot[1], pose.rWristRot[2]);

    this.lShoulder.rotation.set(pose.lShoulderRot[0], pose.lShoulderRot[1], pose.lShoulderRot[2]);
    this.lElbow.rotation.set(pose.lElbowFlex, 0, 0);
    this.lWrist.rotation.set(pose.lWristRot[0], pose.lWristRot[1], pose.lWristRot[2]);

    // Base FK legs (always kept as fallback & for airborne swings like Jump Smash)
    this.rHip.rotation.set(pose.rHipRot[0], pose.rHipRot[1], pose.rHipRot[2]);
    this.rKnee.rotation.set(-pose.rKneeFlex, 0, 0);
    this.rAnkle.rotation.set(pose.rAnkleRot, 0, 0);

    this.lHip.rotation.set(pose.lHipRot[0], pose.lHipRot[1], pose.lHipRot[2]);
    this.lKnee.rotation.set(-pose.lKneeFlex, 0, 0);
    this.lAnkle.rotation.set(pose.lAnkleRot, 0, 0);

    // Grounded 2-bone Leg IK with 3-DOF level ankle (eliminates foot sliding & knife-edge shoe tilt!)
    if (legIK && legIK.weight > 0.01) {
      this.root.updateMatrixWorld(true);
      this.hips.getWorldQuaternion(this._hipsWorldQuat);

      this._rHipSocketWorld.set(LEG_IK.HIP_SOCKET_X, LEG_IK.HIP_SOCKET_Y, 0).applyMatrix4(this.hips.matrixWorld);
      this._lHipSocketWorld.set(-LEG_IK.HIP_SOCKET_X, LEG_IK.HIP_SOCKET_Y, 0).applyMatrix4(this.hips.matrixWorld);

      const w = Math.min(1, Math.max(0, legIK.weight));
      const hipDrop = computeClampedHipDrop(
        this._rHipSocketWorld,
        this._lHipSocketWorld,
        legIK.left,
        legIK.right
      );
      if (hipDrop > 1e-4) {
        this.hips.position.y -= hipDrop * w;
        this.hips.updateMatrixWorld(true);
        this._rHipSocketWorld.set(LEG_IK.HIP_SOCKET_X, LEG_IK.HIP_SOCKET_Y, 0).applyMatrix4(this.hips.matrixWorld);
        this._lHipSocketWorld.set(-LEG_IK.HIP_SOCKET_X, LEG_IK.HIP_SOCKET_Y, 0).applyMatrix4(this.hips.matrixWorld);
      }

      const rSol = solveTwoBoneLegIK(this._rHipSocketWorld, this._hipsWorldQuat, legIK.right, true);
      const lSol = solveTwoBoneLegIK(this._lHipSocketWorld, this._hipsWorldQuat, legIK.left, false);
      if (w >= 0.99) {
        this.rHip.quaternion.copy(rSol.hipQuat);
        this.rKnee.rotation.set(-rSol.kneeFlex, 0, 0);
        this.rAnkle.quaternion.copy(rSol.ankleQuat);

        this.lHip.quaternion.copy(lSol.hipQuat);
        this.lKnee.rotation.set(-lSol.kneeFlex, 0, 0);
        this.lAnkle.quaternion.copy(lSol.ankleQuat);
      } else {
        this.rHip.quaternion.slerp(rSol.hipQuat, w);
        this.rKnee.rotation.x += (-rSol.kneeFlex - this.rKnee.rotation.x) * w;
        this.rAnkle.quaternion.slerp(rSol.ankleQuat, w);

        this.lHip.quaternion.slerp(lSol.hipQuat, w);
        this.lKnee.rotation.x += (-lSol.kneeFlex - this.lKnee.rotation.x) * w;
        this.lAnkle.quaternion.slerp(lSol.ankleQuat, w);
      }
      // Metatarsal toe-break keeps forefoot flat on court while heel lifts during push-off & lunge drag
      this.rToe.rotation.set(MathUtils.clamp(-legIK.right.footPitch * 0.82, 0, 0.52), 0, 0);
      this.lToe.rotation.set(MathUtils.clamp(-legIK.left.footPitch * 0.82, 0, 0.52), 0, 0);
      void this._unusedMat;
    } else {
      // Counter-flex forefoot in FK poses before ground-plane sole clamping
      this.rToe.rotation.set(MathUtils.clamp(-pose.rAnkleRot * 0.72, 0, 0.48), 0, 0);
      this.lToe.rotation.set(MathUtils.clamp(-pose.lAnkleRot * 0.72, 0, 0.48), 0, 0);
      // Prevent any FK stroke keyframe, interpolated frame, or video-tracked pose from clipping shoes below the court mat (y = 0)
      this.root.updateMatrixWorld(true);
      let minSoleY = Infinity;
      const ankles = [this.rAnkle, this.lAnkle];
      const toes = [this.rToe, this.lToe];
      for (let a = 0; a < 2; a++) {
        const mat = ankles[a].matrixWorld;
        for (const cx of [-0.048, 0.048]) {
          for (const cz of [-0.115, 0.046]) {
            this._soleCorner.set(cx, -LEG_IK.ANKLE_SOLE_Y, cz).applyMatrix4(mat);
            if (this._soleCorner.y < minSoleY) minSoleY = this._soleCorner.y;
          }
        }
        const tMat = toes[a].matrixWorld;
        for (const cx of [-0.047, 0.047]) {
          for (const cz of [-0.080, 0]) {
            this._soleCorner.set(cx, 0, cz).applyMatrix4(tMat);
            if (this._soleCorner.y < minSoleY) minSoleY = this._soleCorner.y;
          }
        }
      }
      if (minSoleY < 0) {
        this.hips.position.y -= minSoleY;
        this.hips.updateMatrixWorld(true);
      }
      // Body floor guard for full-stretch diving saves (keeps hips, chest, knees & brace hand above mat)
      let minBodyY = Infinity;
      this.hips.getWorldPosition(this._soleCorner);
      minBodyY = Math.min(minBodyY, this._soleCorner.y - 0.12);
      this.chest.getWorldPosition(this._soleCorner);
      minBodyY = Math.min(minBodyY, this._soleCorner.y - 0.14);
      this.head.getWorldPosition(this._soleCorner);
      minBodyY = Math.min(minBodyY, this._soleCorner.y - 0.13);
      this.rKnee.getWorldPosition(this._soleCorner);
      minBodyY = Math.min(minBodyY, this._soleCorner.y - 0.06);
      this.lKnee.getWorldPosition(this._soleCorner);
      minBodyY = Math.min(minBodyY, this._soleCorner.y - 0.06);
      this.lWrist.getWorldPosition(this._soleCorner);
      minBodyY = Math.min(minBodyY, this._soleCorner.y - 0.04);
      if (minBodyY < 0.015) {
        this.hips.position.y += 0.015 - minBodyY;
        this.hips.updateMatrixWorld(true);
      }
    }

    // Apply octagonal handle rotation & inward finger curls (-Z curls right-hand fingers INWARD)
    this.racket.handlePivot.rotation.copy(grip.racketEuler);
    this.thumbBase.rotation.set(grip.thumbBase[0], grip.thumbBase[1], grip.thumbBase[2]);
    this.thumbTip.rotation.set(grip.thumbTip[0], grip.thumbTip[1], grip.thumbTip[2]);
    this.indexBase.rotation.set(0, 0, -grip.indexCurl * 0.62);
    this.indexTip.rotation.set(0, 0, -grip.indexCurl * 0.58);
    this.lowerFingers.rotation.set(0, 0, -grip.lowerFingersCurl * 0.85);

    // Analytical 2-Bone Right-Arm IK (places racket sweet spot on live contact point cleanly)
    if (armIK && armIK.weight > 0.01) {
      const w = MathUtils.clamp(armIK.weight, 0, 1);
      this.root.updateMatrixWorld(true);
      this.rShoulder.getWorldPosition(this._armShoulderWorld);
      this.rWrist.getWorldPosition(this._armHandWorld);
      this.racket.headPoint.getWorldPosition(this._armHeadWorld);
      this._qRootInv.copy(this.root.quaternion).invert();
      this.rWrist.getWorldQuaternion(this._qParentWorld);
      this._qHandChar.copy(this._qRootInv).multiply(this._qParentWorld);

      const sol = solveTwoBoneArmIK(
        this._armShoulderWorld,
        this._armHandWorld,
        this._armHeadWorld,
        this.root.quaternion,
        this._qHandChar,
        armIK,
        this.armDims,
        pose.rForearmTwist
      );

      this.rClavicle.getWorldQuaternion(this._qParentWorld);
      this._qTargetLocal.copy(this._qRootInv).multiply(this._qParentWorld).invert().multiply(sol.upperArmCharQuat);
      this.rShoulder.quaternion.slerp(this._qTargetLocal, w);

      this.rElbow.rotation.x = MathUtils.lerp(this.rElbow.rotation.x, sol.elbowFlex, w);
      const targetTwist = armIK.forearmTwist ?? pose.rForearmTwist;
      this.rForearmTwist.rotation.y = MathUtils.lerp(this.rForearmTwist.rotation.y, targetTwist, w);

      this.rShoulder.updateMatrixWorld(true);
      this.rForearmTwist.getWorldQuaternion(this._qParentWorld);
      this._qTargetLocal.copy(this._qRootInv).multiply(this._qParentWorld).invert().multiply(sol.handCharQuat);
      this.rWrist.quaternion.slerp(this._qTargetLocal, w);
      this.rWrist.updateMatrixWorld(true);
    }
  }

  public getRacketHeadWorldPosition(): Vector3 {
    this.racket.headPoint.getWorldPosition(this._worldPos);
    return this._worldPos.clone();
  }

  public getRacketHeadWorldTransform(outPos: Vector3, outQuat: Quaternion): void {
    this.racket.headPoint.getWorldPosition(outPos);
    this.racket.headPoint.getWorldQuaternion(outQuat);
  }

  public getRacketHandWorldPosition(): Vector3 {
    this.rWrist.getWorldPosition(this._worldPos);
    return this._worldPos.clone();
  }

  public getLeftHandWorldPosition(): Vector3 {
    this.root.updateMatrixWorld(true);
    this._soleCorner.set(0, -0.07, 0).applyMatrix4(this.lWrist.matrixWorld);
    return this._soleCorner.clone();
  }

  public getRightShoulderWorldPosition(): Vector3 {
    this.root.updateMatrixWorld(true);
    this.rShoulder.getWorldPosition(this._worldPos);
    return this._worldPos.clone();
  }

  public getRacketWorldPoint(out: Vector3): Vector3 {
    this.racket.headPoint.getWorldPosition(out);
    return out;
  }

  public getJointWorldPositions(): Partial<Record<OverlayJointKey, Vector3>> {
    this.root.updateMatrixWorld(true);
    const out: Partial<Record<OverlayJointKey, Vector3>> = {};
    const add = (k: OverlayJointKey, obj: Group) => {
      out[k] = obj.getWorldPosition(new Vector3());
    };
    add('hips', this.hips);
    add('spine', this.spine);
    add('chest', this.chest);
    add('head', this.head);
    add('lShoulder', this.lShoulder);
    add('lElbow', this.lElbow);
    add('lWrist', this.lWrist);
    add('rShoulder', this.rShoulder);
    add('rElbow', this.rElbow);
    add('rWrist', this.rWrist);
    add('lHip', this.lHip);
    add('lKnee', this.lKnee);
    add('lAnkle', this.lAnkle);
    add('lToe', this.lToe);
    add('rHip', this.rHip);
    add('rKnee', this.rKnee);
    add('rAnkle', this.rAnkle);
    add('rToe', this.rToe);
    return out;
  }

  public setAppearance(palette: RigAppearancePalette): void {
    const nextTex = createJerseyTexture(this.isOpponent, palette);
    this.jerseyMat.map = nextTex;
    this.jerseyMat.needsUpdate = true;
    this.currentJerseyTex.dispose();
    this.currentJerseyTex = nextTex;
    this.sleeveMat.color.set(palette.jerseyTop);
    this.accentMat.color.set(palette.jerseyAccent);
    this.rShoeMat.color.set(palette.shoeColor);
    this.lShoeMat.color.set(palette.jerseyAccent);
    this.racket.setPalette({
      frameColor: palette.frameColor,
      tipColor: palette.tipColor,
      gripColor: palette.gripColor,
    });
  }

  public setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  public dispose(): void {
    this.scene.remove(this.root);
  }
}
