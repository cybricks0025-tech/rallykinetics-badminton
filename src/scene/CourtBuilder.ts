import {
  AdditiveBlending,
  AmbientLight,
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  FogExp2,
  Group,
  HemisphereLight,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PMREMGenerator,
  PlaneGeometry,
  Points,
  PointsMaterial,
  RepeatWrapping,
  RingGeometry,
  Scene,
  SphereGeometry,
  SpotLight,
  SRGBColorSpace,
  Vector3,
  type WebGLRenderer,
} from 'three';
import { COURT, getNetHeightAtX } from '../config/constants.ts';

export type SweetSpotVisualState = 'off' | 'approaching' | 'sweet_spot' | 'super_smash' | 'late';

export interface CourtVisualRefs {
  group: Group;
  landingMarker: Group;
  landingRing: Mesh;
  aimReticle: Group;
  updateLandingMarker: (
    pos: Vector3 | null,
    urgency: number,
    isIn: boolean,
    inSweetSpot?: boolean,
    sweetSpotState?: SweetSpotVisualState,
    ringProgress?: number
  ) => void;
  updateAimReticle: (pos: Vector3 | null, active: boolean) => void;
  updateArena: (dt: number) => void;
  triggerNetRipple: (hitX: number, hitY: number, dirZ: number, strength?: number) => void;
  setHelpersVisible: (visible: boolean) => void;
  setCourtEndsSwapped: (swapped: boolean) => void;
  isCourtEndsSwapped: () => boolean;
}

// Deterministic pseudo-random helper for clean consistent arena detail
function seededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Bakes a lightweight procedural BWF indoor stadium environment map via PMREMGenerator
 * so PVC court mats, brushed metal posts, racket frames, and sneakers catch authentic arena glints.
 */
function createArenaEnvironment(renderer: WebGLRenderer): ReturnType<PMREMGenerator['fromScene']> {
  const pmrem = new PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new Scene();
  envScene.background = new Color('#050b16');

  const disposables: { dispose: () => void }[] = [];
  const track = <T extends { dispose: () => void }>(d: T): T => {
    disposables.push(d);
    return d;
  };

  // Dark stadium dome enclosure
  const domeGeo = track(new SphereGeometry(26, 20, 14));
  const domeMat = track(new MeshBasicMaterial({ color: '#071222', side: BackSide }));
  envScene.add(new Mesh(domeGeo, domeMat));

  // Soft emerald court bounce floor
  const floorGeo = track(new PlaneGeometry(18, 22));
  const floorMat = track(new MeshBasicMaterial({ color: '#0e5b46' }));
  const floor = new Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -4;
  envScene.add(floor);

  // 6 warm-white overhead LED stadium light banks
  const panelGeo = track(new PlaneGeometry(3.2, 4.2));
  const panelMat = track(new MeshBasicMaterial({ color: '#fff8e7', side: DoubleSide }));
  for (const x of [-5.2, 5.2]) {
    for (const z of [-6.0, 0, 6.0]) {
      const p = new Mesh(panelGeo, panelMat);
      p.rotation.x = Math.PI / 2;
      p.position.set(x, 9.5, z);
      envScene.add(p);
    }
  }

  // Cool cyan & emerald perimeter LED reflection bands
  const bandGeo = track(new PlaneGeometry(26, 1.2));
  const cyanMat = track(new MeshBasicMaterial({ color: '#0ea5e9', side: DoubleSide }));
  const emeraldMat = track(new MeshBasicMaterial({ color: '#10b981', side: DoubleSide }));
  const farBand = new Mesh(bandGeo, cyanMat);
  farBand.position.set(0, 0.5, -14);
  envScene.add(farBand);
  const nearBand = new Mesh(bandGeo, emeraldMat);
  nearBand.position.set(0, 0.5, 14);
  envScene.add(nearBand);
  for (const side of [-1, 1]) {
    const sideBand = new Mesh(bandGeo, side < 0 ? cyanMat : emeraldMat);
    sideBand.rotation.y = side * Math.PI / 2;
    sideBand.position.set(side * 12, 0.5, 0);
    envScene.add(sideBand);
  }

  const rt = pmrem.fromScene(envScene, 0.04);
  for (const d of disposables) d.dispose();
  pmrem.dispose();
  return rt;
}

/**
 * Generates high-resolution 1024×1024 PBR maps (albedo, roughness, bump) for the BWF PVC court mat,
 * including longitudinal roll seams, micro pebble grain, and subtle polished center-court sheen.
 */
function createCourtMatMaps(anisotropy: number): {
  map: CanvasTexture;
  roughnessMap: CanvasTexture;
  bumpMap: CanvasTexture;
} {
  const size = 1024;
  const rng = seededRng(20261231);

  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;

  // Base Yonex/BWF tournament emerald-jade across 4 longitudinal PVC roll strips
  const strips = 4;
  const stripW = size / strips;
  const stripColors = ['#0f7354', '#0e6d50', '#107656', '#0e6e51'];
  for (let s = 0; s < strips; s++) {
    cCtx.fillStyle = stripColors[s % stripColors.length];
    cCtx.fillRect(s * stripW, 0, stripW, size);

    // Subtle welded seam line between PVC strips
    if (s > 0) {
      cCtx.fillStyle = 'rgba(4, 34, 24, 0.32)';
      cCtx.fillRect(s * stripW - 1, 0, 2, size);
      cCtx.fillStyle = 'rgba(130, 230, 195, 0.08)';
      cCtx.fillRect(s * stripW + 1, 0, 1, size);
    }
  }

  // Subtle base roughness (approx 0.68 -> 173/255)
  rCtx.fillStyle = 'rgb(174,174,174)';
  rCtx.fillRect(0, 0, size, size);

  // Subtle center-court polished footwork sheen (slightly lower roughness ~0.44 -> 112/255)
  const sheenGrad = rCtx.createRadialGradient(size * 0.5, size * 0.5, size * 0.08, size * 0.5, size * 0.5, size * 0.48);
  sheenGrad.addColorStop(0, 'rgba(108,108,108,0.68)');
  sheenGrad.addColorStop(0.55, 'rgba(136,136,136,0.36)');
  sheenGrad.addColorStop(1, 'rgba(182,182,182,0)');
  rCtx.fillStyle = sheenGrad;
  rCtx.fillRect(0, 0, size, size);

  // Neutral mid-gray bump base
  bCtx.fillStyle = 'rgb(128,128,128)';
  bCtx.fillRect(0, 0, size, size);

  // Fine matte rubber pebble grain & micro specular variation
  for (let i = 0; i < 22000; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const sz = rng() > 0.85 ? 2 : 1.3;
    const bright = rng() > 0.5;

    const ca = 0.015 + rng() * 0.032;
    cCtx.fillStyle = bright ? `rgba(210,255,235,${ca})` : `rgba(2,28,20,${ca})`;
    cCtx.fillRect(x, y, sz, sz);

    const rv = bright ? 185 : 148;
    rCtx.fillStyle = `rgba(${rv},${rv},${rv},0.22)`;
    rCtx.fillRect(x, y, sz, sz);

    const bv = bright ? 162 : 94;
    bCtx.fillStyle = `rgba(${bv},${bv},${bv},0.42)`;
    bCtx.fillRect(x, y, sz, sz);
  }

  // Soft overhead highlight warmth gradient so court center glows subtly
  const lightGrad = cCtx.createRadialGradient(size * 0.5, size * 0.5, size * 0.06, size * 0.5, size * 0.5, size * 0.58);
  lightGrad.addColorStop(0, 'rgba(140, 255, 210, 0.08)');
  lightGrad.addColorStop(0.6, 'rgba(14, 110, 80, 0)');
  lightGrad.addColorStop(1, 'rgba(2, 22, 16, 0.16)');
  cCtx.fillStyle = lightGrad;
  cCtx.fillRect(0, 0, size, size);

  const map = new CanvasTexture(colorCanvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = anisotropy;

  const roughnessMap = new CanvasTexture(roughCanvas);
  roughnessMap.anisotropy = anisotropy;

  const bumpMap = new CanvasTexture(bumpCanvas);
  bumpMap.anisotropy = anisotropy;

  return { map, roughnessMap, bumpMap };
}

/** Procedural BWF teal-blue apron surround texture with subtle painted COURT 1 stencil. */
function createApronTexture(anisotropy: number): CanvasTexture {
  const w = 1024;
  const h = 1024;
  const rng = seededRng(88421);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, w * 0.15, w * 0.5, h * 0.5, w * 0.65);
  grad.addColorStop(0, '#104970');
  grad.addColorStop(0.7, '#0c3959');
  grad.addColorStop(1, '#082740');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  for (let i = 0; i < 12000; i++) {
    const x = rng() * w;
    const y = rng() * h;
    ctx.fillStyle = rng() > 0.5 ? 'rgba(180,225,255,0.025)' : 'rgba(2,12,24,0.04)';
    ctx.fillRect(x, y, 2, 2);
  }

  // Crisp subtle COURT 1 lettering near far apron edge
  ctx.save();
  ctx.fillStyle = 'rgba(224, 242, 254, 0.22)';
  ctx.font = '800 32px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('COURT 1  ·  RALLYKINETICS OPEN', w / 2, h * 0.045);
  ctx.restore();

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

/** Crisp dark braided nylon net cord so the white feather shuttlecock pops clearly in front of it. */
function createNetTexture(anisotropy: number): CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const cells = 10;
  const step = size / cells;

  // Outer braided cord silhouette (subtle charcoal-silver for high contrast vs shuttle)
  ctx.strokeStyle = 'rgba(225, 232, 240, 0.62)';
  ctx.lineWidth = 3.2;
  for (let i = 0; i <= cells; i++) {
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

  // Inner subtle dark core line giving realistic woven thread depth
  ctx.strokeStyle = 'rgba(42, 54, 68, 0.45)';
  ctx.lineWidth = 1.4;
  for (let i = 0; i <= cells; i++) {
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

  const tex = new CanvasTexture(canvas);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(18, 2.2);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

function addLineRect(
  parent: Group,
  cx: number,
  cz: number,
  width: number,
  depth: number,
  mat: MeshStandardMaterial
): void {
  const mesh = new Mesh(new PlaneGeometry(width, depth), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(cx, 0.0045, cz);
  mesh.receiveShadow = true;
  parent.add(mesh);
}

/** High-resolution scrolling BWF Super 1000 LED perimeter board texture. */
function createLedBannerTexture(anisotropy: number): CanvasTexture {
  const width = 2048;
  const height = 192;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, width, 0);
  grad.addColorStop(0, '#041226');
  grad.addColorStop(0.25, '#072242');
  grad.addColorStop(0.5, '#093152');
  grad.addColorStop(0.75, '#072242');
  grad.addColorStop(1, '#041226');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Subtle diagonal broadcast chevrons
  ctx.fillStyle = 'rgba(14, 165, 233, 0.14)';
  for (let x = -120; x < width + 120; x += 180) {
    ctx.beginPath();
    ctx.moveTo(x, height);
    ctx.lineTo(x + 48, height);
    ctx.lineTo(x + 112, 0);
    ctx.lineTo(x + 64, 0);
    ctx.closePath();
    ctx.fill();
  }

  // Glowing top cyan, bottom emerald & thin gold trim lines
  ctx.fillStyle = '#38bdf8';
  ctx.fillRect(0, 0, width, 12);
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(0, 12, width, 3);
  ctx.fillStyle = '#10b981';
  ctx.fillRect(0, height - 12, width, 12);

  // Crisp repeated brand blocks so scrolling wraps seamlessly
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const blocks = [
    { x: width * 0.25, main: 'WORLD TOUR  ·  SUPER 1000', sub: 'RALLYKINETICS' },
    { x: width * 0.75, main: 'REALISTIC BADMINTON  ·  COURT 1', sub: 'BWF SINGLES' },
  ];
  for (const b of blocks) {
    ctx.fillStyle = '#34d399';
    ctx.font = '900 28px system-ui, -apple-system, sans-serif';
    ctx.fillText(b.sub, b.x, height * 0.34);

    ctx.fillStyle = '#f0f9ff';
    ctx.font = '800 44px system-ui, -apple-system, sans-serif';
    ctx.fillText(b.main, b.x, height * 0.67);
  }

  // Subtle vertical LED pixel scanlines for genuine stadium board texture
  ctx.fillStyle = 'rgba(0,0,0,0.16)';
  for (let x = 0; x < width; x += 6) {
    ctx.fillRect(x, 0, 1, height);
  }

  const tex = new CanvasTexture(canvas);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(1, 1);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

/** Dramatic backlit championship arena backdrop panel behind the far baseline. */
function createArenaBackdropTexture(
  anisotropy: number,
  endLabel = 'END A  ·  ARENA SHOW COURT 1',
  accentHex = '#38bdf8'
): CanvasTexture {
  const w = 1024;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, '#040914');
  grad.addColorStop(0.5, '#081b30');
  grad.addColorStop(1, '#05101f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle horizontal architectural louvers
  ctx.fillStyle = 'rgba(148, 163, 184, 0.05)';
  for (let y = 16; y < h; y += 22) {
    ctx.fillRect(0, y, w, 4);
  }

  // Soft centered glow tinted by active arena end (cool cyan for End A, warm amber for End B)
  const rad = ctx.createRadialGradient(w / 2, h * 0.55, 10, w / 2, h * 0.55, w * 0.42);
  rad.addColorStop(0, accentHex === '#f59e0b' ? 'rgba(245, 158, 11, 0.22)' : 'rgba(14, 165, 233, 0.24)');
  rad.addColorStop(0.5, 'rgba(16, 185, 129, 0.10)');
  rad.addColorStop(1, 'rgba(4, 9, 20, 0)');
  ctx.fillStyle = rad;
  ctx.fillRect(0, 0, w, h);

  // Crisp glowing top/bottom accents
  ctx.fillStyle = accentHex;
  ctx.fillRect(0, 0, w, 4);
  ctx.fillStyle = 'rgba(16, 185, 129, 0.55)';
  ctx.fillRect(0, h - 4, w, 4);

  ctx.fillStyle = 'rgba(224, 242, 254, 0.34)';
  ctx.font = '900 42px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('RALLYKINETICS   CHAMPIONSHIPS', w / 2, h * 0.48);

  ctx.fillStyle = accentHex === '#f59e0b' ? 'rgba(253, 230, 138, 0.72)' : 'rgba(52, 211, 153, 0.62)';
  ctx.font = '700 18px system-ui, -apple-system, sans-serif';
  ctx.fillText(`BWF  WORLD  TOUR   ·   ${endLabel}`, w / 2, h * 0.72);

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

/** Label texture for umpire chair front skirt & courtside gear boxes. */
function createLabelPanelTexture(text: string, bg: string, fg: string, accent: string): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 256, 128);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 256, 10);
  ctx.fillRect(0, 118, 256, 10);
  ctx.fillStyle = fg;
  ctx.font = '800 32px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 66);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/**
 * Builds the upgraded BWF Super 1000 indoor arena:
 * - Procedural PMREM environment reflections
 * - Dual focused stadium overhead spotlights + volumetric haze cones
 * - Multi-map PBR PVC court mat (map + roughnessMap + bumpMap) with anisotropic sharpness
 * - Animated scrolling LED perimeter boards with floor bounce glow
 * - Backlit far-wall championship backdrop
 * - Detailed braided net, posts with winches, umpire high-chair, service judge gauge & gear boxes
 * - 5-tier stadium seating bowl with instanced spectators (2 draw calls) & subtle camera flashes
 */
export function buildBadmintonCourt(scene: Scene, renderer?: WebGLRenderer): CourtVisualRefs {
  scene.background = new Color('#050912');
  scene.fog = new FogExp2('#050912', 0.0155);

  const anisotropy = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 1;
  if (renderer) {
    const envRT = createArenaEnvironment(renderer);
    scene.environment = envRT.texture;
  }

  const group = new Group();
  scene.add(group);

  // === 1. Broadcast Super 1000 Lighting Rig ===
  const hemi = new HemisphereLight('#bfe0ff', '#0c1f1a', 0.42);
  scene.add(hemi);

  const ambient = new AmbientLight('#cbd5e1', 0.12);
  scene.add(ambient);

  const keyLight = new DirectionalLight('#fff8ec', 1.55);
  keyLight.position.set(4.2, 15.0, 5.8);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.near = 2;
  keyLight.shadow.camera.far = 36;
  keyLight.shadow.camera.left = -9.5;
  keyLight.shadow.camera.right = 9.5;
  keyLight.shadow.camera.top = 11.5;
  keyLight.shadow.camera.bottom = -11.5;
  keyLight.shadow.bias = -0.0004;
  keyLight.shadow.normalBias = 0.02;
  keyLight.shadow.radius = 2.5;
  scene.add(keyLight);

  // Two focused overhead stadium spotlight pools illuminating the green court center
  const spotConfigs = [
    { pos: [0, 10.6, 3.2] as const, target: [0, 0, 2.2] as const },
    { pos: [0, 10.6, -3.2] as const, target: [0, 0, -2.2] as const },
  ];
  for (const cfg of spotConfigs) {
    const spot = new SpotLight('#fffdf7', 36, 28, 0.62, 0.78, 1.4);
    spot.position.set(cfg.pos[0], cfg.pos[1], cfg.pos[2]);
    spot.target.position.set(cfg.target[0], cfg.target[1], cfg.target[2]);
    scene.add(spot);
    scene.add(spot.target);
  }

  // Crisp cool rim light sculpting athlete silhouettes against the dark stadium backdrop
  const rimLight = new DirectionalLight('#60a5fa', 0.72);
  rimLight.position.set(-5.5, 7.8, -8.5);
  scene.add(rimLight);

  const fillBounce = new DirectionalLight('#dbeafe', 0.28);
  fillBounce.position.set(0.0, 9.5, 0.5);
  scene.add(fillBounce);

  // === 2. Overhead Truss Rig, Emissive Softboxes & Subtle Volumetric Cones ===
  const trussMat = new MeshStandardMaterial({ color: '#172030', roughness: 0.38, metalness: 0.78 });
  for (const x of [-4.6, 4.6]) {
    const beam = new Mesh(new BoxGeometry(0.22, 0.26, 17.5), trussMat);
    beam.position.set(x, 10.2, 0);
    group.add(beam);
  }
  for (const z of [-6.0, 0, 6.0]) {
    const cross = new Mesh(new BoxGeometry(9.6, 0.22, 0.22), trussMat);
    cross.position.set(0, 10.2, z);
    group.add(cross);
  }
  const fixtureFrameMat = new MeshStandardMaterial({ color: '#0f172a', roughness: 0.4, metalness: 0.7 });
  const lampMat = new MeshBasicMaterial({ color: '#fffbeb' });
  const coneMat = new MeshBasicMaterial({
    color: '#bae6fd',
    transparent: true,
    opacity: 0.030,
    blending: AdditiveBlending,
    depthWrite: false,
    side: DoubleSide,
  });
  for (const x of [-4.6, 4.6]) {
    for (const z of [-4.5, 0, 4.5]) {
      const frame = new Mesh(new BoxGeometry(1.85, 0.14, 2.45), fixtureFrameMat);
      frame.position.set(x, 9.98, z);
      group.add(frame);

      const panel = new Mesh(new BoxGeometry(1.62, 0.07, 2.22), lampMat);
      panel.position.set(x, 9.91, z);
      group.add(panel);

      // Subtle light-haze cone stopping well above y = 3.2m so sightlines stay razor-sharp
      const cone = new Mesh(new ConeGeometry(3.2, 6.4, 20, 1, true), coneMat);
      cone.position.set(x * 0.86, 6.65, z * 0.88);
      cone.rotation.z = x > 0 ? -0.14 : 0.14;
      group.add(cone);
    }
  }

  // === 3. Arena Floor, PBR Teal Apron & Multi-Map PBR PVC Court Mat ===
  const arenaFloor = new Mesh(
    new PlaneGeometry(78, 78),
    new MeshStandardMaterial({
      color: '#060b14',
      roughness: 0.45,
      metalness: 0.14,
      envMapIntensity: 0.85,
    })
  );
  arenaFloor.rotation.x = -Math.PI / 2;
  arenaFloor.position.y = -0.005;
  arenaFloor.receiveShadow = true;
  group.add(arenaFloor);

  const apronTex = createApronTexture(anisotropy);
  const apronMat = new MeshStandardMaterial({
    map: apronTex,
    roughness: 0.56,
    metalness: 0.06,
    envMapIntensity: 0.9,
  });
  const apron = new Mesh(new PlaneGeometry(COURT.MAT_WIDTH + 2.4, COURT.MAT_LENGTH + 2.6), apronMat);
  apron.rotation.x = -Math.PI / 2;
  apron.position.y = 0.0;
  apron.receiveShadow = true;
  group.add(apron);

  const matMaps = createCourtMatMaps(anisotropy);
  const courtMat = new Mesh(
    new PlaneGeometry(COURT.MAT_WIDTH, COURT.MAT_LENGTH),
    new MeshStandardMaterial({
      map: matMaps.map,
      roughnessMap: matMaps.roughnessMap,
      bumpMap: matMaps.bumpMap,
      bumpScale: 0.004,
      roughness: 1.0, // modulated by roughnessMap (0.42–0.74)
      metalness: 0.03,
      envMapIntensity: 0.92,
    })
  );
  courtMat.rotation.x = -Math.PI / 2;
  courtMat.position.y = 0.002;
  courtMat.receiveShadow = true;
  group.add(courtMat);

  // Crisp BWF 40 mm white court tape lines
  const lineMat = new MeshStandardMaterial({
    color: '#f8fafc',
    roughness: 0.48,
    metalness: 0.02,
  });
  const lw = COURT.LINE_WIDTH;
  const halfLen = COURT.HALF_LENGTH;
  const halfDoublesW = COURT.HALF_DOUBLES_WIDTH;
  const halfSinglesW = COURT.HALF_SINGLES_WIDTH;

  addLineRect(group, 0, halfLen - lw / 2, COURT.DOUBLES_WIDTH, lw, lineMat);
  addLineRect(group, 0, -halfLen + lw / 2, COURT.DOUBLES_WIDTH, lw, lineMat);
  addLineRect(group, halfDoublesW - lw / 2, 0, lw, COURT.LENGTH, lineMat);
  addLineRect(group, -halfDoublesW + lw / 2, 0, lw, COURT.LENGTH, lineMat);
  addLineRect(group, halfSinglesW - lw / 2, 0, lw, COURT.LENGTH, lineMat);
  addLineRect(group, -halfSinglesW + lw / 2, 0, lw, COURT.LENGTH, lineMat);
  addLineRect(group, 0, COURT.SHORT_SERVICE_LINE, COURT.DOUBLES_WIDTH, lw, lineMat);
  addLineRect(group, 0, -COURT.SHORT_SERVICE_LINE, COURT.DOUBLES_WIDTH, lw, lineMat);
  addLineRect(group, 0, COURT.DOUBLES_LONG_SERVICE_LINE, COURT.DOUBLES_WIDTH, lw, lineMat);
  addLineRect(group, 0, -COURT.DOUBLES_LONG_SERVICE_LINE, COURT.DOUBLES_WIDTH, lw, lineMat);
  const centerLineLen = halfLen - COURT.SHORT_SERVICE_LINE;
  const centerLineMidZ = COURT.SHORT_SERVICE_LINE + centerLineLen / 2;
  addLineRect(group, 0, centerLineMidZ, lw, centerLineLen, lineMat);
  addLineRect(group, 0, -centerLineMidZ, lw, centerLineLen, lineMat);

  // === 4. Detailed Net, Posts, Tension Winches & Side Tape Sleeves ===
  const postMat = new MeshStandardMaterial({ color: '#334155', roughness: 0.28, metalness: 0.85, envMapIntensity: 1.1 });
  const baseMat = new MeshStandardMaterial({ color: '#0f172a', roughness: 0.42, metalness: 0.65 });
  const chromeMat = new MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.22, metalness: 0.92, envMapIntensity: 1.2 });
  for (const side of [-1, 1]) {
    const post = new Mesh(new CylinderGeometry(0.024, 0.026, COURT.NET_POST_HEIGHT, 16), postMat);
    post.position.set(side * COURT.NET_POST_X, COURT.NET_POST_HEIGHT / 2, 0);
    post.castShadow = true;
    group.add(post);

    // Weighted competition base plate & upright brace
    const base = new Mesh(new BoxGeometry(0.28, 0.06, 0.42), baseMat);
    base.position.set(side * (COURT.NET_POST_X + 0.16), 0.03, 0);
    base.castShadow = true;
    base.receiveShadow = true;
    group.add(base);

    // Chrome top cap & tension winch crank
    const cap = new Mesh(new CylinderGeometry(0.028, 0.028, 0.04, 14), chromeMat);
    cap.position.set(side * COURT.NET_POST_X, COURT.NET_POST_HEIGHT + 0.015, 0);
    group.add(cap);

    const winch = new Mesh(new BoxGeometry(0.05, 0.10, 0.06), chromeMat);
    winch.position.set(side * (COURT.NET_POST_X + 0.04), COURT.NET_POST_HEIGHT - 0.16, 0);
    group.add(winch);

    // White vertical side tape sleeve anchoring net edges
    const sleeve = new Mesh(new BoxGeometry(0.042, COURT.NET_DEPTH + 0.02, 0.012), lineMat);
    sleeve.position.set(side * (COURT.NET_POST_X - 0.02), COURT.NET_POST_HEIGHT - COURT.NET_DEPTH / 2, 0);
    group.add(sleeve);
  }

  const segX = 36;
  const segY = 4;
  const netGeom = new PlaneGeometry(COURT.DOUBLES_WIDTH, COURT.NET_DEPTH, segX, segY);
  const posAttr = netGeom.attributes.position;
  const baseNetX = new Float32Array(posAttr.count);
  const baseNetY = new Float32Array(posAttr.count);
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const localY = posAttr.getY(i);
    const v = localY / COURT.NET_DEPTH + 0.5; // 0 = bottom, 1 = top
    const hTop = getNetHeightAtX(x);
    const y = hTop - COURT.NET_DEPTH * (1 - v);
    posAttr.setY(i, y);
    baseNetX[i] = x;
    baseNetY[i] = y;
  }
  netGeom.computeVertexNormals();

  const netMesh = new Mesh(
    netGeom,
    new MeshStandardMaterial({
      map: createNetTexture(anisotropy),
      transparent: true,
      alphaTest: 0.08,
      side: DoubleSide,
      roughness: 0.78,
      color: '#e2e8f0',
      opacity: 0.88,
    })
  );
  group.add(netMesh);

  const tapeGeom = new PlaneGeometry(COURT.DOUBLES_WIDTH, COURT.NET_TAPE_HEIGHT, segX, 1);
  const tapePos = tapeGeom.attributes.position;
  const baseTapeX = new Float32Array(tapePos.count);
  const baseTapeY = new Float32Array(tapePos.count);
  for (let i = 0; i < tapePos.count; i++) {
    const x = tapePos.getX(i);
    const localY = tapePos.getY(i);
    const hTop = getNetHeightAtX(x);
    const y = localY > 0 ? hTop + 0.005 : hTop - COURT.NET_TAPE_HEIGHT + 0.005;
    tapePos.setY(i, y);
    baseTapeX[i] = x;
    baseTapeY[i] = y;
  }
  tapeGeom.computeVertexNormals();
  group.add(
    new Mesh(
      tapeGeom,
      new MeshStandardMaterial({ color: '#f8fafc', side: DoubleSide, roughness: 0.55 })
    )
  );

  // Physical net-cord travelling wave ripple state
  let rippleTime = 0;
  let rippleHitX = 0;
  let rippleHitY = 1.45;
  let rippleDirZ = 1;
  let rippleAmp = 0;

  // === 5. Scrolling LED Perimeter Boards, Floor Bounce Glow & Far-Wall Backdrop ===
  const bannerTex = createLedBannerTexture(anisotropy);
  const barrierMat = new MeshStandardMaterial({ color: '#06101f', roughness: 0.45, metalness: 0.25 });
  const bannerFaceMat = new MeshBasicMaterial({ map: bannerTex });
  const glowFloorMat = new MeshBasicMaterial({
    color: '#0ea5e9',
    transparent: true,
    opacity: 0.14,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  const glowFloorEmeraldMat = new MeshBasicMaterial({
    color: '#10b981',
    transparent: true,
    opacity: 0.12,
    blending: AdditiveBlending,
    depthWrite: false,
  });

  for (const side of [-1, 1]) {
    const board = new Mesh(new BoxGeometry(0.18, 0.78, 14.4), barrierMat);
    board.position.set(side * 5.65, 0.39, 0);
    board.receiveShadow = true;
    group.add(board);

    const face = new Mesh(new PlaneGeometry(14.2, 0.70), bannerFaceMat);
    face.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    face.position.set(side * 5.55, 0.39, 0);
    group.add(face);

    // Emissive floor-bounce wash along LED board base
    const bounce = new Mesh(new PlaneGeometry(1.15, 14.2), side > 0 ? glowFloorEmeraldMat : glowFloorMat);
    bounce.rotation.x = -Math.PI / 2;
    bounce.position.set(side * 5.05, 0.004, 0);
    group.add(bounce);
  }

  const backBoard = new Mesh(new BoxGeometry(11.6, 0.84, 0.20), barrierMat);
  backBoard.position.set(0, 0.42, -9.2);
  group.add(backBoard);
  const backFace = new Mesh(new PlaneGeometry(11.3, 0.74), bannerFaceMat);
  backFace.position.set(0, 0.42, -9.09);
  group.add(backFace);
  const backBounce = new Mesh(new PlaneGeometry(11.4, 1.35), glowFloorMat);
  backBounce.rotation.x = -Math.PI / 2;
  backBounce.position.set(0, 0.004, -8.45);
  group.add(backBounce);

  // Tall backlit championship backdrop wall behind far baseline (eliminates empty black void)
  const backdropTexA = createArenaBackdropTexture(anisotropy, 'END A  ·  ARENA SHOW COURT 1', '#38bdf8');
  const backdropTexB = createArenaBackdropTexture(anisotropy, 'END B  ·  ARENA SHOW COURT 1', '#f59e0b');
  const backdropWallMat = new MeshBasicMaterial({ map: backdropTexA });
  const backdropWall = new Mesh(new PlaneGeometry(18.5, 4.4), backdropWallMat);
  backdropWall.position.set(0, 2.7, -11.4);
  group.add(backdropWall);

  // Orientation group rotates 180° around Y on BWF side-switch so umpire/service judge chairs swap sides authentically
  const orientationGroup = new Group();
  group.add(orientationGroup);
  let courtEndsSwapped = false;

  // === 6. Pro Courtside Furniture: Umpire Chair, Service Judge & Gear Boxes ===
  const chairMetalMat = new MeshStandardMaterial({ color: '#475569', roughness: 0.30, metalness: 0.80 });
  const chairSeatMat = new MeshStandardMaterial({ color: '#0f172a', roughness: 0.55 });
  const umpireChair = new Group();
  umpireChair.position.set(-3.88, 0, 0);
  for (const lx of [-0.26, 0.26]) {
    for (const lz of [-0.26, 0.26]) {
      const leg = new Mesh(new CylinderGeometry(0.022, 0.028, 1.65, 8), chairMetalMat);
      leg.position.set(lx, 0.825, lz);
      leg.castShadow = true;
      umpireChair.add(leg);
    }
  }
  // Ladder rungs
  for (const ry of [0.38, 0.74, 1.10, 1.44]) {
    const rung = new Mesh(new BoxGeometry(0.52, 0.028, 0.04), chromeMat);
    rung.position.set(0, ry, 0.26);
    umpireChair.add(rung);
  }
  // BWF front apron skirt panel
  const apronPanel = new Mesh(
    new PlaneGeometry(0.56, 0.92),
    new MeshStandardMaterial({
      map: createLabelPanelTexture('UMPIRE', '#071b30', '#e0f2fe', '#10b981'),
      roughness: 0.65,
      side: DoubleSide,
    })
  );
  apronPanel.rotation.y = Math.PI / 2;
  apronPanel.position.set(0.285, 1.02, 0);
  umpireChair.add(apronPanel);

  const seat = new Mesh(new BoxGeometry(0.62, 0.08, 0.56), chairSeatMat);
  seat.position.set(0, 1.65, 0);
  seat.castShadow = true;
  umpireChair.add(seat);
  const backrest = new Mesh(new BoxGeometry(0.10, 0.50, 0.56), chairSeatMat);
  backrest.position.set(-0.28, 1.93, 0);
  umpireChair.add(backrest);
  // Side umpire scoring tablet desk
  const desk = new Mesh(new BoxGeometry(0.28, 0.03, 0.34), chairMetalMat);
  desk.position.set(0.26, 1.88, 0.14);
  umpireChair.add(desk);
  const tabletScreen = new Mesh(
    new BoxGeometry(0.18, 0.02, 0.24),
    new MeshBasicMaterial({ color: '#38bdf8' })
  );
  tabletScreen.position.set(0.26, 1.90, 0.14);
  umpireChair.add(tabletScreen);
  orientationGroup.add(umpireChair);

  // Service Judge Chair + official 1.15m acrylic height gauge
  const svcChair = new Group();
  svcChair.position.set(3.88, 0, 0);
  const svcSeat = new Mesh(new BoxGeometry(0.46, 0.07, 0.44), chairSeatMat);
  svcSeat.position.set(0, 0.52, 0);
  svcSeat.castShadow = true;
  svcChair.add(svcSeat);
  const svcBack = new Mesh(new BoxGeometry(0.06, 0.38, 0.44), chairSeatMat);
  svcBack.position.set(0.22, 0.72, 0);
  svcChair.add(svcBack);
  for (const lx of [-0.18, 0.18]) {
    for (const lz of [-0.18, 0.18]) {
      const leg = new Mesh(new CylinderGeometry(0.018, 0.018, 0.52, 6), chairMetalMat);
      leg.position.set(lx, 0.26, lz);
      svcChair.add(leg);
    }
  }
  const gaugePost = new Mesh(new CylinderGeometry(0.016, 0.02, 1.15, 8), chromeMat);
  gaugePost.position.set(-0.38, 0.575, 0.22);
  svcChair.add(gaugePost);
  const gaugeBar = new Mesh(
    new BoxGeometry(0.02, 0.04, 0.28),
    new MeshStandardMaterial({ color: '#38bdf8', transparent: true, opacity: 0.72, roughness: 0.15 })
  );
  gaugeBar.position.set(-0.38, 1.15, 0.22);
  svcChair.add(gaugeBar);
  orientationGroup.add(svcChair);

  // Sideline BWF equipment boxes, stacked shuttle tubes & water bottles
  const boxTex = createLabelPanelTexture('COURT 1', '#0f172a', '#f8fafc', '#0ea5e9');
  const boxSideMat = new MeshStandardMaterial({ map: boxTex, roughness: 0.55 });
  const boxDarkMat = new MeshStandardMaterial({ color: '#111827', roughness: 0.65 });
  const tubeMat = new MeshStandardMaterial({ color: '#0284c7', roughness: 0.32, metalness: 0.2 });
  const bottleMat = new MeshStandardMaterial({ color: '#10b981', roughness: 0.25 });
  for (const side of [-1, 1]) {
    for (const z of [-2.85, 2.85]) {
      const gearBox = new Mesh(
        new BoxGeometry(0.46, 0.44, 1.25),
        [boxSideMat, boxSideMat, boxDarkMat, boxDarkMat, boxDarkMat, boxDarkMat]
      );
      gearBox.position.set(side * 4.98, 0.22, z);
      gearBox.castShadow = true;
      gearBox.receiveShadow = true;
      orientationGroup.add(gearBox);
    }
    const tube = new Mesh(new CylinderGeometry(0.04, 0.04, 0.46, 10), tubeMat);
    tube.position.set(side * 4.92, 0.23, -1.9);
    orientationGroup.add(tube);
    const tube2 = new Mesh(new CylinderGeometry(0.04, 0.04, 0.46, 10), tubeMat);
    tube2.position.set(side * 4.82, 0.23, -1.82);
    orientationGroup.add(tube2);
    const bottle = new Mesh(new CylinderGeometry(0.032, 0.032, 0.22, 8), bottleMat);
    bottle.position.set(side * 4.92, 0.55, 2.6);
    orientationGroup.add(bottle);
  }

  // === 7. 5-Tier Stadium Bowl + Instanced Spectators (2 Draw Calls) & Camera Flashes ===
  const tierMat = new MeshStandardMaterial({ color: '#09101d', roughness: 0.85, metalness: 0.1 });
  const railMat = new MeshStandardMaterial({ color: '#334155', roughness: 0.4, metalness: 0.72 });
  const aisleGlowCool = new MeshBasicMaterial({ color: '#1e3a5f', transparent: true, opacity: 0.52 });
  const aisleGlowWarm = new MeshBasicMaterial({ color: '#473322', transparent: true, opacity: 0.36 });

  const crowdPositions: { x: number; y: number; z: number; yaw: number }[] = [];
  const rng = seededRng(424242);

  for (let i = 0; i < 5; i++) {
    const h = 0.75 + i * 0.92;
    const distX = 10.6 + i * 1.95;
    const distZ = 12.8 + i * 1.95;
    const stripMat = i % 2 === 0 ? aisleGlowCool : aisleGlowWarm;

    for (const side of [-1, 1]) {
      const sideLen = 28 + i * 3.5;
      const sideTier = new Mesh(new BoxGeometry(1.85, 0.88, sideLen), tierMat);
      sideTier.position.set(side * distX, h, 0);
      group.add(sideTier);

      const sideRail = new Mesh(new BoxGeometry(0.05, 0.18, sideLen - 1), railMat);
      sideRail.position.set(side * (distX - 0.92), h + 0.52, 0);
      group.add(sideRail);

      const sideGlow = new Mesh(new BoxGeometry(0.08, 0.08, sideLen - 2), stripMat);
      sideGlow.position.set(side * (distX - 0.94), h + 0.38, 0);
      group.add(sideGlow);

      const endLen = 23 + i * 3.5;
      const endTier = new Mesh(new BoxGeometry(endLen, 0.88, 1.85), tierMat);
      endTier.position.set(0, h, side * distZ);
      group.add(endTier);

      const endRail = new Mesh(new BoxGeometry(endLen - 1, 0.18, 0.05), railMat);
      endRail.position.set(0, h + 0.52, side * (distZ - 0.92));
      group.add(endRail);

      const endGlow = new Mesh(new BoxGeometry(endLen - 2, 0.08, 0.08), stripMat);
      endGlow.position.set(0, h + 0.38, side * (distZ - 0.94));
      group.add(endGlow);

      // Populate seated spectators facing the court center
      const sideCount = i < 3 ? 22 : 16;
      for (let k = 0; k < sideCount; k++) {
        if (rng() < 0.14) continue;
        const z = -sideLen * 0.44 + (k / Math.max(1, sideCount - 1)) * (sideLen * 0.88) + (rng() - 0.5) * 0.25;
        crowdPositions.push({ x: side * (distX - 0.35), y: h + 0.56, z, yaw: side > 0 ? -Math.PI / 2 : Math.PI / 2 });
      }
      const endCount = side < 0 ? 22 : 14; // slightly fuller on far camera-facing stand
      for (let k = 0; k < endCount; k++) {
        if (rng() < 0.12) continue;
        const x = -endLen * 0.44 + (k / Math.max(1, endCount - 1)) * (endLen * 0.88) + (rng() - 0.5) * 0.25;
        crowdPositions.push({ x, y: h + 0.56, z: side * (distZ - 0.35), yaw: side < 0 ? 0 : Math.PI });
      }
    }
  }

  // Two-draw-call InstancedMesh crowd with subdued muted arena apparel (never competes with shuttle!)
  const torsoGeo = new BoxGeometry(0.42, 0.52, 0.24);
  const headGeo = new SphereGeometry(0.11, 6, 5);
  const torsoMat = new MeshStandardMaterial({ color: '#ffffff', roughness: 0.92, metalness: 0.0 });
  const headMat = new MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, metalness: 0.0 });
  const torsoInst = new InstancedMesh(torsoGeo, torsoMat, crowdPositions.length);
  const headInst = new InstancedMesh(headGeo, headMat, crowdPositions.length);

  const jacketPalette = [
    '#1b2638', '#233044', '#2c3a4f', '#1c3534', '#38252d',
    '#283148', '#3a3228', '#1b3655', '#2a2f3d', '#3e4c5f',
  ];
  const skinPalette = ['#7d5e48', '#8c6950', '#6d503c', '#98765c'];
  const tmpMat = new Matrix4();
  const tmpColor = new Color();

  for (let i = 0; i < crowdPositions.length; i++) {
    const p = crowdPositions[i];
    const hJitter = 0.92 + rng() * 0.18;
    tmpMat.makeRotationY(p.yaw + (rng() - 0.5) * 0.18);
    tmpMat.setPosition(p.x, p.y + 0.12 * hJitter, p.z);
    torsoInst.setMatrixAt(i, tmpMat);
    tmpColor.set(jacketPalette[Math.floor(rng() * jacketPalette.length)]);
    torsoInst.setColorAt(i, tmpColor);

    tmpMat.makeTranslation(p.x, p.y + 0.44 * hJitter, p.z);
    headInst.setMatrixAt(i, tmpMat);
    tmpColor.set(skinPalette[Math.floor(rng() * skinPalette.length)]);
    headInst.setColorAt(i, tmpColor);
  }
  torsoInst.instanceMatrix.needsUpdate = true;
  if (torsoInst.instanceColor) torsoInst.instanceColor.needsUpdate = true;
  headInst.instanceMatrix.needsUpdate = true;
  if (headInst.instanceColor) headInst.instanceColor.needsUpdate = true;
  group.add(torsoInst);
  group.add(headInst);

  // Subtle upper-stand camera flash twinkles (24 points, 1 draw call)
  const flashCount = 24;
  const flashPositions = new Float32Array(flashCount * 3);
  for (let i = 0; i < flashCount; i++) {
    const side = i % 3 === 0 ? 0 : i % 3 === 1 ? -1 : 1;
    if (side === 0) {
      flashPositions[i * 3] = (rng() - 0.5) * 20;
      flashPositions[i * 3 + 1] = 3.2 + rng() * 3.0;
      flashPositions[i * 3 + 2] = -14.5 - rng() * 4.5;
    } else {
      flashPositions[i * 3] = side * (12.5 + rng() * 4.5);
      flashPositions[i * 3 + 1] = 3.0 + rng() * 3.0;
      flashPositions[i * 3 + 2] = (rng() - 0.5) * 20;
    }
  }
  const flashGeo = new BufferGeometry();
  flashGeo.setAttribute('position', new BufferAttribute(flashPositions, 3));
  const flashMat = new PointsMaterial({
    color: '#e0f2fe',
    size: 0.28,
    transparent: true,
    opacity: 0.0,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  const flashes = new Points(flashGeo, flashMat);
  group.add(flashes);

  let flashTimer = 1.4;
  let flashActive = 0;

  // === 8. Gameplay Helpers: Predicted Landing / Sweet-Spot Timing Ring & Aim Reticle ===
  const landingMarker = new Group();
  const outerRingMat = new MeshBasicMaterial({
    color: '#38bdf8',
    side: DoubleSide,
    transparent: true,
    opacity: 0.85,
  });
  const landingRing = new Mesh(new RingGeometry(0.24, 0.30, 36), outerRingMat);
  landingRing.rotation.x = -Math.PI / 2;
  landingRing.position.y = 0.015;
  landingMarker.add(landingRing);

  // Inner fixed target ring that the outer timing ring contracts cleanly onto
  const sweetTargetMat = new MeshBasicMaterial({
    color: '#e2e8f0',
    side: DoubleSide,
    transparent: true,
    opacity: 0.42,
  });
  const sweetTargetRing = new Mesh(new RingGeometry(0.21, 0.255, 36), sweetTargetMat);
  sweetTargetRing.rotation.x = -Math.PI / 2;
  sweetTargetRing.position.y = 0.017;
  sweetTargetRing.visible = false;
  landingMarker.add(sweetTargetRing);

  const innerDotMat = new MeshBasicMaterial({
    color: '#fef08a',
    side: DoubleSide,
    transparent: true,
    opacity: 0.88,
  });
  const innerDot = new Mesh(new RingGeometry(0.02, 0.09, 20), innerDotMat);
  innerDot.rotation.x = -Math.PI / 2;
  innerDot.position.y = 0.019;
  landingMarker.add(innerDot);
  landingMarker.visible = false;
  scene.add(landingMarker);

  const aimReticle = new Group();
  const aimRing = new Mesh(
    new RingGeometry(0.18, 0.24, 28),
    new MeshBasicMaterial({
      color: '#fb7185',
      side: DoubleSide,
      transparent: true,
      opacity: 0.68,
    })
  );
  aimRing.rotation.x = -Math.PI / 2;
  aimRing.position.y = 0.014;
  aimReticle.add(aimRing);
  scene.add(aimReticle);

  let helpersEnabled = true;

  return {
    group,
    landingMarker,
    landingRing,
    aimReticle,
    updateLandingMarker(
      pos: Vector3 | null,
      urgency: number,
      isIn: boolean,
      inSweetSpot = false,
      sweetSpotState: SweetSpotVisualState = 'off',
      ringProgress = 0
    ) {
      if (!helpersEnabled || !pos) {
        landingMarker.visible = false;
        return;
      }
      landingMarker.visible = true;
      landingMarker.position.set(pos.x, 0, pos.z);

      if (sweetSpotState === 'off') {
        sweetTargetRing.visible = false;
        const scale = 1.35 - Math.min(1, Math.max(0, urgency)) * 0.72;
        landingRing.scale.set(scale, scale, 1);
        outerRingMat.color.set(inSweetSpot ? '#4ade80' : isIn ? '#38bdf8' : '#f87171');
        outerRingMat.opacity = inSweetSpot ? 0.96 : 0.85;
        innerDotMat.color.set('#fef08a');
        return;
      }

      sweetTargetRing.visible = true;
      const p = Math.min(1.25, Math.max(0, ringProgress));
      const scale = p <= 1 ? 2.15 - p * 1.15 : Math.max(0.80, 1.0 - (p - 1.0) * 0.8);
      landingRing.scale.set(scale, scale, 1);

      if (sweetSpotState === 'super_smash') {
        outerRingMat.color.set('#fbbf24');
        outerRingMat.opacity = 0.98;
        sweetTargetMat.color.set('#fbbf24');
        sweetTargetMat.opacity = 0.96;
        innerDotMat.color.set('#fef08a');
      } else if (sweetSpotState === 'sweet_spot') {
        outerRingMat.color.set('#34d399');
        outerRingMat.opacity = 0.95;
        sweetTargetMat.color.set('#34d399');
        sweetTargetMat.opacity = 0.92;
        innerDotMat.color.set('#d1fae5');
      } else if (sweetSpotState === 'late') {
        outerRingMat.color.set('#f87171');
        outerRingMat.opacity = 0.78;
        sweetTargetMat.color.set('#f87171');
        sweetTargetMat.opacity = 0.52;
        innerDotMat.color.set('#fecaca');
      } else {
        outerRingMat.color.set(isIn ? '#38bdf8' : '#f87171');
        outerRingMat.opacity = 0.82;
        sweetTargetMat.color.set('#e2e8f0');
        sweetTargetMat.opacity = 0.42;
        innerDotMat.color.set('#fef08a');
      }
    },
    updateAimReticle(pos: Vector3 | null, active: boolean) {
      if (!helpersEnabled || !pos || !active) {
        aimReticle.visible = false;
        return;
      }
      aimReticle.visible = true;
      aimReticle.position.set(pos.x, 0, pos.z);
    },
    triggerNetRipple(hitX: number, hitY: number, dirZ: number, strength = 1.0) {
      rippleTime = 0;
      rippleHitX = Math.max(-3.0, Math.min(3.0, hitX));
      rippleHitY = Math.max(0.8, Math.min(1.56, hitY));
      rippleDirZ = dirZ >= 0 ? 1 : -1;
      rippleAmp = Math.max(0.25, Math.min(1.4, strength));
    },
    updateArena(dt: number) {
      // Smooth continuous LED perimeter banner scroll
      bannerTex.offset.x = (bannerTex.offset.x + dt * 0.028) % 1;

      // Damped travelling wave ripple across braided net & white top tape
      if (rippleAmp > 0.002) {
        rippleTime += dt;
        const decay = Math.exp(-3.4 * rippleTime);
        if (decay < 0.01) {
          for (let i = 0; i < posAttr.count; i++) {
            posAttr.setY(i, baseNetY[i]);
            posAttr.setZ(i, 0);
          }
          for (let i = 0; i < tapePos.count; i++) {
            tapePos.setY(i, baseTapeY[i]);
            tapePos.setZ(i, 0);
          }
          posAttr.needsUpdate = true;
          tapePos.needsUpdate = true;
          rippleAmp = 0;
        } else {
          for (let i = 0; i < posAttr.count; i++) {
            const x = baseNetX[i];
            const y = baseNetY[i];
            const pin = Math.sin(Math.PI * (x / COURT.DOUBLES_WIDTH + 0.5));
            const dx = Math.abs(x - rippleHitX);
            const dy = Math.abs(y - rippleHitY);
            const wave =
              rippleDirZ *
              rippleAmp *
              0.065 *
              decay *
              pin *
              Math.exp(-dx * 0.85) *
              Math.exp(-dy * 1.4) *
              Math.cos(24 * rippleTime - dx * 3.8);
            posAttr.setZ(i, wave);
            posAttr.setY(i, y - Math.abs(wave) * 0.12);
          }
          for (let i = 0; i < tapePos.count; i++) {
            const x = baseTapeX[i];
            const y = baseTapeY[i];
            const pin = Math.sin(Math.PI * (x / COURT.DOUBLES_WIDTH + 0.5));
            const dx = Math.abs(x - rippleHitX);
            const wave =
              rippleDirZ *
              rippleAmp *
              0.055 *
              decay *
              pin *
              Math.exp(-dx * 0.85) *
              Math.cos(24 * rippleTime - dx * 3.8);
            tapePos.setZ(i, wave);
            tapePos.setY(i, y - Math.abs(wave) * 0.18);
          }
          posAttr.needsUpdate = true;
          tapePos.needsUpdate = true;
        }
      }

      // Subtle periodic distant camera flash pulse
      if (flashActive > 0) {
        flashActive = Math.max(0, flashActive - dt);
        const p = flashActive / 0.16;
        flashMat.opacity = Math.sin(p * Math.PI) * 0.55;
      } else {
        flashTimer -= dt;
        flashMat.opacity = 0;
        if (flashTimer <= 0) {
          flashActive = 0.16;
          flashTimer = 1.8 + Math.random() * 2.6;
        }
      }
    },
    setHelpersVisible(visible: boolean) {
      helpersEnabled = visible;
      if (!visible) {
        landingMarker.visible = false;
        aimReticle.visible = false;
      }
    },
    setCourtEndsSwapped(swapped: boolean) {
      courtEndsSwapped = swapped;
      orientationGroup.rotation.y = swapped ? Math.PI : 0;
      keyLight.position.x = swapped ? -4.2 : 4.2;
      rimLight.position.x = swapped ? 5.5 : -5.5;
      backdropWallMat.map = swapped ? backdropTexB : backdropTexA;
      backdropWallMat.needsUpdate = true;
    },
    isCourtEndsSwapped() {
      return courtEndsSwapped;
    },
  };
}
