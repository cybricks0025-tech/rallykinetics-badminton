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

export interface CourtsideScoreboardState {
  gameNumber: number;
  playerGames: number;
  opponentGames: number;
  playerPoints: number;
  opponentPoints: number;
  server: 'player' | 'opponent';
  endsSwapped: boolean;
  playerLabel?: string;
  opponentLabel?: string;
}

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
  updatePlayerFootRing: (pos: Vector3 | null, visible: boolean, colorHex?: string) => void;
  updateArena: (dt: number) => void;
  updateScoreboard: (state: CourtsideScoreboardState) => void;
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
  envScene.background = new Color('#070b12');

  const disposables: { dispose: () => void }[] = [];
  const track = <T extends { dispose: () => void }>(d: T): T => {
    disposables.push(d);
    return d;
  };

  // Dark stadium dome enclosure
  const domeGeo = track(new SphereGeometry(26, 20, 14));
  const domeMat = track(new MeshBasicMaterial({ color: '#0a1019', side: BackSide }));
  envScene.add(new Mesh(domeGeo, domeMat));

  // Soft emerald court bounce floor
  const floorGeo = track(new PlaneGeometry(18, 22));
  const floorMat = track(new MeshBasicMaterial({ color: '#0f6b50' }));
  const floor = new Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -4;
  envScene.add(floor);

  // 6 warm-white overhead LED stadium light banks + 2 central softbox key strips
  const panelGeo = track(new PlaneGeometry(3.4, 4.4));
  const panelMat = track(new MeshBasicMaterial({ color: '#fffdf4', side: DoubleSide }));
  for (const x of [-5.2, 5.2]) {
    for (const z of [-6.0, 0, 6.0]) {
      const p = new Mesh(panelGeo, panelMat);
      p.rotation.x = Math.PI / 2;
      p.position.set(x, 9.5, z);
      envScene.add(p);
    }
  }
  const centerStripGeo = track(new PlaneGeometry(1.8, 12.0));
  const centerStrip = new Mesh(centerStripGeo, panelMat);
  centerStrip.rotation.x = Math.PI / 2;
  centerStrip.position.set(0, 9.8, 0);
  envScene.add(centerStrip);

  // Subdued slate-teal & emerald perimeter LED reflection bands
  const bandGeo = track(new PlaneGeometry(26, 1.35));
  const cyanMat = track(new MeshBasicMaterial({ color: '#335068', side: DoubleSide }));
  const emeraldMat = track(new MeshBasicMaterial({ color: '#0f7654', side: DoubleSide }));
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
 * Generates high-resolution 2048×2048 PBR maps (albedo, roughness, bump) for the BWF PVC court mat,
 * including longitudinal roll seams, fast ImageData diamond/pebble grain, subtle shoe scuff arcs,
 * and polished center-court sheen contrast.
 */
function createCourtMatMaps(anisotropy: number): {
  map: CanvasTexture;
  roughnessMap: CanvasTexture;
  bumpMap: CanvasTexture;
} {
  const size = 2048;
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

    // Subtle heat-welded seam line between PVC strips
    if (s > 0) {
      cCtx.fillStyle = 'rgba(4, 34, 24, 0.34)';
      cCtx.fillRect(s * stripW - 2, 0, 3, size);
      cCtx.fillStyle = 'rgba(130, 230, 195, 0.10)';
      cCtx.fillRect(s * stripW + 1, 0, 2, size);
    }
  }

  // Subtle base roughness (approx 0.64 -> 163/255)
  rCtx.fillStyle = 'rgb(163,163,163)';
  rCtx.fillRect(0, 0, size, size);

  // Higher-contrast center-court polished footwork sheen bands (roughness ~0.29-0.36 -> 74-92/255)
  const sheenGrad = rCtx.createRadialGradient(size * 0.5, size * 0.5, size * 0.05, size * 0.5, size * 0.5, size * 0.48);
  sheenGrad.addColorStop(0, 'rgba(74,74,74,0.88)');
  sheenGrad.addColorStop(0.50, 'rgba(102,102,102,0.56)');
  sheenGrad.addColorStop(1, 'rgba(176,176,176,0)');
  rCtx.fillStyle = sheenGrad;
  rCtx.fillRect(0, 0, size, size);

  // Matte footwork grip zones near service boxes & net corners for realistic PVC wear contrast
  for (const [gx, gy] of [[0.32, 0.25], [0.68, 0.25], [0.32, 0.75], [0.68, 0.75]]) {
    const wear = rCtx.createRadialGradient(size * gx, size * gy, size * 0.02, size * gx, size * gy, size * 0.16);
    wear.addColorStop(0, 'rgba(186,186,186,0.58)');
    wear.addColorStop(1, 'rgba(163,163,163,0)');
    rCtx.fillStyle = wear;
    rCtx.fillRect(0, 0, size, size);
  }

  // Neutral mid-gray bump base
  bCtx.fillStyle = 'rgb(128,128,128)';
  bCtx.fillRect(0, 0, size, size);

  // Crisp embossed diamond/pebble grain via direct ImageData (fast & zero blurry scaling)
  const canUseImageData =
    typeof cCtx.getImageData === 'function' &&
    typeof cCtx.putImageData === 'function' &&
    typeof rCtx.getImageData === 'function' &&
    typeof bCtx.getImageData === 'function';
  const cImg = canUseImageData ? cCtx.getImageData(0, 0, size, size) : null;
  const rImg = canUseImageData ? rCtx.getImageData(0, 0, size, size) : null;
  const bImg = canUseImageData ? bCtx.getImageData(0, 0, size, size) : null;
  if (cImg?.data && rImg?.data && bImg?.data) {
    const cd = cImg.data;
    const rd = rImg.data;
    const bd = bImg.data;
    let seed = 0x51a9c3d7;
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed & 255;
    };
    // Subtle 4px embossed PVC pebble micro-relief + fine per-texel speckle
    for (let y = 0; y < size; y++) {
      const yCell = y & 7;
      const dy = yCell - 3.5;
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        const xCell = ((y & 8) ? x + 4 : x) & 7;
        const dx = xCell - 3.5;
        const pebble = 1 - Math.min(1, (dx * dx + dy * dy) / 14);
        const n = nextRand() - 128;

        const cDelta = Math.round(n * 0.032 + (pebble - 0.35) * 4.5);
        cd[idx] = Math.max(0, Math.min(255, cd[idx] + cDelta));
        cd[idx + 1] = Math.max(0, Math.min(255, cd[idx + 1] + cDelta + (pebble > 0.6 ? 1 : 0)));
        cd[idx + 2] = Math.max(0, Math.min(255, cd[idx + 2] + cDelta));

        const rDelta = Math.round(n * 0.08 - (pebble - 0.35) * 14);
        const rv = Math.max(64, Math.min(218, rd[idx] + rDelta));
        rd[idx] = rv;
        rd[idx + 1] = rv;
        rd[idx + 2] = rv;

        const bv = Math.max(48, Math.min(212, 128 + Math.round((pebble - 0.35) * 44 + n * 0.14)));
        bd[idx] = bv;
        bd[idx + 1] = bv;
        bd[idx + 2] = bv;
      }
    }
    cCtx.putImageData(cImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
    bCtx.putImageData(bImg, 0, 0);
  }

  // Subtle welded seam depression into bump & roughness maps
  for (let s = 1; s < strips; s++) {
    const sx = s * stripW;
    bCtx.fillStyle = 'rgb(88,88,88)';
    bCtx.fillRect(sx - 2, 0, 4, size);
    rCtx.fillStyle = 'rgb(198,198,198)';
    rCtx.fillRect(sx - 2, 0, 4, size);
  }

  // Faint non-marking rubber court-shoe scuff arcs near the T-junction & rear corners
  cCtx.save();
  cCtx.lineCap = 'round';
  for (let i = 0; i < 42; i++) {
    const cluster = i % 3;
    const cx = cluster === 0 ? size * (0.38 + rng() * 0.24) : cluster === 1 ? size * (0.18 + rng() * 0.22) : size * (0.60 + rng() * 0.22);
    const cy = i % 2 === 0 ? size * (0.20 + rng() * 0.24) : size * (0.56 + rng() * 0.24);
    const ang = rng() * Math.PI * 2;
    const rad = 18 + rng() * 34;
    cCtx.strokeStyle = `rgba(215, 245, 232, ${(0.02 + rng() * 0.03).toFixed(3)})`;
    cCtx.lineWidth = 2 + rng() * 2.5;
    cCtx.beginPath();
    cCtx.arc(cx, cy, rad, ang, ang + 0.35 + rng() * 0.45);
    cCtx.stroke();

    rCtx.strokeStyle = 'rgba(112, 112, 112, 0.28)';
    rCtx.lineWidth = 3;
    rCtx.beginPath();
    rCtx.arc(cx, cy, rad, ang, ang + 0.35 + rng() * 0.45);
    rCtx.stroke();
  }
  cCtx.restore();

  // Soft overhead highlight warmth gradient so court center glows subtly
  const lightGrad = cCtx.createRadialGradient(size * 0.5, size * 0.5, size * 0.06, size * 0.5, size * 0.5, size * 0.58);
  lightGrad.addColorStop(0, 'rgba(140, 255, 210, 0.08)');
  lightGrad.addColorStop(0.6, 'rgba(14, 110, 80, 0)');
  lightGrad.addColorStop(1, 'rgba(2, 22, 16, 0.18)');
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

/** Procedural 2048×2048 BWF teal-blue apron surround PBR maps (anti-slip grain + crisp COURT 1 stencil). */
function createApronMaps(anisotropy: number): {
  map: CanvasTexture;
  roughnessMap: CanvasTexture;
  bumpMap: CanvasTexture;
} {
  const w = 2048;
  const h = 2048;
  const rw = 1024;
  const rh = 1024;
  const rng = seededRng(88421);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, w * 0.15, w * 0.5, h * 0.5, w * 0.65);
  grad.addColorStop(0, '#102d47');
  grad.addColorStop(0.7, '#0b2136');
  grad.addColorStop(1, '#071625');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle tile / roll seam grid for architectural realism
  ctx.fillStyle = 'rgba(4, 10, 18, 0.24)';
  for (let x = 256; x < w; x += 256) ctx.fillRect(x - 1, 0, 2, h);
  ctx.fillStyle = 'rgba(186, 210, 232, 0.03)';
  for (let x = 256; x < w; x += 256) ctx.fillRect(x + 1, 0, 1, h);

  // Subtle diagonal tournament graphic chevrons along outer apron edges
  ctx.fillStyle = 'rgba(148, 163, 184, 0.05)';
  for (let i = 0; i < 6; i++) {
    const y = 280 + i * 300;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(108, y + 72);
    ctx.lineTo(108, y + 144);
    ctx.lineTo(0, y + 72);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(w, y);
    ctx.lineTo(w - 108, y + 72);
    ctx.lineTo(w - 108, y + 144);
    ctx.lineTo(w, y + 72);
    ctx.closePath();
    ctx.fill();
  }

  // Understated COURT 1 stencil lettering near BOTH far and near apron edges
  ctx.save();
  ctx.fillStyle = 'rgba(226, 232, 240, 0.17)';
  ctx.font = '700 56px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('COURT 1  ·  WORLD TOUR SUPER 1000', w / 2, h * 0.044);
  ctx.fillText('COURT 1  ·  RALLYKINETICS OPEN', w / 2, h * 0.956);
  ctx.fillStyle = 'rgba(52, 211, 153, 0.20)';
  ctx.font = '700 80px system-ui, -apple-system, sans-serif';
  ctx.fillText('01', 180, h * 0.06);
  ctx.fillText('01', w - 180, h * 0.94);
  ctx.restore();

  // Roughness & anti-slip bump maps (1024×1024)
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = rw;
  roughCanvas.height = rh;
  const rCtx = roughCanvas.getContext('2d')!;
  rCtx.fillStyle = 'rgb(148,148,148)';
  rCtx.fillRect(0, 0, rw, rh);

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = rw;
  bumpCanvas.height = rh;
  const bCtx = bumpCanvas.getContext('2d')!;
  bCtx.fillStyle = 'rgb(128,128,128)';
  bCtx.fillRect(0, 0, rw, rh);

  for (let i = 0; i < 16000; i++) {
    const x = rng() * rw;
    const y = rng() * rh;
    const bright = rng() > 0.5;
    rCtx.fillStyle = bright ? 'rgba(176,176,176,0.28)' : 'rgba(122,122,122,0.28)';
    rCtx.fillRect(x, y, 2, 2);
    bCtx.fillStyle = bright ? 'rgba(164,164,164,0.40)' : 'rgba(92,92,92,0.40)';
    bCtx.fillRect(x, y, 2, 2);
  }

  // Painted roll seams into bump map
  bCtx.fillStyle = 'rgb(96,96,96)';
  for (let x = 128; x < rw; x += 128) bCtx.fillRect(x, 0, 2, rh);

  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = anisotropy;

  const roughnessMap = new CanvasTexture(roughCanvas);
  roughnessMap.anisotropy = anisotropy;

  const bumpMap = new CanvasTexture(bumpCanvas);
  bumpMap.anisotropy = anisotropy;

  return { map, roughnessMap, bumpMap };
}

/** Crisp 512×512 multi-ply dark braided nylon net cord with subtle knot intersections. */
function createNetTexture(anisotropy: number): CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const cells = 10;
  const step = size / cells;

  // Outer dark braided nylon cord
  ctx.strokeStyle = 'rgba(15, 22, 32, 0.78)';
  ctx.lineWidth = 7.4;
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

  // Subtle multi-ply highlight fiber inside the cord
  ctx.strokeStyle = 'rgba(203, 213, 225, 0.30)';
  ctx.lineWidth = 2.0;
  for (let i = 0; i <= cells; i++) {
    const p = i * step;
    ctx.beginPath();
    ctx.moveTo(p - 1, 0);
    ctx.lineTo(p - 1, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, p - 1);
    ctx.lineTo(size, p - 1);
    ctx.stroke();
  }

  // Subtle braided knot squares at every mesh intersection
  ctx.fillStyle = 'rgba(10, 16, 26, 0.88)';
  for (let iy = 0; iy <= cells; iy++) {
    for (let ix = 0; ix <= cells; ix++) {
      ctx.fillRect(ix * step - 5, iy * step - 5, 10, 10);
    }
  }

  const tex = new CanvasTexture(canvas);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(18, 2.2);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

/** Stitched white canvas top net-tape texture (512×64) with double stitch lines. */
function createNetTapeTexture(anisotropy: number): CanvasTexture {
  const w = 512;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, w, h);

  // Fine woven canvas crosshatch
  ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
  for (let x = 0; x < w; x += 6) ctx.fillRect(x, 0, 2, h);
  ctx.fillStyle = 'rgba(100, 116, 139, 0.10)';
  for (let y = 0; y < h; y += 6) ctx.fillRect(0, y, w, 2);

  // Subtle center top-fold highlight & bottom shadow
  ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.fillRect(0, 0, w, 6);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.12)';
  ctx.fillRect(0, h - 5, w, 5);

  // Double dashed stitch seams along upper & lower tape borders
  ctx.strokeStyle = 'rgba(100, 116, 139, 0.48)';
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 6]);
  for (const sy of [11, h - 11]) {
    ctx.beginPath();
    ctx.moveTo(0, sy);
    ctx.lineTo(w, sy);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  const tex = new CanvasTexture(canvas);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(6, 1);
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
  grad.addColorStop(0, '#070c14');
  grad.addColorStop(0.5, '#0c1422');
  grad.addColorStop(1, '#070c14');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Subtle architectural chevron texture
  ctx.fillStyle = 'rgba(148, 163, 184, 0.06)';
  for (let x = -120; x < width + 120; x += 180) {
    ctx.beginPath();
    ctx.moveTo(x, height);
    ctx.lineTo(x + 48, height);
    ctx.lineTo(x + 112, 0);
    ctx.lineTo(x + 64, 0);
    ctx.closePath();
    ctx.fill();
  }

  // Restrained single emerald top hairline + subtle bottom slate edge
  ctx.fillStyle = '#10b981';
  ctx.fillRect(0, 0, width, 5);
  ctx.fillStyle = 'rgba(148, 163, 184, 0.24)';
  ctx.fillRect(0, height - 2, width, 2);

  // Crisp repeated brand blocks so scrolling wraps seamlessly
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const blocks = [
    { x: width * 0.25, main: 'WORLD TOUR  ·  SUPER 1000', sub: 'RALLYKINETICS' },
    { x: width * 0.75, main: 'REALISTIC BADMINTON  ·  COURT 1', sub: 'BWF SINGLES' },
  ];
  for (const b of blocks) {
    ctx.fillStyle = 'rgba(52, 211, 153, 0.68)';
    ctx.font = '700 24px system-ui, -apple-system, sans-serif';
    ctx.fillText(b.sub, b.x, height * 0.34);

    ctx.fillStyle = 'rgba(241, 245, 249, 0.78)';
    ctx.font = '700 40px system-ui, -apple-system, sans-serif';
    ctx.fillText(b.main, b.x, height * 0.66);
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

/** Dramatic backlit championship arena backdrop panel (2048×512 crisp 2× render) behind far baseline. */
function createArenaBackdropTexture(
  anisotropy: number,
  endLabel = 'END A  ·  ARENA SHOW COURT 1',
  accentHex = '#38bdf8'
): CanvasTexture {
  const cw = 2048;
  const ch = 512;
  const w = 1024;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;
  ctx.save();
  if (typeof ctx.scale === 'function') ctx.scale(cw / w, ch / h);

  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, '#070b12');
  grad.addColorStop(0.5, '#0d1420');
  grad.addColorStop(1, '#080d16');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle horizontal architectural louvers
  for (let y = 16; y < h; y += 22) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
    ctx.fillRect(0, y, w, 3);
  }

  // Gentle overhead spotlight spill (no loud neon wash)
  const rad = ctx.createRadialGradient(w / 2, h * 0.55, 10, w / 2, h * 0.55, w * 0.44);
  rad.addColorStop(0, accentHex === '#8a6630' || accentHex === '#f59e0b' ? 'rgba(217, 155, 67, 0.10)' : 'rgba(148, 163, 184, 0.08)');
  rad.addColorStop(0.55, 'rgba(16, 185, 129, 0.04)');
  rad.addColorStop(1, 'rgba(7, 11, 18, 0)');
  ctx.fillStyle = rad;
  ctx.fillRect(0, 0, w, h);

  // Restrained architectural top & bottom hairlines
  ctx.fillStyle = accentHex;
  ctx.fillRect(0, 0, w, 2);
  ctx.fillStyle = 'rgba(16, 185, 129, 0.36)';
  ctx.fillRect(0, h - 2, w, 2);

  // Refined architectural watermark contrast (keeps white shuttlecock razor legible)
  ctx.fillStyle = 'rgba(226, 232, 240, 0.16)';
  ctx.font = '700 40px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('RALLYKINETICS   CHAMPIONSHIPS', w / 2, h * 0.48);

  ctx.fillStyle = accentHex === '#8a6630' || accentHex === '#f59e0b' ? 'rgba(251, 191, 36, 0.48)' : 'rgba(52, 211, 153, 0.44)';
  ctx.font = '600 17px system-ui, -apple-system, sans-serif';
  ctx.fillText(`BWF  WORLD  TOUR   ·   ${endLabel}`, w / 2, h * 0.72);
  ctx.restore();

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

/** Builds a clean seated BWF match official (umpire or service judge) facing +X toward court center. */
function buildSeatedOfficial(role: 'umpire' | 'service_judge'): { group: Group; headPivot: Group } {
  const fig = new Group();
  const blazerColor = role === 'umpire' ? '#1e293b' : '#172554';
  const collarColor = role === 'umpire' ? '#34d399' : '#38bdf8';
  const blazerMat = new MeshStandardMaterial({ color: blazerColor, roughness: 0.62, metalness: 0.06 });
  const trousersMat = new MeshStandardMaterial({ color: '#0b1120', roughness: 0.72, metalness: 0.04 });
  const shirtMat = new MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.68 });
  const collarMat = new MeshStandardMaterial({ color: collarColor, roughness: 0.45 });
  const skinMat = new MeshStandardMaterial({ color: '#d8ad8b', roughness: 0.66 });
  const hairMat = new MeshStandardMaterial({ color: role === 'umpire' ? '#1f2937' : '#3b2f2f', roughness: 0.85 });
  const shoeMat = new MeshStandardMaterial({ color: '#111827', roughness: 0.42, metalness: 0.12 });

  // Pelvis seated cleanly on chair cushion (local y = 0)
  const pelvis = new Mesh(new BoxGeometry(0.28, 0.11, 0.30), trousersMat);
  pelvis.position.set(-0.04, 0.055, 0);
  pelvis.castShadow = true;
  fig.add(pelvis);

  // Thighs & shins & shoes facing +X
  for (const lz of [-0.095, 0.095]) {
    const thigh = new Mesh(new CylinderGeometry(0.062, 0.054, 0.34, 10), trousersMat);
    thigh.rotation.z = Math.PI / 2;
    thigh.position.set(0.14, 0.065, lz);
    thigh.castShadow = true;
    fig.add(thigh);

    const shin = new Mesh(new CylinderGeometry(0.048, 0.040, 0.38, 10), trousersMat);
    shin.position.set(0.30, -0.14, lz);
    shin.castShadow = true;
    fig.add(shin);

    const shoe = new Mesh(new BoxGeometry(0.15, 0.06, 0.08), shoeMat);
    shoe.position.set(0.35, -0.34, lz);
    fig.add(shoe);
  }

  // Sculpted torso leaning slightly forward toward the match
  const torso = new Mesh(new BoxGeometry(0.22, 0.46, 0.36), blazerMat);
  torso.position.set(-0.05, 0.32, 0);
  torso.rotation.z = -0.10;
  torso.castShadow = true;
  fig.add(torso);

  // Crisp inner shirt V-panel & official lanyard/collar stripe
  const shirtV = new Mesh(new BoxGeometry(0.03, 0.24, 0.11), shirtMat);
  shirtV.position.set(0.065, 0.41, 0);
  shirtV.rotation.z = -0.10;
  fig.add(shirtV);
  const collarTrim = new Mesh(new BoxGeometry(0.04, 0.035, 0.18), collarMat);
  collarTrim.position.set(0.045, 0.545, 0);
  fig.add(collarTrim);

  // Shoulders & resting forearms
  for (const az of [-0.21, 0.21]) {
    const upperArm = new Mesh(new CylinderGeometry(0.045, 0.040, 0.28, 8), blazerMat);
    upperArm.position.set(0.00, 0.39, az);
    upperArm.rotation.z = 0.28;
    upperArm.castShadow = true;
    fig.add(upperArm);

    const forearm = new Mesh(new CylinderGeometry(0.036, 0.030, 0.26, 8), blazerMat);
    forearm.rotation.z = Math.PI / 2 - 0.18;
    forearm.position.set(0.15, 0.23, az * 0.85);
    fig.add(forearm);

    const hand = new Mesh(new SphereGeometry(0.032, 8, 6), skinMat);
    hand.position.set(0.27, 0.21, az * 0.72);
    fig.add(hand);
  }

  // Head pivot for subtle live gaze tracking across the court
  const headPivot = new Group();
  headPivot.position.set(-0.02, 0.58, 0);
  const neck = new Mesh(new CylinderGeometry(0.044, 0.050, 0.09, 8), skinMat);
  neck.position.set(0, 0.03, 0);
  headPivot.add(neck);
  const head = new Mesh(new SphereGeometry(0.105, 14, 12), skinMat);
  head.position.set(0.01, 0.145, 0);
  head.scale.set(1.02, 1.08, 0.94);
  head.castShadow = true;
  headPivot.add(head);
  const hairCap = new Mesh(new SphereGeometry(0.109, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.58), hairMat);
  hairCap.position.set(-0.004, 0.16, 0);
  hairCap.rotation.z = 0.16;
  headPivot.add(hairCap);
  fig.add(headPivot);

  return { group: fig, headPivot };
}

/** Draws a crisp live 3D LED courtside digital scoreboard texture. */
function drawCourtsideScoreboard(
  canvas: HTMLCanvasElement,
  state: CourtsideScoreboardState
): void {
  const cw = canvas.width;
  const ch = canvas.height;
  const w = 512;
  const h = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.save();
  if (typeof ctx.scale === 'function') ctx.scale(cw / w, ch / h);

  ctx.fillStyle = '#0b0f16';
  ctx.fillRect(0, 0, w, h);

  // Subtle LED matrix grid
  ctx.fillStyle = 'rgba(255, 255, 255, 0.025)';
  for (let x = 0; x < w; x += 8) ctx.fillRect(x, 0, 1, h);
  for (let y = 0; y < h; y += 8) ctx.fillRect(0, y, w, 1);

  // Matte Swiss-broadcast header strip
  ctx.fillStyle = '#121822';
  ctx.fillRect(0, 0, w, 46);
  ctx.fillStyle = '#10b981';
  ctx.fillRect(0, 0, w, 5);
  ctx.fillStyle = '#e2e8f0';
  ctx.font = '700 20px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(`GAME ${state.gameNumber}  ·  ${state.endsSwapped ? 'END B' : 'END A'}`, 20, 26);

  ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'right';
  ctx.font = '600 17px system-ui, -apple-system, sans-serif';
  ctx.fillText('COURT 1 LIVE', w - 20, 26);

  const drawRow = (
    yTop: number,
    isServing: boolean,
    label: string,
    games: number,
    pts: number,
    accent: string,
    ptsColor: string,
    ptsBg: string
  ) => {
    const midY = yTop + 48;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
    ctx.fillRect(10, yTop + 4, w - 20, 88);

    // Serving indicator dot (flat matte)
    ctx.fillStyle = isServing ? accent : 'rgba(148, 163, 184, 0.14)';
    ctx.beginPath();
    ctx.arc(34, midY, 8, 0, Math.PI * 2);
    ctx.fill();

    // Player name
    ctx.fillStyle = '#f4f6f9';
    ctx.textAlign = 'left';
    ctx.font = '700 31px system-ui, -apple-system, sans-serif';
    ctx.fillText(label, 58, midY + 1);

    // Games box
    ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
    ctx.fillRect(w - 178, yTop + 14, 62, 68);
    ctx.fillStyle = '#cbd5e1';
    ctx.textAlign = 'center';
    ctx.font = '700 34px system-ui, -apple-system, sans-serif';
    ctx.fillText(String(games), w - 147, midY + 2);

    // Points box (chalk white numerals)
    ctx.fillStyle = ptsBg;
    ctx.fillRect(w - 108, yTop + 14, 88, 68);
    ctx.fillStyle = ptsColor;
    ctx.font = '700 48px system-ui, -apple-system, sans-serif';
    ctx.fillText(String(pts), w - 64, midY + 3);
  };

  drawRow(
    54,
    state.server === 'player',
    (state.playerLabel ?? 'YOU').toUpperCase(),
    state.playerGames,
    state.playerPoints,
    '#10b981',
    '#f8fafc',
    '#161d28'
  );
  drawRow(
    152,
    state.server === 'opponent',
    (state.opponentLabel ?? 'AI PRO').toUpperCase(),
    state.opponentGames,
    state.opponentPoints,
    '#f8fafc',
    '#e2e8f0',
    '#121822'
  );
  ctx.restore();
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
  scene.background = new Color('#080c12');
  scene.fog = new FogExp2('#080c12', 0.0172);

  const anisotropy = renderer ? Math.min(16, renderer.capabilities.getMaxAnisotropy()) : 1;
  if (renderer) {
    const envRT = createArenaEnvironment(renderer);
    scene.environment = envRT.texture;
  }

  const group = new Group();
  scene.add(group);

  // === 1. Broadcast Super 1000 Neutral Daylight Rig (5200K-5600K) ===
  const hemi = new HemisphereLight('#dce7f5', '#10211b', 0.42);
  scene.add(hemi);

  const ambient = new AmbientLight('#e2e8f0', 0.14);
  scene.add(ambient);

  const keyLight = new DirectionalLight('#fffaf2', 1.74);
  keyLight.position.set(4.2, 15.0, 5.8);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.near = 2;
  keyLight.shadow.camera.far = 36;
  keyLight.shadow.camera.left = -6.8;
  keyLight.shadow.camera.right = 6.8;
  keyLight.shadow.camera.top = 8.6;
  keyLight.shadow.camera.bottom = -8.6;
  keyLight.shadow.bias = -0.00035;
  keyLight.shadow.normalBias = 0.018;
  keyLight.shadow.radius = 2.2;
  scene.add(keyLight);

  // Two focused overhead stadium spotlight pools illuminating the green court center
  const spotConfigs = [
    { pos: [0, 10.6, 3.2] as const, target: [0, 0, 2.2] as const },
    { pos: [0, 10.6, -3.2] as const, target: [0, 0, -2.2] as const },
  ];
  for (const cfg of spotConfigs) {
    const spot = new SpotLight('#fffdf8', 44, 28, 0.60, 0.78, 1.38);
    spot.position.set(cfg.pos[0], cfg.pos[1], cfg.pos[2]);
    spot.target.position.set(cfg.target[0], cfg.target[1], cfg.target[2]);
    scene.add(spot);
    scene.add(spot.target);
  }

  // Architectural cool-silver rim light sculpting athlete silhouettes cleanly
  const rimLight = new DirectionalLight('#94b2d4', 0.72);
  rimLight.position.set(-5.5, 7.8, -8.5);
  scene.add(rimLight);

  // Warm front-top broadcast fill giving dark kits clear 3D form
  const fillBounce = new DirectionalLight('#fff4e0', 0.36);
  fillBounce.position.set(0.0, 9.0, 4.5);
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
    color: '#dbeafe',
    transparent: true,
    opacity: 0.018,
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

  const apronMaps = createApronMaps(anisotropy);
  const apronMat = new MeshStandardMaterial({
    map: apronMaps.map,
    roughnessMap: apronMaps.roughnessMap,
    bumpMap: apronMaps.bumpMap,
    bumpScale: 0.003,
    roughness: 1.0,
    metalness: 0.06,
    envMapIntensity: 0.92,
  });
  const apron = new Mesh(new PlaneGeometry(COURT.MAT_WIDTH + 2.4, COURT.MAT_LENGTH + 2.6), apronMat);
  apron.rotation.x = -Math.PI / 2;
  apron.position.y = 0.0;
  apron.receiveShadow = true;
  group.add(apron);

  // Matte dark-slate beveled edge backing frame under portable BWF PVC court roll
  const matBevel = new Mesh(
    new PlaneGeometry(COURT.MAT_WIDTH + 0.14, COURT.MAT_LENGTH + 0.14),
    new MeshStandardMaterial({ color: '#08121f', roughness: 0.72, metalness: 0.08 })
  );
  matBevel.rotation.x = -Math.PI / 2;
  matBevel.position.y = 0.0012;
  matBevel.receiveShadow = true;
  group.add(matBevel);

  const matMaps = createCourtMatMaps(anisotropy);
  const courtMat = new Mesh(
    new PlaneGeometry(COURT.MAT_WIDTH, COURT.MAT_LENGTH),
    new MeshStandardMaterial({
      map: matMaps.map,
      roughnessMap: matMaps.roughnessMap,
      bumpMap: matMaps.bumpMap,
      bumpScale: 0.0045,
      roughness: 1.0, // modulated by roughnessMap (0.30–0.70)
      metalness: 0.04,
      envMapIntensity: 1.08,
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

  // === 4. Detailed Net, Bottom Trim, Steel Top Cable & Competition Trolley Posts ===
  const postMat = new MeshStandardMaterial({ color: '#475569', roughness: 0.25, metalness: 0.88, envMapIntensity: 1.25 });
  const padMat = new MeshStandardMaterial({ color: '#0b1930', roughness: 0.52, metalness: 0.08 });
  const padAccentMat = new MeshStandardMaterial({ color: '#10b981', roughness: 0.42, metalness: 0.12 });
  const baseMat = new MeshStandardMaterial({ color: '#0f172a', roughness: 0.42, metalness: 0.65 });
  const wheelMat = new MeshStandardMaterial({ color: '#090d14', roughness: 0.88, metalness: 0.05 });
  const chromeMat = new MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.20, metalness: 0.94, envMapIntensity: 1.3 });
  for (const side of [-1, 1]) {
    const post = new Mesh(new CylinderGeometry(0.024, 0.026, COURT.NET_POST_HEIGHT, 16), postMat);
    post.position.set(side * COURT.NET_POST_X, COURT.NET_POST_HEIGHT / 2, 0);
    post.castShadow = true;
    group.add(post);

    // Padded lower tournament post sleeve + emerald collar
    const postPad = new Mesh(new CylinderGeometry(0.038, 0.040, 0.72, 14), padMat);
    postPad.position.set(side * COURT.NET_POST_X, 0.39, 0);
    postPad.castShadow = true;
    group.add(postPad);
    const padBand = new Mesh(new CylinderGeometry(0.041, 0.041, 0.05, 14), padAccentMat);
    padBand.position.set(side * COURT.NET_POST_X, 0.68, 0);
    group.add(padBand);

    // Weighted competition trolley base plate, chamfer block & rear caster wheels
    const base = new Mesh(new BoxGeometry(0.32, 0.055, 0.46), baseMat);
    base.position.set(side * (COURT.NET_POST_X + 0.18), 0.028, 0);
    base.castShadow = true;
    base.receiveShadow = true;
    group.add(base);
    const trolleyTop = new Mesh(new BoxGeometry(0.18, 0.045, 0.34), postMat);
    trolleyTop.position.set(side * (COURT.NET_POST_X + 0.12), 0.072, 0);
    group.add(trolleyTop);
    for (const wz of [-0.17, 0.17]) {
      const wheel = new Mesh(new CylinderGeometry(0.032, 0.032, 0.026, 12), wheelMat);
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(side * (COURT.NET_POST_X + 0.31), 0.032, wz);
      group.add(wheel);
    }

    // Chrome top cap, ratchet tension winch & handle crank
    const cap = new Mesh(new CylinderGeometry(0.028, 0.028, 0.04, 14), chromeMat);
    cap.position.set(side * COURT.NET_POST_X, COURT.NET_POST_HEIGHT + 0.015, 0);
    group.add(cap);

    const winch = new Mesh(new BoxGeometry(0.05, 0.10, 0.06), chromeMat);
    winch.position.set(side * (COURT.NET_POST_X + 0.045), COURT.NET_POST_HEIGHT - 0.16, 0);
    group.add(winch);
    const crank = new Mesh(new BoxGeometry(0.014, 0.07, 0.014), chromeMat);
    crank.position.set(side * (COURT.NET_POST_X + 0.08), COURT.NET_POST_HEIGHT - 0.19, 0.035);
    group.add(crank);

    // White vertical side tape sleeve anchoring net edges
    const sleeve = new Mesh(new BoxGeometry(0.044, COURT.NET_DEPTH + 0.02, 0.012), lineMat);
    sleeve.position.set(side * (COURT.NET_POST_X - 0.02), COURT.NET_POST_HEIGHT - COURT.NET_DEPTH / 2, 0);
    group.add(sleeve);
  }

  // Thin white bottom trim ribbon & top steel tension cable across full net width
  const bottomTrim = new Mesh(new BoxGeometry(COURT.DOUBLES_WIDTH, 0.022, 0.008), lineMat);
  bottomTrim.position.set(0, COURT.NET_CENTER_HEIGHT - COURT.NET_DEPTH + 0.01, 0);
  group.add(bottomTrim);
  const topCable = new Mesh(new CylinderGeometry(0.004, 0.004, COURT.NET_POST_X * 2, 8), chromeMat);
  topCable.rotation.z = Math.PI / 2;
  topCable.position.set(0, COURT.NET_CENTER_HEIGHT + 0.008, 0);
  group.add(topCable);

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
      new MeshStandardMaterial({
        map: createNetTapeTexture(anisotropy),
        color: '#f8fafc',
        side: DoubleSide,
        roughness: 0.62,
      })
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
  const barrierMat = new MeshStandardMaterial({ color: '#070b12', roughness: 0.55, metalness: 0.18 });
  const bannerFaceMat = new MeshBasicMaterial({ map: bannerTex });
  const glowFloorMat = new MeshBasicMaterial({
    color: '#334155',
    transparent: true,
    opacity: 0.05,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  const glowFloorEmeraldMat = new MeshBasicMaterial({
    color: '#10b981',
    transparent: true,
    opacity: 0.05,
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

  // Tall matte championship backdrop wall behind far baseline (harmonized with #0d1117 HUD)
  const backdropTexA = createArenaBackdropTexture(anisotropy, 'END A  ·  ARENA SHOW COURT 1', '#2c5268');
  const backdropTexB = createArenaBackdropTexture(anisotropy, 'END B  ·  ARENA SHOW COURT 1', '#8a6630');
  const backdropWallMat = new MeshBasicMaterial({ map: backdropTexA });
  const backdropWall = new Mesh(new PlaneGeometry(18.5, 4.4), backdropWallMat);
  backdropWall.position.set(0, 2.7, -11.4);
  group.add(backdropWall);

  // Architectural vertical light pillars framing the far broadcast stage (muted End A / End B strip)
  const pillarMat = new MeshStandardMaterial({ color: '#090d14', roughness: 0.52, metalness: 0.55 });
  const pillarAccentMat = new MeshBasicMaterial({ color: '#2c5268' });
  for (const px of [-10.8, -8.9, 8.9, 10.8]) {
    const pillar = new Mesh(new BoxGeometry(0.32, 4.8, 0.28), pillarMat);
    pillar.position.set(px, 2.4, -11.15);
    group.add(pillar);
    const strip = new Mesh(new BoxGeometry(0.035, 4.5, 0.04), pillarAccentMat);
    strip.position.set(px, 2.4, -10.99);
    group.add(strip);
  }

  // High suspended Arena Jumbotron / Scoreboard Ribbon well above shuttle flight path
  const jumboTex = createLabelPanelTexture('WORLD TOUR · SHOW COURT 1', '#0b0f16', '#cbd5e1', '#1e293b');
  const jumboFrame = new Mesh(
    new BoxGeometry(9.6, 0.78, 0.42),
    new MeshStandardMaterial({ color: '#0b1525', roughness: 0.35, metalness: 0.8 })
  );
  jumboFrame.position.set(0, 6.28, -14.0);
  group.add(jumboFrame);
  const jumboFace = new Mesh(new PlaneGeometry(9.2, 0.66), new MeshBasicMaterial({ map: jumboTex }));
  jumboFace.position.set(0, 6.28, -13.78);
  group.add(jumboFace);

  // Orientation group rotates 180° around Y on BWF side-switch so umpire/service judge chairs swap sides authentically
  const orientationGroup = new Group();
  group.add(orientationGroup);
  let courtEndsSwapped = false;

  // === 6. Pro Courtside Furniture: Umpire Chair, Service Judge, Towel Bins, Line Chairs & TV Camera ===
  const chairMetalMat = new MeshStandardMaterial({ color: '#64748b', roughness: 0.28, metalness: 0.84, envMapIntensity: 1.2 });
  const chairSeatMat = new MeshStandardMaterial({ color: '#111827', roughness: 0.50, metalness: 0.08 });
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
  // Crossbars & non-slip ladder treads
  for (const ry of [0.38, 0.74, 1.10, 1.44]) {
    const rung = new Mesh(new BoxGeometry(0.52, 0.026, 0.055), chromeMat);
    rung.position.set(0, ry, 0.26);
    umpireChair.add(rung);
    if (ry < 1.3) {
      const backBar = new Mesh(new BoxGeometry(0.52, 0.022, 0.022), chairMetalMat);
      backBar.position.set(0, ry, -0.26);
      umpireChair.add(backBar);
    }
  }
  // BWF front & side tournament skirt panels
  const apronTexPanel = createLabelPanelTexture('UMPIRE', '#071b30', '#e0f2fe', '#10b981');
  const apronMatPanel = new MeshStandardMaterial({ map: apronTexPanel, roughness: 0.62, side: DoubleSide });
  const apronPanel = new Mesh(new PlaneGeometry(0.56, 0.92), apronMatPanel);
  apronPanel.rotation.y = Math.PI / 2;
  apronPanel.position.set(0.285, 1.02, 0);
  umpireChair.add(apronPanel);
  const sideSkirt = new Mesh(new PlaneGeometry(0.52, 0.92), apronMatPanel);
  sideSkirt.position.set(0, 1.02, -0.285);
  umpireChair.add(sideSkirt);

  const seat = new Mesh(new BoxGeometry(0.62, 0.08, 0.56), chairSeatMat);
  seat.position.set(0, 1.65, 0);
  seat.castShadow = true;
  umpireChair.add(seat);
  const backrest = new Mesh(new BoxGeometry(0.10, 0.52, 0.56), chairSeatMat);
  backrest.position.set(-0.28, 1.94, 0);
  umpireChair.add(backrest);
  // Armrests
  for (const az of [-0.27, 0.27]) {
    const arm = new Mesh(new BoxGeometry(0.46, 0.04, 0.06), chairSeatMat);
    arm.position.set(-0.02, 1.84, az);
    umpireChair.add(arm);
  }
  // Side umpire scoring tablet desk + slender gooseneck microphone
  const desk = new Mesh(new BoxGeometry(0.28, 0.03, 0.36), chairMetalMat);
  desk.position.set(0.26, 1.88, 0.14);
  umpireChair.add(desk);
  const tabletScreen = new Mesh(
    new BoxGeometry(0.18, 0.02, 0.24),
    new MeshBasicMaterial({ color: '#38bdf8' })
  );
  tabletScreen.position.set(0.26, 1.90, 0.14);
  umpireChair.add(tabletScreen);
  const micStem = new Mesh(new CylinderGeometry(0.006, 0.008, 0.28, 6), chromeMat);
  micStem.position.set(0.32, 2.02, 0.02);
  micStem.rotation.z = 0.24;
  umpireChair.add(micStem);
  const micHead = new Mesh(new SphereGeometry(0.018, 8, 6), chairSeatMat);
  micHead.position.set(0.28, 2.15, 0.02);
  umpireChair.add(micHead);
  // Seated BWF Chair Umpire (faces +X toward court center & swaps sides cleanly on Change Ends!)
  const umpireOfficial = buildSeatedOfficial('umpire');
  umpireOfficial.group.position.set(0, 1.69, 0);
  umpireChair.add(umpireOfficial.group);
  orientationGroup.add(umpireChair);

  // Service Judge Chair + official 1.15m acrylic height gauge + upright 3-tube shuttle caddy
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
    new MeshStandardMaterial({ color: '#38bdf8', emissive: '#0284c7', emissiveIntensity: 0.45, transparent: true, opacity: 0.80, roughness: 0.15 })
  );
  gaugeBar.position.set(-0.38, 1.15, 0.22);
  svcChair.add(gaugeBar);
  const tubeMat = new MeshStandardMaterial({ color: '#0284c7', roughness: 0.30, metalness: 0.25 });
  const capGoldMat = new MeshStandardMaterial({ color: '#fbbf24', roughness: 0.32, metalness: 0.6 });
  for (let ti = 0; ti < 3; ti++) {
    const caddyTube = new Mesh(new CylinderGeometry(0.036, 0.036, 0.42, 10), tubeMat);
    caddyTube.position.set(0.18 + (ti - 1) * 0.082, 0.21, -0.34);
    svcChair.add(caddyTube);
    const tCap = new Mesh(new CylinderGeometry(0.038, 0.038, 0.035, 10), capGoldMat);
    tCap.position.set(0.18 + (ti - 1) * 0.082, 0.43, -0.34);
    svcChair.add(tCap);
  }
  // Seated Service Judge facing -X toward the net / 1.15m service gauge
  const serviceJudgeOfficial = buildSeatedOfficial('service_judge');
  serviceJudgeOfficial.group.rotation.y = Math.PI;
  serviceJudgeOfficial.group.position.set(0, 0.56, 0);
  svcChair.add(serviceJudgeOfficial.group);
  orientationGroup.add(svcChair);

  // Open-top courtside player gear bins with folded towels, tapered sports bottles & spare racket handles
  const boxTexCyan = createLabelPanelTexture('COURT 1', '#0f172a', '#f8fafc', '#0ea5e9');
  const boxTexRed = createLabelPanelTexture('COURT 1', '#0f172a', '#f8fafc', '#ef4444');
  const boxSideCyan = new MeshStandardMaterial({ map: boxTexCyan, roughness: 0.52 });
  const boxSideRed = new MeshStandardMaterial({ map: boxTexRed, roughness: 0.52 });
  const boxDarkMat = new MeshStandardMaterial({ color: '#111827', roughness: 0.62 });
  const towelMat = new MeshStandardMaterial({ color: '#f1f5f9', roughness: 0.92 });
  const bottleMat = new MeshStandardMaterial({ color: '#10b981', roughness: 0.24 });
  const bottleCapMat = new MeshStandardMaterial({ color: '#0f172a', roughness: 0.4 });
  for (const side of [-1, 1]) {
    const sideMat = side < 0 ? boxSideCyan : boxSideRed;
    for (const z of [-2.85, 2.85]) {
      const gearBox = new Mesh(
        new BoxGeometry(0.46, 0.42, 1.25),
        [sideMat, sideMat, boxDarkMat, boxDarkMat, boxDarkMat, boxDarkMat]
      );
      gearBox.position.set(side * 4.98, 0.21, z);
      gearBox.castShadow = true;
      gearBox.receiveShadow = true;
      orientationGroup.add(gearBox);

      // Folded white cotton towel resting cleanly atop gear box
      const towel = new Mesh(new BoxGeometry(0.28, 0.055, 0.34), towelMat);
      towel.position.set(side * 4.96, 0.448, z - 0.26);
      towel.rotation.y = side * 0.14;
      orientationGroup.add(towel);

      // Spare racket handle poking upright at slight angle
      const spareGrip = new Mesh(new CylinderGeometry(0.014, 0.016, 0.24, 8), bottleCapMat);
      spareGrip.position.set(side * 4.94, 0.51, z + 0.36);
      spareGrip.rotation.z = side * -0.28;
      orientationGroup.add(spareGrip);
    }
    const tube = new Mesh(new CylinderGeometry(0.04, 0.04, 0.46, 10), tubeMat);
    tube.position.set(side * 4.92, 0.23, -1.9);
    orientationGroup.add(tube);
    const tube2 = new Mesh(new CylinderGeometry(0.04, 0.04, 0.46, 10), tubeMat);
    tube2.position.set(side * 4.82, 0.23, -1.82);
    orientationGroup.add(tube2);
    // Two tapered sports bottles with dark sport caps
    for (const bz of [2.52, 2.66]) {
      const bottle = new Mesh(new CylinderGeometry(0.024, 0.032, 0.22, 8), bottleMat);
      bottle.position.set(side * 4.92, 0.53, bz);
      orientationGroup.add(bottle);
      const bCap = new Mesh(new CylinderGeometry(0.018, 0.022, 0.035, 8), bottleCapMat);
      bCap.position.set(side * 4.92, 0.655, bz);
      orientationGroup.add(bCap);
    }
  }

  // 4 matte-charcoal Line Judge Chairs positioned cleanly on outer apron corners
  for (const [lx, lz, yaw] of [
    [-4.32, -6.55, 0],
    [4.32, -6.55, 0],
    [-4.32, 6.55, Math.PI],
    [4.32, 6.55, Math.PI],
  ] as const) {
    const lj = new Group();
    lj.position.set(lx, 0, lz);
    lj.rotation.y = yaw;
    const ljSeat = new Mesh(new BoxGeometry(0.38, 0.05, 0.36), chairSeatMat);
    ljSeat.position.set(0, 0.42, 0);
    lj.add(ljSeat);
    const ljBack = new Mesh(new BoxGeometry(0.36, 0.30, 0.045), chairSeatMat);
    ljBack.position.set(0, 0.59, -0.16);
    lj.add(ljBack);
    for (const sx of [-0.15, 0.15]) {
      for (const sz of [-0.14, 0.14]) {
        const leg = new Mesh(new CylinderGeometry(0.014, 0.014, 0.42, 6), chairMetalMat);
        leg.position.set(sx, 0.21, sz);
        lj.add(leg);
      }
    }
    orientationGroup.add(lj);
  }

  // Broadcast TV Camera on Tripod at far-right courtside corner
  const tvCam = new Group();
  tvCam.position.set(4.85, 0, -7.85);
  tvCam.rotation.y = -0.58;
  const tripodMat = new MeshStandardMaterial({ color: '#111827', roughness: 0.48, metalness: 0.65 });
  for (let i = 0; i < 3; i++) {
    const ang = (i / 3) * Math.PI * 2 + 0.35;
    const leg = new Mesh(new CylinderGeometry(0.018, 0.012, 1.38, 8), tripodMat);
    leg.position.set(Math.sin(ang) * 0.24, 0.62, Math.cos(ang) * 0.24);
    leg.rotation.z = Math.sin(ang) * 0.32;
    leg.rotation.x = -Math.cos(ang) * 0.32;
    tvCam.add(leg);
  }
  const camBody = new Mesh(new BoxGeometry(0.24, 0.20, 0.38), tripodMat);
  camBody.position.set(0, 1.32, 0);
  tvCam.add(camBody);
  const camLens = new Mesh(new CylinderGeometry(0.072, 0.062, 0.24, 14), chairMetalMat);
  camLens.rotation.x = Math.PI / 2;
  camLens.position.set(0, 1.32, 0.28);
  tvCam.add(camLens);
  const lensGlass = new Mesh(
    new CylinderGeometry(0.056, 0.056, 0.02, 12),
    new MeshStandardMaterial({ color: '#0ea5e9', roughness: 0.1, metalness: 0.9 })
  );
  lensGlass.rotation.x = Math.PI / 2;
  lensGlass.position.set(0, 1.32, 0.40);
  tvCam.add(lensGlass);
  const tallyLed = new Mesh(new BoxGeometry(0.04, 0.025, 0.02), new MeshBasicMaterial({ color: '#ef4444' }));
  tallyLed.position.set(0, 1.44, 0.14);
  tvCam.add(tallyLed);
  orientationGroup.add(tvCam);

  // Live 3D LED Courtside Digital Scoreboard (far-left open stage corner, angled cleanly toward BWF broadcast cam)
  const sbCanvas = document.createElement('canvas');
  sbCanvas.width = 1024;
  sbCanvas.height = 512;
  drawCourtsideScoreboard(sbCanvas, {
    gameNumber: 1,
    playerGames: 0,
    opponentGames: 0,
    playerPoints: 0,
    opponentPoints: 0,
    server: 'player',
    endsSwapped: false,
    playerLabel: 'YOU',
    opponentLabel: 'AI PRO',
  });
  const sbTex = new CanvasTexture(sbCanvas);
  sbTex.colorSpace = SRGBColorSpace;
  sbTex.anisotropy = anisotropy;

  const sbStand = new Group();
  sbStand.position.set(-4.68, 0, -7.85);
  sbStand.rotation.y = 0.44;
  const sbPedestal = new Mesh(new BoxGeometry(0.28, 0.96, 0.24), pillarMat);
  sbPedestal.position.set(0, 0.48, -0.06);
  sbPedestal.castShadow = true;
  sbStand.add(sbPedestal);
  const sbBase = new Mesh(new BoxGeometry(1.12, 0.08, 0.56), pillarMat);
  sbBase.position.set(0, 0.04, 0);
  sbStand.add(sbBase);
  const sbCabinet = new Mesh(new BoxGeometry(2.12, 1.08, 0.16), pillarMat);
  sbCabinet.position.set(0, 1.38, 0);
  sbCabinet.castShadow = true;
  sbStand.add(sbCabinet);
  const sbScreen = new Mesh(
    new PlaneGeometry(1.98, 0.96),
    new MeshBasicMaterial({ map: sbTex })
  );
  sbScreen.position.set(0, 1.38, 0.086);
  sbStand.add(sbScreen);
  const sbRimTop = new Mesh(
    new BoxGeometry(2.14, 0.035, 0.18),
    new MeshBasicMaterial({ color: '#10b981' })
  );
  sbRimTop.position.set(0, 1.93, 0);
  sbStand.add(sbRimTop);
  group.add(sbStand);
  let lastSbKey = '';
  let officialAnimTime = 0;

  // === 7. Theater-Dark 5-Tier Stadium Bowl + Atmospheric Silhouette Crowd ===
  const tierMat = new MeshStandardMaterial({ color: '#090d14', roughness: 0.92, metalness: 0.05 });
  const railMat = new MeshStandardMaterial({ color: '#1e293b', roughness: 0.55, metalness: 0.45 });
  const aisleGlowCool = new MeshBasicMaterial({ color: '#1e293b', transparent: true, opacity: 0.28 });
  const aisleGlowWarm = new MeshBasicMaterial({ color: '#272e3a', transparent: true, opacity: 0.20 });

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

  // Two-draw-call InstancedMesh crowd with theater-shadowed silhouette apparel (zero distracting bright dots!)
  const torsoGeo = new BoxGeometry(0.42, 0.52, 0.24);
  const headGeo = new SphereGeometry(0.11, 6, 5);
  const torsoMat = new MeshStandardMaterial({ color: '#ffffff', roughness: 0.95, metalness: 0.0 });
  const headMat = new MeshStandardMaterial({ color: '#ffffff', roughness: 0.95, metalness: 0.0 });
  const torsoInst = new InstancedMesh(torsoGeo, torsoMat, crowdPositions.length);
  const headInst = new InstancedMesh(headGeo, headMat, crowdPositions.length);

  const jacketPalette = [
    '#121721', '#161c28', '#1a212e', '#131f22',
    '#1d1a24', '#18202c', '#1f1e22', '#141b26',
  ];
  const skinPalette = ['#2b2f38', '#323640', '#262a33', '#383b44'];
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

  // 2nd-Tier Balcony Scrolling LED Fascia Ribbon (subtle atmospheric stadium bowl depth)
  const balconyRibbonTex = bannerTex.clone();
  balconyRibbonTex.needsUpdate = true;
  balconyRibbonTex.repeat.set(2, 1);
  const balconyRibbonMat = new MeshBasicMaterial({ map: balconyRibbonTex, transparent: true, opacity: 0.34 });
  for (const side of [-1, 1]) {
    const sideRibbon = new Mesh(new PlaneGeometry(31.0, 0.42), balconyRibbonMat);
    sideRibbon.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    sideRibbon.position.set(side * 11.6, 2.62, 0);
    group.add(sideRibbon);
  }
  const farRibbon = new Mesh(new PlaneGeometry(27.0, 0.44), balconyRibbonMat);
  farRibbon.position.set(0, 2.62, -13.8);
  group.add(farRibbon);

  // Restrained warm-chalk architectural aisle step pin-lights (1 InstancedMesh draw call)
  const stepLightGeo = new BoxGeometry(0.24, 0.05, 0.14);
  const stepLightMat = new MeshBasicMaterial({ color: '#cbd5e1', transparent: true, opacity: 0.24 });
  const stepInst = new InstancedMesh(stepLightGeo, stepLightMat, 40);
  let stepIdx = 0;
  for (let i = 0; i < 5; i++) {
    const h = 0.75 + i * 0.92;
    const distX = 10.6 + i * 1.95;
    const distZ = 12.8 + i * 1.95;
    for (const sx of [-1, 1]) {
      for (const zOff of [-6.0, 6.0]) {
        tmpMat.makeTranslation(sx * (distX - 0.92), h + 0.46, zOff);
        stepInst.setMatrixAt(stepIdx++, tmpMat);
      }
      tmpMat.makeTranslation(sx * 7.2, h + 0.46, -(distZ - 0.92));
      stepInst.setMatrixAt(stepIdx++, tmpMat);
      tmpMat.makeTranslation(sx * 7.2, h + 0.46, distZ - 0.92);
      stepInst.setMatrixAt(stepIdx++, tmpMat);
    }
  }
  stepInst.instanceMatrix.needsUpdate = true;
  group.add(stepInst);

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
    color: '#e2e8f0',
    size: 0.20,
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

  const playerFootRingMat = new MeshBasicMaterial({
    color: '#22d3ee',
    side: DoubleSide,
    transparent: true,
    opacity: 0.62,
    depthWrite: false,
  });
  const playerFootRing = new Mesh(new RingGeometry(0.29, 0.34, 40), playerFootRingMat);
  playerFootRing.rotation.x = -Math.PI / 2;
  playerFootRing.position.y = 0.012;
  playerFootRing.visible = false;
  scene.add(playerFootRing);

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
    updatePlayerFootRing(pos: Vector3 | null, visible: boolean, colorHex = '#22d3ee') {
      if (!pos || !visible) {
        playerFootRing.visible = false;
        return;
      }
      playerFootRing.visible = true;
      playerFootRing.position.set(pos.x, 0.012, pos.z);
      playerFootRingMat.color.set(colorHex);
    },
    triggerNetRipple(hitX: number, hitY: number, dirZ: number, strength = 1.0) {
      rippleTime = 0;
      rippleHitX = Math.max(-3.0, Math.min(3.0, hitX));
      rippleHitY = Math.max(0.8, Math.min(1.56, hitY));
      rippleDirZ = dirZ >= 0 ? 1 : -1;
      rippleAmp = Math.max(0.25, Math.min(1.4, strength));
    },
    updateArena(dt: number) {
      // Smooth continuous LED perimeter banner & 2nd-tier balcony ribbon scroll
      bannerTex.offset.x = (bannerTex.offset.x + dt * 0.028) % 1;
      balconyRibbonTex.offset.x = (balconyRibbonTex.offset.x - dt * 0.014 + 1) % 1;

      // Subtle attentive gaze motion on seated umpire & service judge
      officialAnimTime += dt;
      umpireOfficial.headPivot.rotation.y = Math.sin(officialAnimTime * 0.55) * 0.28;
      umpireOfficial.headPivot.rotation.z = Math.sin(officialAnimTime * 0.35) * 0.03;
      serviceJudgeOfficial.headPivot.rotation.y = Math.sin(officialAnimTime * 0.42 + 1.1) * 0.18;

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
        flashMat.opacity = Math.sin(p * Math.PI) * 0.36;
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
    updateScoreboard(state: CourtsideScoreboardState) {
      const key = `${state.gameNumber}|${state.playerGames}|${state.opponentGames}|${state.playerPoints}|${state.opponentPoints}|${state.server}|${state.endsSwapped ? 1 : 0}|${state.playerLabel ?? ''}|${state.opponentLabel ?? ''}`;
      if (key === lastSbKey) return;
      lastSbKey = key;
      drawCourtsideScoreboard(sbCanvas, state);
      sbTex.needsUpdate = true;
    },
    setCourtEndsSwapped(swapped: boolean) {
      courtEndsSwapped = swapped;
      orientationGroup.rotation.y = swapped ? Math.PI : 0;
      keyLight.position.x = swapped ? -4.2 : 4.2;
      rimLight.position.x = swapped ? 5.5 : -5.5;
      backdropWallMat.map = swapped ? backdropTexB : backdropTexA;
      backdropWallMat.needsUpdate = true;
      pillarAccentMat.color.set(swapped ? '#8a6630' : '#2c5268');
    },
    isCourtEndsSwapped() {
      return courtEndsSwapped;
    },
  };
}
