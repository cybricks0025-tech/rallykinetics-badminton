import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Line,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  SphereGeometry,
  Vector3,
} from 'three';
import type { ICharacterRig, OverlayJointKey } from './RigAdapter.ts';

export interface JointAnglesReadout {
  elbowDeg: number | null;
  hipDeg: number | null;
  kneeDeg: number | null;
  ankleDeg: number | null;
}

export interface BiomechanicsOverlayOptions {
  showSkeleton: boolean;
  showAngles: boolean;
  showRacketTrail: boolean;
}

const ALL_JOINT_KEYS: OverlayJointKey[] = [
  'hips',
  'spine',
  'chest',
  'head',
  'lShoulder',
  'lElbow',
  'lWrist',
  'rShoulder',
  'rElbow',
  'rWrist',
  'lHip',
  'lKnee',
  'lAnkle',
  'lToe',
  'rHip',
  'rKnee',
  'rAnkle',
  'rToe',
];

const CYAN_LINKS: [OverlayJointKey, OverlayJointKey][] = [
  ['hips', 'spine'],
  ['spine', 'chest'],
  ['chest', 'head'],
  ['chest', 'lShoulder'],
  ['lShoulder', 'lElbow'],
  ['lElbow', 'lWrist'],
  ['hips', 'lHip'],
  ['lHip', 'lKnee'],
  ['lKnee', 'lAnkle'],
  ['lAnkle', 'lToe'],
];

const AMBER_LINKS: [OverlayJointKey, OverlayJointKey][] = [
  ['chest', 'rShoulder'],
  ['rShoulder', 'rElbow'],
  ['rElbow', 'rWrist'],
  ['hips', 'rHip'],
  ['rHip', 'rKnee'],
  ['rKnee', 'rAnkle'],
  ['rAnkle', 'rToe'],
];

const MAX_TRAIL_POINTS = 48;

const _vA = new Vector3();
const _vB = new Vector3();

function angleAtVertexDeg(
  a: Vector3 | undefined,
  vertex: Vector3 | undefined,
  b: Vector3 | undefined
): number | null {
  if (!a || !vertex || !b) return null;
  _vA.subVectors(a, vertex);
  _vB.subVectors(b, vertex);
  const lenA = _vA.length();
  const lenB = _vB.length();
  if (lenA < 1e-4 || lenB < 1e-4) return null;
  const cos = Math.max(-1, Math.min(1, _vA.dot(_vB) / (lenA * lenB)));
  const deg = (Math.acos(cos) * 180) / Math.PI;
  return Number.isFinite(deg) ? Math.max(0, Math.min(180, deg)) : null;
}

/** Pure biomechanical angle calculation from world-space joint positions (degrees, 0..180). */
export function computeJointAngles(
  joints: Partial<Record<OverlayJointKey, Vector3>>
): JointAnglesReadout {
  const elbowDeg = angleAtVertexDeg(joints.rShoulder, joints.rElbow, joints.rWrist);
  const hipDeg = angleAtVertexDeg(joints.chest, joints.rHip, joints.rKnee);
  const kneeDeg = angleAtVertexDeg(joints.rHip, joints.rKnee, joints.rAnkle);

  let ankleDeg = angleAtVertexDeg(joints.rKnee, joints.rAnkle, joints.rToe);
  if (ankleDeg === null && joints.rKnee && joints.rAnkle) {
    const forward = new Vector3(joints.rAnkle.x, joints.rAnkle.y, joints.rAnkle.z - 0.14);
    ankleDeg = angleAtVertexDeg(joints.rKnee, joints.rAnkle, forward);
  }

  return { elbowDeg, hipDeg, kneeDeg, ankleDeg };
}

/** Returns human-readable badminton court zone relative to the athlete's facing side. */
export function getCourtZoneLabel(pos: Vector3, facingSign: 1 | -1 = 1): string {
  const depth = pos.z * facingSign;
  const lat = pos.x * facingSign;
  const depthLabel = depth < 2.35 ? '前場' : depth < 4.45 ? '中場' : '後場';
  const sideLabel = lat < -0.25 ? '左' : lat > 0.25 ? '右' : '';
  return `${sideLabel}${depthLabel}`;
}

/**
 * 3D Biomechanics Overlay rendered during 360° slow-motion replay:
 * - Cyan torso/left-side & amber racket-arm/right-leg live skeleton segments
 * - Crisp white joint spheres (depthTest: false so skeleton stays readable over kits)
 * - Bright yellow-lime 3D racket-head swing arc trail + tip sphere
 */
export class BiomechanicsOverlay {
  public readonly group = new Group();

  private readonly cyanPositions = new Float32Array(CYAN_LINKS.length * 2 * 3);
  private readonly amberPositions = new Float32Array(AMBER_LINKS.length * 2 * 3);
  private readonly cyanGeo = new BufferGeometry();
  private readonly amberGeo = new BufferGeometry();
  private readonly cyanLines: LineSegments;
  private readonly amberLines: LineSegments;
  private readonly skeletonGroup = new Group();
  private readonly jointSpheres = new Map<OverlayJointKey, Mesh>();

  private readonly trailPositions = new Float32Array(MAX_TRAIL_POINTS * 3);
  private readonly trailGeo = new BufferGeometry();
  private readonly trailLine: Line;
  private readonly trailTip: Mesh;
  private readonly trailGroup = new Group();

  private options: BiomechanicsOverlayOptions = {
    showSkeleton: true,
    showAngles: true,
    showRacketTrail: true,
  };

  constructor(scene: { add: (obj: Group) => void }) {
    this.group.renderOrder = 90;
    this.group.visible = false;

    this.cyanGeo.setAttribute('position', new BufferAttribute(this.cyanPositions, 3));
    this.cyanLines = new LineSegments(
      this.cyanGeo,
      new LineBasicMaterial({
        color: '#38bdf8',
        transparent: true,
        opacity: 0.94,
        depthTest: false,
        depthWrite: false,
      })
    );
    this.cyanLines.renderOrder = 91;
    this.cyanLines.frustumCulled = false;

    this.amberGeo.setAttribute('position', new BufferAttribute(this.amberPositions, 3));
    this.amberLines = new LineSegments(
      this.amberGeo,
      new LineBasicMaterial({
        color: '#fb923c',
        transparent: true,
        opacity: 0.96,
        depthTest: false,
        depthWrite: false,
      })
    );
    this.amberLines.renderOrder = 92;
    this.amberLines.frustumCulled = false;

    this.skeletonGroup.add(this.cyanLines, this.amberLines);

    const sphereGeo = new SphereGeometry(0.022, 8, 6);
    const sphereMat = new MeshBasicMaterial({
      color: '#f8fafc',
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.95,
    });
    for (const key of ALL_JOINT_KEYS) {
      const m = new Mesh(sphereGeo, sphereMat);
      m.renderOrder = 93;
      m.visible = false;
      m.frustumCulled = false;
      this.jointSpheres.set(key, m);
      this.skeletonGroup.add(m);
    }

    this.trailGeo.setAttribute('position', new BufferAttribute(this.trailPositions, 3));
    this.trailGeo.setDrawRange(0, 0);
    this.trailLine = new Line(
      this.trailGeo,
      new LineBasicMaterial({
        color: '#bef264',
        transparent: true,
        opacity: 0.96,
        depthTest: false,
        depthWrite: false,
      })
    );
    this.trailLine.renderOrder = 94;
    this.trailLine.frustumCulled = false;

    this.trailTip = new Mesh(
      new SphereGeometry(0.032, 10, 8),
      new MeshBasicMaterial({
        color: '#d9f99d',
        depthTest: false,
        depthWrite: false,
      })
    );
    this.trailTip.renderOrder = 95;
    this.trailTip.visible = false;
    this.trailTip.frustumCulled = false;

    this.trailGroup.add(this.trailLine, this.trailTip);
    this.group.add(this.skeletonGroup, this.trailGroup);
    scene.add(this.group);
  }

  public setOptions(opts: Partial<BiomechanicsOverlayOptions>): void {
    this.options = { ...this.options, ...opts };
  }

  public getOptions(): BiomechanicsOverlayOptions {
    return { ...this.options };
  }

  public hide(): void {
    this.group.visible = false;
  }

  public update(
    visible: boolean,
    rig: ICharacterRig | null,
    racketTrailPoints: Vector3[]
  ): JointAnglesReadout {
    const empty: JointAnglesReadout = {
      elbowDeg: null,
      hipDeg: null,
      kneeDeg: null,
      ankleDeg: null,
    };
    if (!visible || !rig || (!this.options.showSkeleton && !this.options.showAngles && !this.options.showRacketTrail)) {
      this.group.visible = false;
      return empty;
    }

    this.group.visible = true;
    const joints = rig.getJointWorldPositions ? rig.getJointWorldPositions() : {};
    const angles = computeJointAngles(joints);

    // Update 3D live skeleton overlay
    this.skeletonGroup.visible = this.options.showSkeleton;
    if (this.options.showSkeleton) {
      let cIdx = 0;
      for (const [aKey, bKey] of CYAN_LINKS) {
        const a = joints[aKey];
        const b = joints[bKey];
        if (!a || !b) continue;
        this.cyanPositions[cIdx++] = a.x;
        this.cyanPositions[cIdx++] = a.y;
        this.cyanPositions[cIdx++] = a.z;
        this.cyanPositions[cIdx++] = b.x;
        this.cyanPositions[cIdx++] = b.y;
        this.cyanPositions[cIdx++] = b.z;
      }
      this.cyanGeo.setDrawRange(0, cIdx / 3);
      (this.cyanGeo.attributes.position as BufferAttribute).needsUpdate = true;

      let aIdx = 0;
      for (const [aKey, bKey] of AMBER_LINKS) {
        const a = joints[aKey];
        const b = joints[bKey];
        if (!a || !b) continue;
        this.amberPositions[aIdx++] = a.x;
        this.amberPositions[aIdx++] = a.y;
        this.amberPositions[aIdx++] = a.z;
        this.amberPositions[aIdx++] = b.x;
        this.amberPositions[aIdx++] = b.y;
        this.amberPositions[aIdx++] = b.z;
      }
      this.amberGeo.setDrawRange(0, aIdx / 3);
      (this.amberGeo.attributes.position as BufferAttribute).needsUpdate = true;

      for (const key of ALL_JOINT_KEYS) {
        const sphere = this.jointSpheres.get(key)!;
        const pos = joints[key];
        if (pos) {
          sphere.visible = true;
          sphere.position.copy(pos);
        } else {
          sphere.visible = false;
        }
      }
    }

    // Update 3D racket-head swing arc trail
    const showTrail = this.options.showRacketTrail && racketTrailPoints.length >= 2;
    this.trailGroup.visible = showTrail;
    if (showTrail) {
      const start = Math.max(0, racketTrailPoints.length - MAX_TRAIL_POINTS);
      const count = racketTrailPoints.length - start;
      for (let i = 0; i < count; i++) {
        const pt = racketTrailPoints[start + i];
        this.trailPositions[i * 3] = pt.x;
        this.trailPositions[i * 3 + 1] = pt.y;
        this.trailPositions[i * 3 + 2] = pt.z;
      }
      this.trailGeo.setDrawRange(0, count);
      (this.trailGeo.attributes.position as BufferAttribute).needsUpdate = true;
      const tip = racketTrailPoints[racketTrailPoints.length - 1];
      this.trailTip.visible = true;
      this.trailTip.position.copy(tip);
    } else {
      this.trailTip.visible = false;
    }

    return angles;
  }
}
