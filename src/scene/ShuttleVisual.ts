import {
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Points,
  PointsMaterial,
  Scene,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from 'three';
import { type ShotType, type TimingQuality } from '../config/constants.ts';

const TRAIL_POINTS = 48;
const MOTE_COUNT = 8;
const _velDir = new Vector3();
const _zAxis = new Vector3(0, 0, 1);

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

  // Tasteful broadcast-grade impact ring & micro air-motes (non-flashy)
  private readonly impactGroup = new Group();
  private readonly impactRing: Mesh;
  private readonly impactRingMat: MeshBasicMaterial;
  private readonly impactMotes: Points;
  private readonly impactMoteMat: PointsMaterial;
  private readonly motePositions: Float32Array;
  private readonly moteVelocities: Float32Array;
  private impactTimer = 0;
  private impactDuration = 0.14;
  private impactIsSuper = false;
  private superTrailTimer = 0;
  private hiddenByUi = false;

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

    // Subtle acoustic air-compression ring + 8 micro feather/air motes (Super Smash only)
    this.impactRingMat = new MeshBasicMaterial({
      color: '#fde68a',
      transparent: true,
      opacity: 0,
      side: DoubleSide,
      depthWrite: false,
    });
    this.impactRing = new Mesh(new TorusGeometry(0.12, 0.0055, 8, 32), this.impactRingMat);
    this.impactGroup.add(this.impactRing);

    this.motePositions = new Float32Array(MOTE_COUNT * 3);
    this.moteVelocities = new Float32Array(MOTE_COUNT * 3);
    const moteGeo = new BufferGeometry();
    moteGeo.setAttribute('position', new BufferAttribute(this.motePositions, 3));
    this.impactMoteMat = new PointsMaterial({
      color: '#fef9c3',
      size: 0.024,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.impactMotes = new Points(moteGeo, this.impactMoteMat);
    this.impactMotes.frustumCulled = false;
    this.impactGroup.add(this.impactMotes);

    this.impactGroup.visible = false;
    scene.add(this.impactGroup);
  }

  public setVisible(visible: boolean): void {
    this.hiddenByUi = !visible;
    this.group.visible = visible;
    this.trailMesh.visible = visible;
    this.shadowDisc.visible = visible;
    if (!visible) {
      this.impactGroup.visible = false;
    }
  }

  public triggerImpactBurst(
    pos: Vector3,
    shotType: ShotType,
    quality: TimingQuality,
    launchVel?: Vector3,
    isSuperSmash = false
  ): void {
    if (this.hiddenByUi) return;
    if (!isSuperSmash && quality !== 'perfect') {
      this.impactGroup.visible = false;
      this.impactTimer = 0;
      return;
    }
    if (!isSuperSmash && shotType === 'net') {
      return;
    }

    this.impactGroup.position.copy(pos);
    if (launchVel && launchVel.lengthSq() > 1e-4) {
      _velDir.copy(launchVel).normalize();
      this.impactRing.quaternion.setFromUnitVectors(_zAxis, _velDir);
    } else {
      _velDir.set(0, 0, -1);
      this.impactRing.quaternion.identity();
    }

    this.impactIsSuper = isSuperSmash;
    this.impactDuration = isSuperSmash ? 0.19 : 0.11;
    this.impactTimer = this.impactDuration;
    this.impactGroup.visible = true;

    if (isSuperSmash) {
      this.impactRingMat.color.set('#fde68a');
      this.impactRingMat.opacity = 0.68;
      this.impactRing.scale.setScalar(0.42);
      this.superTrailTimer = 0.28;

      // Seed 8 subtle air/feather motes expanding gently along the smash cone
      const perpA = new Vector3().crossVectors(_velDir, this._upVec);
      if (perpA.lengthSq() < 1e-4) perpA.set(1, 0, 0);
      else perpA.normalize();
      const perpB = new Vector3().crossVectors(_velDir, perpA).normalize();
      for (let i = 0; i < MOTE_COUNT; i++) {
        const ang = (i / MOTE_COUNT) * Math.PI * 2 + Math.random() * 0.3;
        const radSpeed = 0.85 + Math.random() * 0.55;
        const fwdSpeed = 0.55 + Math.random() * 0.45;
        const idx = i * 3;
        this.motePositions[idx] = 0;
        this.motePositions[idx + 1] = 0;
        this.motePositions[idx + 2] = 0;
        this.moteVelocities[idx] =
          _velDir.x * fwdSpeed + (perpA.x * Math.cos(ang) + perpB.x * Math.sin(ang)) * radSpeed;
        this.moteVelocities[idx + 1] =
          _velDir.y * fwdSpeed + (perpA.y * Math.cos(ang) + perpB.y * Math.sin(ang)) * radSpeed;
        this.moteVelocities[idx + 2] =
          _velDir.z * fwdSpeed + (perpA.z * Math.cos(ang) + perpB.z * Math.sin(ang)) * radSpeed;
      }
      this.impactMotes.visible = true;
      this.impactMoteMat.opacity = 0.72;
      (this.impactMotes.geometry.getAttribute('position') as BufferAttribute).needsUpdate = true;
    } else {
      this.impactRingMat.color.set('#f8fafc');
      this.impactRingMat.opacity = 0.34;
      this.impactRing.scale.setScalar(0.38);
      this.impactMotes.visible = false;
      this.impactMoteMat.opacity = 0;
    }
  }

  public updateEffects(dt: number): void {
    if (this.superTrailTimer > 0) {
      this.superTrailTimer = Math.max(0, this.superTrailTimer - dt);
    }
    if (this.impactTimer <= 0) {
      if (this.impactGroup.visible) this.impactGroup.visible = false;
      return;
    }
    this.impactTimer = Math.max(0, this.impactTimer - dt);
    const t = 1 - this.impactTimer / Math.max(1e-4, this.impactDuration);
    const ease = 1 - Math.pow(1 - t, 2.4);

    if (this.impactIsSuper) {
      this.impactRing.scale.setScalar(0.42 + ease * 1.43);
      this.impactRingMat.opacity = 0.68 * (1 - t);
      for (let i = 0; i < MOTE_COUNT; i++) {
        const idx = i * 3;
        this.motePositions[idx] += this.moteVelocities[idx] * dt;
        this.motePositions[idx + 1] += this.moteVelocities[idx + 1] * dt;
        this.motePositions[idx + 2] += this.moteVelocities[idx + 2] * dt;
        this.moteVelocities[idx] *= 0.92;
        this.moteVelocities[idx + 1] *= 0.92;
        this.moteVelocities[idx + 2] *= 0.92;
      }
      (this.impactMotes.geometry.getAttribute('position') as BufferAttribute).needsUpdate = true;
      this.impactMoteMat.opacity = 0.72 * Math.max(0, 1 - t * 1.15);
    } else {
      this.impactRing.scale.setScalar(0.38 + ease * 0.77);
      this.impactRingMat.opacity = 0.34 * (1 - t);
    }

    if (this.impactTimer <= 0) {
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

    // Subtle aerodynamic wisp; briefly warms to champagne-gold on a Super Smash
    if (this.superTrailTimer > 0) {
      const f = this.superTrailTimer / 0.28;
      this.trailMaterial.color.set('#fef3c7');
      this.trailMaterial.opacity = 0.20 + f * 0.18;
    } else {
      this.trailMaterial.color.set('#f8fafc');
      this.trailMaterial.opacity = speedKmh >= 180 ? 0.24 : 0.18;
    }
  }
}
