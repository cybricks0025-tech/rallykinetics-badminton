import {
  BufferAttribute,
  BufferGeometry,
  BoxGeometry,
  CanvasTexture,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Scene,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
} from 'three';

export interface RacketPalette {
  frameColor: string;
  tipColor: string;
  gripColor: string;
}

export interface RacketAssembly {
  root: Group;
  handlePivot: Group;
  headPoint: Group;
  tipPoint: Group;
  throatPoint: Group;
  setPalette: (palette: RacketPalette) => void;
}

function createStringBedTexture(): CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(248, 250, 252, 0.72)';
  ctx.lineWidth = 2;
  const lines = 16;
  const step = size / lines;
  for (let i = 1; i < lines; i++) {
    const p = i * step;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  // Iconic subtle stencil logo stripe on strings
  ctx.strokeStyle = 'rgba(14, 165, 233, 0.55)';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.arc(size * 0.5, size * 0.52, size * 0.22, 0, Math.PI * 2);
  ctx.stroke();

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/**
 * Shared detailed isometric badminton racket (0.68m total).
 * String bed lies in local YZ plane (narrow frame edge faces ±Z, string face normal ±X).
 * - GREEN bevel line at (0, 0.05, +0.016): aligns UP into thumb-index V in forehand_v.
 * - GOLD bevel pad at (+0.016, 0.05, 0): rotates UP directly under thumb pad in backhand_thumb.
 */
export function buildDetailedRacket(isOpponent = false): RacketAssembly {
  const root = new Group();
  root.name = 'racketRoot';

  const handlePivot = new Group();
  handlePivot.name = 'racketHandlePivot';
  root.add(handlePivot);

  const gripMat = new MeshStandardMaterial({ color: '#1e293b', roughness: 0.88 });
  const greenBevelMat = new MeshStandardMaterial({
    color: '#22c55e',
    emissive: '#15803d',
    emissiveIntensity: 0.42,
    roughness: 0.4,
  });
  const goldBevelMat = new MeshStandardMaterial({
    color: '#fbbf24',
    emissive: '#b45309',
    emissiveIntensity: 0.42,
    roughness: 0.4,
  });
  const carbonMat = new MeshStandardMaterial({
    color: isOpponent ? '#334155' : '#0f172a',
    roughness: 0.3,
    metalness: 0.65,
  });
  const frameMat = new MeshStandardMaterial({
    color: isOpponent ? '#f97316' : '#0ea5e9',
    roughness: 0.28,
    metalness: 0.55,
  });

  // Butt cap
  const cap = new Mesh(new CylinderGeometry(0.018, 0.02, 0.016, 8), carbonMat);
  cap.position.y = -0.04;
  handlePivot.add(cap);

  // Octagonal handle (8 radial segments!)
  const handle = new Mesh(new CylinderGeometry(0.0155, 0.0165, 0.17, 8), gripMat);
  handle.position.y = 0.05;
  handle.castShadow = true;
  handlePivot.add(handle);

  // 1. GREEN narrow front bevel marker → Forehand V-Grip alignment
  const vMarker = new Mesh(new BoxGeometry(0.006, 0.16, 0.005), greenBevelMat);
  vMarker.position.set(0, 0.05, 0.016);
  handlePivot.add(vMarker);

  // 2. GOLD wide flat side bevel marker → Backhand Thumb-Grip pressure pad
  const thumbMarker = new Mesh(new BoxGeometry(0.005, 0.15, 0.016), goldBevelMat);
  thumbMarker.position.set(0.016, 0.05, 0);
  handlePivot.add(thumbMarker);

  // Tapered cone
  const cone = new Mesh(new CylinderGeometry(0.006, 0.0155, 0.055, 10), carbonMat);
  cone.position.y = 0.16;
  handlePivot.add(cone);

  // Slim carbon shaft
  const shaft = new Mesh(new CylinderGeometry(0.0042, 0.0046, 0.24, 8), carbonMat);
  shaft.position.y = 0.305;
  shaft.castShadow = true;
  handlePivot.add(shaft);

  // T-joint
  const tJoint = new Mesh(new BoxGeometry(0.014, 0.018, 0.012), carbonMat);
  tJoint.position.y = 0.425;
  handlePivot.add(tJoint);

  // Isometric oval head frame rotated into local YZ plane
  const frame = new Mesh(new TorusGeometry(0.105, 0.0065, 8, 28), frameMat);
  frame.scale.set(0.95, 1.24, 0.85);
  frame.rotation.y = Math.PI / 2;
  frame.position.y = 0.555;
  frame.castShadow = true;
  handlePivot.add(frame);

  // Bright 12 o'clock tip accent for whip arc & pronation readability
  const tipAccentMat = new MeshStandardMaterial({
    color: '#facc15',
    emissive: '#ca8a04',
    emissiveIntensity: 0.35,
    roughness: 0.3,
  });
  const tipAccent = new Mesh(new BoxGeometry(0.014, 0.016, 0.05), tipAccentMat);
  tipAccent.position.set(0, 0.684, 0);
  handlePivot.add(tipAccent);

  // Translucent string bed with Yonex-style cross pattern aligned in local YZ plane
  const stringBed = new Mesh(
    new PlaneGeometry(0.19, 0.245),
    new MeshStandardMaterial({
      map: createStringBedTexture(),
      transparent: true,
      side: DoubleSide,
      roughness: 0.5,
    })
  );
  stringBed.rotation.y = Math.PI / 2;
  stringBed.position.y = 0.555;
  handlePivot.add(stringBed);

  // Sweet-spot, tip, and throat anchors
  const headPoint = new Group();
  headPoint.position.set(0, 0.555, 0);
  handlePivot.add(headPoint);

  const tipPoint = new Group();
  tipPoint.position.set(0, 0.684, 0);
  handlePivot.add(tipPoint);

  const throatPoint = new Group();
  throatPoint.position.set(0, 0.425, 0);
  handlePivot.add(throatPoint);

  const setPalette = (palette: RacketPalette): void => {
    frameMat.color.set(palette.frameColor);
    tipAccentMat.color.set(palette.tipColor);
    tipAccentMat.emissive.set(palette.tipColor).multiplyScalar(0.58);
    gripMat.color.set(palette.gripColor);
  };

  return { root, handlePivot, headPoint, tipPoint, throatPoint, setPalette };
}

const TRAIL_SEGMENTS = 18;

/**
 * Dynamic speed-reactive ribbon trail rendered behind the racket head during whip/smash swings.
 */
export class RacketSwingTrail {
  private readonly mesh: Mesh;
  private readonly positions: Float32Array;
  private readonly material: MeshBasicMaterial;
  private readonly tipHistory: Vector3[] = [];
  private readonly baseHistory: Vector3[] = [];
  private readonly prevHead = new Vector3();
  private hasPrev = false;
  private fadeOpacity = 0;

  constructor(scene: Scene) {
    // Each segment pair creates 2 triangles (6 vertices? Use indexed triangles: 2 verts per sample)
    this.positions = new Float32Array(TRAIL_SEGMENTS * 2 * 3);
    const indices: number[] = [];
    for (let i = 0; i < TRAIL_SEGMENTS - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }

    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(this.positions, 3));
    geom.setIndex(indices);
    geom.setDrawRange(0, 0);

    this.material = new MeshBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0,
      side: DoubleSide,
      depthWrite: false,
    });

    this.mesh = new Mesh(geom, this.material);
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  public clear(): void {
    this.tipHistory.length = 0;
    this.baseHistory.length = 0;
    this.hasPrev = false;
    this.fadeOpacity = 0;
    this.material.opacity = 0;
    this.mesh.geometry.setDrawRange(0, 0);
  }

  public update(dt: number, headPos: Vector3, handPos: Vector3, active: boolean): void {
    if (!active || dt <= 0.0001) {
      this.fadeOpacity = Math.max(0, this.fadeOpacity - dt * 5);
      this.material.opacity = this.fadeOpacity;
      return;
    }

    const speed = this.hasPrev ? headPos.distanceTo(this.prevHead) / dt : 0;
    this.prevHead.copy(headPos);
    this.hasPrev = true;

    if (speed > 8.0) {
      const inner = new Vector3().lerpVectors(handPos, headPos, 0.56);
      this.tipHistory.unshift(headPos.clone());
      this.baseHistory.unshift(inner);
      if (this.tipHistory.length > TRAIL_SEGMENTS) {
        this.tipHistory.pop();
        this.baseHistory.pop();
      }
      if (speed > 17.0) {
        this.material.color.set('#fbbf24'); // fiery gold for smashes!
      } else {
        this.material.color.set('#38bdf8'); // electric cyan for clears/drives!
      }
      this.fadeOpacity = Math.min(0.46, Math.max(this.fadeOpacity, (speed - 8) / 26));
    } else {
      this.fadeOpacity = Math.max(0, this.fadeOpacity - dt * 3.8);
      if (this.fadeOpacity <= 0.01 && this.tipHistory.length > 0) {
        this.tipHistory.length = 0;
        this.baseHistory.length = 0;
      }
    }

    const count = this.tipHistory.length;
    if (count < 2) {
      this.material.opacity = 0;
      this.mesh.geometry.setDrawRange(0, 0);
      return;
    }

    for (let i = 0; i < count; i++) {
      const t = this.tipHistory[i];
      const b = this.baseHistory[i];
      const idx = i * 6;
      this.positions[idx] = t.x;
      this.positions[idx + 1] = t.y;
      this.positions[idx + 2] = t.z;
      this.positions[idx + 3] = b.x;
      this.positions[idx + 4] = b.y;
      this.positions[idx + 5] = b.z;
    }

    const attr = this.mesh.geometry.getAttribute('position') as BufferAttribute;
    attr.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, (count - 1) * 6);
    this.material.opacity = this.fadeOpacity;
  }
}
