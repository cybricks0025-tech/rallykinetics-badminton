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
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const lines = 22;
  const step = size / lines;
  // Crisp main & cross braided strings with subtle dual-tone crossings
  for (let i = 1; i < lines; i++) {
    const p = i * step;
    ctx.strokeStyle = 'rgba(241, 245, 249, 0.78)';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(226, 232, 240, 0.72)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  // Crisp subtle stencil logo stripe on strings
  ctx.strokeStyle = 'rgba(14, 165, 233, 0.62)';
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.arc(size * 0.5, size * 0.52, size * 0.22, 0, Math.PI * 2);
  ctx.stroke();

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/** 256×256 spiral PU overgrip wrap texture + bump map for close-up handle realism. */
function createOvergripTexture(): { map: CanvasTexture; bumpMap: CanvasTexture } {
  const size = 256;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;
  cCtx.fillStyle = '#e5e7eb';
  cCtx.fillRect(0, 0, size, size);

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;
  bCtx.fillStyle = 'rgb(138,138,138)';
  bCtx.fillRect(0, 0, size, size);

  // Diagonal overlapping spiral wrap seams
  for (let y = -size; y < size * 2; y += 36) {
    cCtx.strokeStyle = 'rgba(15, 23, 42, 0.34)';
    cCtx.lineWidth = 4;
    cCtx.beginPath();
    cCtx.moveTo(0, y);
    cCtx.lineTo(size, y + 64);
    cCtx.stroke();

    cCtx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    cCtx.lineWidth = 2;
    cCtx.beginPath();
    cCtx.moveTo(0, y + 3);
    cCtx.lineTo(size, y + 67);
    cCtx.stroke();

    bCtx.strokeStyle = 'rgb(64,64,64)';
    bCtx.lineWidth = 4.5;
    bCtx.beginPath();
    bCtx.moveTo(0, y);
    bCtx.lineTo(size, y + 64);
    bCtx.stroke();
  }

  // Fine tactile PU micro-pores
  let seed = 918273;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 1800; i++) {
    const px = next() * size;
    const py = next() * size;
    cCtx.fillStyle = 'rgba(15,23,42,0.06)';
    cCtx.fillRect(px, py, 2, 2);
    bCtx.fillStyle = 'rgb(104,104,104)';
    bCtx.fillRect(px, py, 2, 2);
  }

  const map = new CanvasTexture(cCanvas);
  map.colorSpace = SRGBColorSpace;
  const bumpMap = new CanvasTexture(bCanvas);
  return { map, bumpMap };
}

/** 128×128 3K diagonal carbon-fiber weave map + roughness map for shaft, T-joint & butt cap. */
function createCarbonWeaveTexture(): { map: CanvasTexture; roughnessMap: CanvasTexture } {
  const size = 128;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;
  const rCanvas = document.createElement('canvas');
  rCanvas.width = size;
  rCanvas.height = size;
  const rCtx = rCanvas.getContext('2d')!;

  const cell = 8;
  for (let y = 0; y < size; y += cell) {
    for (let x = 0; x < size; x += cell) {
      const diag = ((x / cell + y / cell) & 1) === 0;
      cCtx.fillStyle = diag ? '#e2e8f0' : '#8b95a5';
      cCtx.fillRect(x, y, cell, cell);
      rCtx.fillStyle = diag ? 'rgb(64,64,64)' : 'rgb(112,112,112)';
      rCtx.fillRect(x, y, cell, cell);
    }
  }

  const map = new CanvasTexture(cCanvas);
  map.colorSpace = SRGBColorSpace;
  const roughnessMap = new CanvasTexture(rCanvas);
  return { map, roughnessMap };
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

  const gripMaps = createOvergripTexture();
  const carbonMaps = createCarbonWeaveTexture();
  const gripMat = new MeshStandardMaterial({
    color: '#1e293b',
    map: gripMaps.map,
    bumpMap: gripMaps.bumpMap,
    bumpScale: 0.0025,
    roughness: 0.86,
  });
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
    map: carbonMaps.map,
    roughnessMap: carbonMaps.roughnessMap,
    roughness: 0.92,
    metalness: 0.68,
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
