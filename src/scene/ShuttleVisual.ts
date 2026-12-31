import {
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Scene,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from 'three';
import { type ShotType, type TimingQuality } from '../config/constants.ts';

const TRAIL_POINTS = 48;

export class ShuttleVisual {
  public readonly group = new Group();
  private readonly skirtGroup = new Group();
  private readonly trailMesh: Mesh;
  private readonly trailPositions: Float32Array;
  private readonly trailMaterial: MeshBasicMaterial;
  private readonly shadowDisc: Mesh;
  private readonly _tangent = new Vector3();
  private readonly _side = new Vector3();
  private readonly _upVec = new Vector3(0, 1, 0);

  // Sweet-spot impact shockwave burst (kept hidden for clean realistic visuals)
  private readonly impactGroup = new Group();
  private readonly impactRing: Mesh;
  private readonly impactCore: Mesh;
  private readonly impactRingMat: MeshBasicMaterial;
  private readonly impactCoreMat: MeshBasicMaterial;

  constructor(scene: Scene, visualScale = 1.55) {
    // Detailed 16-feather shuttlecock oriented so -Y is cork nose (flight forward)
    const corkMat = new MeshStandardMaterial({ color: '#f8fafc', roughness: 0.45 });
    const bandMat = new MeshStandardMaterial({ color: '#10b981', roughness: 0.4 });
    const featherMat = new MeshStandardMaterial({
      color: '#f1f5f9',
      roughness: 0.55,
      side: DoubleSide,
    });
    const quillMat = new MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.5 });

    // Hemispherical cork base
    const cork = new Mesh(new SphereGeometry(0.0135, 16, 12), corkMat);
    cork.position.y = -0.025;
    cork.scale.set(1, 1.15, 1);
    cork.castShadow = true;
    this.group.add(cork);

    // Band collar around cork
    const band = new Mesh(new CylinderGeometry(0.014, 0.0135, 0.006, 16), bandMat);
    band.position.y = -0.014;
    this.group.add(band);

    // Elastic feather skirt group (subtly compresses radially at high smash speeds)
    this.group.add(this.skirtGroup);

    // 16 individual feather quills & vanes radiating upward (+Y)
    const featherCount = 16;
    for (let i = 0; i < featherCount; i++) {
      const angle = (i / featherCount) * Math.PI * 2;
      const pivot = new Group();
      pivot.rotation.y = angle;

      const tiltGroup = new Group();
      tiltGroup.position.set(0.011, -0.012, 0);
      tiltGroup.rotation.z = -0.34;

      const quill = new Mesh(new CylinderGeometry(0.0012, 0.0016, 0.062, 4), quillMat);
      quill.position.y = 0.031;
      tiltGroup.add(quill);

      const vane = new Mesh(new CylinderGeometry(0.0065, 0.0022, 0.044, 4, 1, true), featherMat);
      vane.scale.set(0.25, 1, 1.15);
      vane.position.set(0.001, 0.042, 0);
      vane.rotation.y = Math.PI / 2 + 0.12; // subtle overlap angle for spin
      tiltGroup.add(vane);

      pivot.add(tiltGroup);
      this.skirtGroup.add(pivot);
    }

    // Two stitched thread rings holding the feather skirt
    const threadMat = new MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.7 });
    const ring1 = new Mesh(new TorusGeometry(0.0195, 0.0012, 6, 20), threadMat);
    ring1.rotation.x = Math.PI / 2;
    ring1.position.y = 0.011;
    this.skirtGroup.add(ring1);

    const ring2 = new Mesh(new TorusGeometry(0.0265, 0.0011, 6, 20), threadMat);
    ring2.rotation.x = Math.PI / 2;
    ring2.position.y = 0.028;
    this.skirtGroup.add(ring2);

    this.group.scale.setScalar(visualScale);
    scene.add(this.group);

    // Ground contact shadow disc directly beneath shuttle (crucial depth cue!)
    this.shadowDisc = new Mesh(
      new CylinderGeometry(0.065, 0.065, 0.004, 16),
      new MeshBasicMaterial({
        color: '#020617',
        transparent: true,
        opacity: 0.48,
      })
    );
    this.shadowDisc.position.y = 0.008;
    scene.add(this.shadowDisc);

    // Smooth tapered 3D aerodynamic ribbon trail (visible from broadcast camera!)
    this.trailPositions = new Float32Array(TRAIL_POINTS * 2 * 3);
    const indices: number[] = [];
    for (let i = 0; i < TRAIL_POINTS - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
    const trailGeom = new BufferGeometry();
    trailGeom.setAttribute('position', new BufferAttribute(this.trailPositions, 3));
    trailGeom.setIndex(indices);
    trailGeom.setDrawRange(0, 0);
    this.trailMaterial = new MeshBasicMaterial({
      color: '#e0f2fe',
      transparent: true,
      opacity: 0.58,
      side: DoubleSide,
      depthWrite: false,
    });
    this.trailMesh = new Mesh(trailGeom, this.trailMaterial);
    this.trailMesh.frustumCulled = false;
    scene.add(this.trailMesh);

    // Reusable 3D sweet-spot impact burst (shockwave ring + flash core)
    this.impactRingMat = new MeshBasicMaterial({
      color: '#fbbf24',
      transparent: true,
      opacity: 0,
      side: DoubleSide,
      depthWrite: false,
    });
    this.impactRing = new Mesh(new TorusGeometry(0.16, 0.016, 8, 28), this.impactRingMat);
    this.impactGroup.add(this.impactRing);

    this.impactCoreMat = new MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.impactCore = new Mesh(new SphereGeometry(0.08, 12, 10), this.impactCoreMat);
    this.impactGroup.add(this.impactCore);

    this.impactGroup.visible = false;
    scene.add(this.impactGroup);
  }

  public triggerImpactBurst(
    _pos: Vector3,
    _shotType: ShotType,
    _quality: TimingQuality,
    _launchVel?: Vector3
  ): void {
    // Realistic minimal VFX: shockwave ring & flash burst intentionally disabled
    this.impactGroup.visible = false;
  }

  public updateEffects(_dt: number): void {
    if (this.impactGroup.visible) {
      this.impactGroup.visible = false;
    }
  }

  public sync(
    position: Vector3,
    quaternion: { x: number; y: number; z: number; w: number },
    history: Vector3[],
    speedKmh: number,
    active: boolean
  ): void {
    this.group.position.copy(position);
    this.group.quaternion.set(quaternion.x, quaternion.y, quaternion.z, quaternion.w);

    // Subtle physically grounded feather-skirt radial compression at high flight speeds
    const speedMs = speedKmh / 3.6;
    const comp = active ? 0.09 * ((speedMs * speedMs) / (speedMs * speedMs + 48 * 48)) : 0;
    this.skirtGroup.scale.set(1 - comp, 1 + comp * 0.45, 1 - comp);

    // Ground shadow scales subtly with height
    const h = Math.max(0, position.y);
    const s = 0.8 + Math.min(2.2, h * 0.25);
    this.shadowDisc.position.set(position.x, 0.008, position.z);
    this.shadowDisc.scale.set(s, 1, s);
    (this.shadowDisc.material as MeshBasicMaterial).opacity = Math.max(0.12, 0.52 - h * 0.06);

    // Update tapered 3D ribbon trail from history
    const count = Math.min(TRAIL_POINTS, history.length);
    const startIdx = history.length - count;
    if (count >= 2 && (active || count > 1)) {
      for (let i = 0; i < count; i++) {
        const p = history[startIdx + i];
        const pNext = i < count - 1 ? history[startIdx + i + 1] : p;
        const pPrev = i > 0 ? history[startIdx + i - 1] : p;
        this._tangent.subVectors(pNext, pPrev);
        if (this._tangent.lengthSq() < 1e-6) {
          this._tangent.set(0, 0, -1);
        } else {
          this._tangent.normalize();
        }
        this._side.crossVectors(this._tangent, this._upVec);
        if (this._side.lengthSq() < 1e-5) {
          this._side.set(1, 0, 0);
        } else {
          this._side.normalize();
        }
        const frac = count > 1 ? i / (count - 1) : 1; // 0 = oldest tail, 1 = shuttle
        const halfW = 0.0015 + frac * 0.009;
        const idx = i * 6;
        this.trailPositions[idx] = p.x + this._side.x * halfW;
        this.trailPositions[idx + 1] = p.y + this._side.y * halfW;
        this.trailPositions[idx + 2] = p.z + this._side.z * halfW;
        this.trailPositions[idx + 3] = p.x - this._side.x * halfW;
        this.trailPositions[idx + 4] = p.y - this._side.y * halfW;
        this.trailPositions[idx + 5] = p.z - this._side.z * halfW;
      }
      const attr = this.trailMesh.geometry.getAttribute('position') as BufferAttribute;
      attr.needsUpdate = true;
      this.trailMesh.geometry.setDrawRange(0, (count - 1) * 6);
    } else {
      this.trailMesh.geometry.setDrawRange(0, 0);
    }

    // Subtle neutral translucent white aerodynamic wisp (no flashy arcade colors)
    this.trailMaterial.color.set('#f8fafc');
    this.trailMaterial.opacity = speedKmh >= 180 ? 0.24 : 0.18;
  }
}
