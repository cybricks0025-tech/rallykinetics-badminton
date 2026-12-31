import { MathUtils, PerspectiveCamera, Vector3 } from 'three';
import type { CameraMode } from '../config/constants.ts';

export class CameraRig {
  public mode: CameraMode = 'immersive';
  public readonly camera: PerspectiveCamera;

  private readonly currentPos = new Vector3(0, 2.8, 8.2);
  private readonly currentLook = new Vector3(0, 1.3, 0.2);
  private readonly desiredPos = new Vector3();
  private readonly desiredLook = new Vector3();

  // Interactive orbit controls for Biomechanics Close-up view (right-side profile avoids head occlusion!)
  private orbitYaw = 1.48;
  private orbitPitch = 0.08;
  private orbitRadius = 3.85;
  private isDragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;

  // Impact micro-shake & FOV punch for tactile smash/drive feel
  private kickStrength = 0;
  private kickTimer = 0;
  private fovPunch = 0;

  constructor(aspect: number, domElement: HTMLElement) {
    this.camera = new PerspectiveCamera(52, aspect, 0.08, 120);
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLook);

    domElement.addEventListener('pointerdown', (e) => {
      if (
        this.mode === 'biomechanics' &&
        e.button === 0 &&
        !(e.target as HTMLElement)?.closest('.touch-controls, .panel, button, input, select, label')
      ) {
        this.isDragging = true;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
      }
    });
    window.addEventListener('pointerup', () => {
      this.isDragging = false;
    });
    window.addEventListener('pointermove', (e) => {
      if (!this.isDragging || this.mode !== 'biomechanics') return;
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.orbitYaw -= dx * 0.008;
      this.orbitPitch = MathUtils.clamp(this.orbitPitch + dy * 0.006, -0.35, 0.95);
    });
    domElement.addEventListener(
      'wheel',
      (e) => {
        if (this.mode !== 'biomechanics') return;
        this.orbitRadius = MathUtils.clamp(this.orbitRadius + e.deltaY * 0.0018, 0.55, 3.6);
      },
      { passive: true }
    );
  }

  public cycleMode(): CameraMode {
    const order: CameraMode[] = ['immersive', 'bwf', 'biomechanics'];
    const idx = order.indexOf(this.mode);
    this.mode = order[(idx + 1) % order.length];
    return this.mode;
  }

  public setMode(mode: CameraMode): void {
    this.mode = mode;
  }

  public setOrbit(yaw?: number, pitch?: number, radius?: number): void {
    if (yaw !== undefined) this.orbitYaw = yaw;
    if (pitch !== undefined) this.orbitPitch = MathUtils.clamp(pitch, -0.35, 0.95);
    if (radius !== undefined) this.orbitRadius = MathUtils.clamp(radius, 0.45, 5.2);
  }

  public triggerImpactKick(intensity: number): void {
    this.kickStrength = Math.max(this.kickStrength, intensity);
    this.kickTimer = 0.16;
    this.fovPunch = Math.max(this.fovPunch, intensity * 2.2);
  }

  public resize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  public update(
    realDt: number,
    playerPos: Vector3,
    racketHandPos: Vector3,
    shuttlePos: Vector3,
    isPaused: boolean
  ): void {
    let targetFov = 52;

    const aspect = this.camera.aspect;
    if (this.mode === 'immersive') {
      targetFov = 56 + (aspect > 1.85 ? MathUtils.clamp((aspect - 1.85) * 6, 0, 4) : 0);
      this.desiredPos.set(
        playerPos.x * 0.62,
        2.32,
        MathUtils.clamp(playerPos.z + 3.45, 4.1, 10.8)
      );
      this.desiredLook.set(
        playerPos.x * 0.4 + shuttlePos.x * 0.25,
        MathUtils.clamp(1.28 + shuttlePos.y * 0.14, 1.1, 2.3),
        MathUtils.clamp(playerPos.z - 4.2, -3.5, 1.5)
      );
    } else if (this.mode === 'bwf') {
      // Dynamic BWF broadcast TV camera with aspect FOV compensation for mobile landscape/portrait
      const wideComp = aspect > 1.85 ? MathUtils.clamp((aspect - 1.85) * 9, 0, 5.5) : 0;
      const narrowComp = aspect < 1.35 ? MathUtils.clamp((1.35 - aspect) * 26, 0, 18) : 0;
      targetFov = 37 + wideComp + narrowComp;
      const panX = MathUtils.clamp(shuttlePos.x * 0.16 + playerPos.x * 0.10, -0.85, 0.85);
      const netZoom = MathUtils.clamp((3.2 - Math.abs(shuttlePos.z)) * 0.18, 0, 0.55);
      this.desiredPos.set(panX, 6.1 - netZoom * 0.45, 11.4 - netZoom * 1.1);
      this.desiredLook.set(panX * 0.65, 1.05, -0.45);
    } else {
      // Biomechanics view: full-body framing when zoomed out, crisp handle close-up when zoomed in!
      targetFov = 42;
      const isHandCloseUp = this.orbitRadius <= 1.25;
      const focusX = isHandCloseUp ? racketHandPos.x : playerPos.x;
      const focusY = isHandCloseUp ? racketHandPos.y - 0.04 : playerPos.y + 1.12;
      const focusZ = isHandCloseUp ? racketHandPos.z - 0.08 : playerPos.z - 0.25;

      this.desiredLook.set(focusX, focusY, focusZ);
      const dist = this.orbitRadius;
      this.desiredPos.set(
        focusX + Math.sin(this.orbitYaw) * Math.cos(this.orbitPitch) * dist,
        Math.max(0.35, focusY + Math.sin(this.orbitPitch) * dist + (isHandCloseUp ? 0.04 : 0.08)),
        focusZ + Math.cos(this.orbitYaw) * Math.cos(this.orbitPitch) * dist
      );
    }

    const alpha = isPaused && this.mode === 'biomechanics' ? Math.min(1, realDt * 18) : Math.min(1, realDt * 6.5);
    this.currentPos.lerp(this.desiredPos, alpha);
    this.currentLook.lerp(this.desiredLook, alpha);

    let shakeX = 0;
    let shakeY = 0;
    if (!isPaused && this.kickTimer > 0) {
      this.kickTimer = Math.max(0, this.kickTimer - realDt);
      const decay = this.kickTimer / 0.16;
      const wave = Math.sin(this.kickTimer * 95) * this.kickStrength * decay * 0.045;
      shakeX = wave * 0.7;
      shakeY = wave;
      if (this.kickTimer <= 0) {
        this.kickStrength = 0;
      }
    }
    if (!isPaused) {
      this.fovPunch = Math.max(0, this.fovPunch - realDt * 12.5);
    }

    const finalFov = targetFov + (isPaused ? 0 : this.fovPunch);
    this.camera.fov = MathUtils.lerp(this.camera.fov, finalFov, Math.min(1, realDt * 10));
    this.camera.updateProjectionMatrix();
    this.camera.position.set(this.currentPos.x + shakeX, this.currentPos.y + shakeY, this.currentPos.z);
    this.camera.lookAt(this.currentLook);
  }

  /** Dramatic low courtside TV highlight replay camera sweeping along the right-front sideline. */
  public updateReplay(realDt: number, shuttlePos: Vector3, playerPos: Vector3, progress01: number): void {
    const p = MathUtils.clamp(progress01, 0, 1);
    this.desiredPos.set(
      MathUtils.lerp(5.1, 4.1, p),
      MathUtils.lerp(1.85, 2.15, p),
      MathUtils.lerp(6.5, 3.4, p)
    );
    this.desiredLook.set(
      playerPos.x * 0.65 + shuttlePos.x * 0.35,
      MathUtils.clamp(1.15 + shuttlePos.y * 0.12, 0.95, 1.85),
      playerPos.z * 0.65 + shuttlePos.z * 0.35
    );
    const alpha = Math.min(1, realDt * 7.5);
    this.currentPos.lerp(this.desiredPos, alpha);
    this.currentLook.lerp(this.desiredLook, alpha);
    this.camera.fov = MathUtils.lerp(this.camera.fov, 42, Math.min(1, realDt * 8));
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLook);
  }
}
