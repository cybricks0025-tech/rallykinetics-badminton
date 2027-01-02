import { MathUtils, PerspectiveCamera, Vector3 } from 'three';
import type { CameraMode } from '../config/constants.ts';
import type { ReplayFocus } from '../game/ReplaySystem.ts';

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

  // Dynamic BWF follow toggle & 360° replay orbit controls
  private dynamicBwfFollow = true;
  private mobileLandscapeBroadcast = false;
  private replayActive = false;
  private replayAz = 0.72;
  private replayEl = 0.22;
  private replayDist = 4.65;

  // Impact directional recoil kick & micro-FOV compression for tactile smash/drive/mishit feel
  private kickStrength = 0;
  private kickElapsed = 0;
  private kickDuration = 0.145;
  private kickDirX = 0;
  private kickDirZ = -1;
  private kickStyle: 'punch' | 'jar' = 'punch';
  private fovPunch = 0;

  // Broadcast arc pan triggered on official BWF side-switch (new game / deciding 11pt interval)
  private sideSwitchSweepElapsed = 99;
  private readonly sideSwitchSweepDuration = 1.25;
  private sideSwitchSweepDir = 1;

  constructor(aspect: number, domElement: HTMLElement) {
    this.camera = new PerspectiveCamera(52, aspect, 0.08, 120);
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLook);

    domElement.addEventListener('pointerdown', (e) => {
      if (
        (this.mode === 'biomechanics' || this.replayActive) &&
        e.button === 0 &&
        !(e.target as HTMLElement)?.closest('.touch-controls, .panel, .replay-deck, button, input, select, label')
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
      if (!this.isDragging) return;
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      if (this.replayActive) {
        this.replayAz -= dx * 0.009;
        this.replayEl = MathUtils.clamp(this.replayEl + dy * 0.007, 0.04, 1.42);
      } else if (this.mode === 'biomechanics') {
        this.orbitYaw -= dx * 0.008;
        this.orbitPitch = MathUtils.clamp(this.orbitPitch + dy * 0.006, -0.35, 0.95);
      }
    });
    domElement.addEventListener(
      'wheel',
      (e) => {
        if (this.replayActive) {
          this.replayDist = MathUtils.clamp(this.replayDist * Math.exp(e.deltaY * 0.001), 1.45, 9.5);
        } else if (this.mode === 'biomechanics') {
          this.orbitRadius = MathUtils.clamp(this.orbitRadius + e.deltaY * 0.0018, 0.55, 3.6);
        }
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

  public setDynamicBwfFollow(enabled: boolean): void {
    this.dynamicBwfFollow = enabled;
  }

  public isDynamicBwfFollow(): boolean {
    return this.dynamicBwfFollow;
  }

  public setMobileLandscapeBroadcast(enabled: boolean): void {
    this.mobileLandscapeBroadcast = enabled;
  }

  public setReplayOrbitActive(
    active: boolean,
    isHighlight = false,
    focus: ReplayFocus = 'player'
  ): void {
    this.replayActive = active;
    this.isDragging = false;
    if (active) {
      if (isHighlight) {
        // Heroic close-up low-angle 3/4 broadcast framing
        this.replayAz = focus === 'opponent' ? -2.42 : 0.60;
        this.replayEl = 0.15;
        this.replayDist = 3.05;
      } else {
        this.replayAz = 0.72;
        this.replayEl = 0.22;
        this.replayDist = 4.65;
      }
    }
  }

  public setReplayOrbit(az?: number, el?: number, dist?: number): void {
    if (az !== undefined) this.replayAz = az;
    if (el !== undefined) this.replayEl = MathUtils.clamp(el, 0.04, 1.42);
    if (dist !== undefined) this.replayDist = MathUtils.clamp(dist, 1.45, 9.5);
  }

  public triggerImpactKick(
    intensity: number,
    dirX = 0,
    dirZ = -1,
    style: 'punch' | 'jar' = 'punch'
  ): void {
    const len = Math.hypot(dirX, dirZ);
    const nx = len > 1e-4 ? dirX / len : 0;
    const nz = len > 1e-4 ? dirZ / len : -1;
    this.kickStrength = Math.max(this.kickStrength * 0.45, intensity);
    this.kickElapsed = 0;
    this.kickDuration = style === 'jar' ? 0.115 : 0.145;
    this.kickDirX = nx;
    this.kickDirZ = nz;
    this.kickStyle = style;
    if (style === 'punch') {
      const targetPunch = -Math.min(2.5, intensity * 1.65);
      this.fovPunch = Math.min(this.fovPunch, targetPunch);
    } else {
      this.fovPunch = Math.min(0, this.fovPunch * 0.5);
    }
  }

  public triggerSideSwitchSweep(endsSwapped: boolean): void {
    this.sideSwitchSweepElapsed = 0;
    this.sideSwitchSweepDir = endsSwapped ? 1 : -1;
  }

  public getKickDebugState() {
    return {
      kickStrength: this.kickStrength,
      kickElapsed: this.kickElapsed,
      kickDuration: this.kickDuration,
      fovPunch: this.fovPunch,
      kickStyle: this.kickStyle,
    };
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
      // Dynamic BWF broadcast TV camera with elevated full-court mobile landscape framing
      const wideFactor = MathUtils.clamp((aspect - 1.68) / 0.40, 0, 1);
      const broadcastBlend = Math.max(wideFactor, this.mobileLandscapeBroadcast ? 1 : 0);
      const narrowComp = aspect < 1.35 ? MathUtils.clamp((1.35 - aspect) * 32, 0, 26) : 0;
      targetFov = 37 + broadcastBlend * 6.0 + narrowComp;
      const portraitPullBack = aspect < 1.25 ? MathUtils.clamp((1.25 - aspect) * 2.2, 0, 1.55) : 0;
      const portraitLiftZ = aspect < 1.25 ? 0.55 : 0;

      if (this.dynamicBwfFollow) {
        const panX = MathUtils.clamp(playerPos.x * 0.34 + shuttlePos.x * 0.18, -1.35, 1.35);
        const depthShift = Math.tanh((playerPos.z - 3.65) * 0.55);
        const netZoom = MathUtils.clamp((3.4 - Math.abs(shuttlePos.z)) * 0.22, 0, 0.72);
        const shuttleLiftY = MathUtils.clamp((shuttlePos.y - 1.3) * 0.14, 0, 0.52);

        const basePosY = MathUtils.lerp(5.95, 8.25, broadcastBlend) + portraitPullBack * 0.32;
        const basePosZ = MathUtils.lerp(11.45, 13.15, broadcastBlend) + portraitPullBack;
        const baseLookY = MathUtils.lerp(1.02, 0.26, broadcastBlend);
        const baseLookZ = MathUtils.lerp(-0.42, 1.30, broadcastBlend) + portraitLiftZ;
        const followScale = MathUtils.lerp(1.0, 0.40, broadcastBlend);
        const panScale = MathUtils.lerp(1.0, 0.62, broadcastBlend);

        this.desiredPos.set(
          panX * panScale,
          basePosY + depthShift * 0.32 * followScale - netZoom * 0.42 * followScale,
          basePosZ + depthShift * 0.75 * followScale - netZoom * 1.05 * followScale
        );
        this.desiredLook.set(
          panX * 0.55 * panScale + shuttlePos.x * 0.08,
          baseLookY + shuttleLiftY * MathUtils.lerp(1.0, 0.85, broadcastBlend),
          baseLookZ + depthShift * 0.65 * followScale
        );
      } else {
        this.desiredPos.set(
          0,
          MathUtils.lerp(6.1, 8.25, broadcastBlend) + portraitPullBack * 0.32,
          MathUtils.lerp(11.4, 13.15, broadcastBlend) + portraitPullBack
        );
        this.desiredLook.set(
          0,
          MathUtils.lerp(1.05, 0.25, broadcastBlend),
          MathUtils.lerp(-0.45, 1.30, broadcastBlend) + portraitLiftZ
        );
      }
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

    // Broadcast horizontal arc sweep during BWF side-switch transitions
    if (!isPaused && this.sideSwitchSweepElapsed < this.sideSwitchSweepDuration) {
      this.sideSwitchSweepElapsed = Math.min(
        this.sideSwitchSweepDuration,
        this.sideSwitchSweepElapsed + realDt
      );
      if (this.mode === 'bwf' || this.mode === 'immersive') {
        const arc = Math.sin(
          Math.min(1, this.sideSwitchSweepElapsed / this.sideSwitchSweepDuration) * Math.PI
        );
        this.desiredPos.x += arc * this.sideSwitchSweepDir * 2.15;
        this.desiredPos.y += arc * 0.55;
      }
    }

    const alpha =
      isPaused && this.mode === 'biomechanics'
        ? Math.min(1, realDt * 18)
        : this.mode === 'bwf'
          ? 1 - Math.exp(-realDt * 4.6)
          : Math.min(1, realDt * 6.5);
    this.currentPos.lerp(this.desiredPos, alpha);
    this.currentLook.lerp(this.desiredLook, alpha);

    let shakeX = 0;
    let shakeY = 0;
    let shakeZ = 0;
    if (!isPaused && this.kickStrength > 1e-4 && this.kickElapsed < this.kickDuration) {
      this.kickElapsed = Math.min(this.kickDuration, this.kickElapsed + realDt);
      const t = this.kickElapsed / Math.max(1e-4, this.kickDuration);
      if (this.kickStyle === 'punch') {
        const env = Math.sin(t * Math.PI) * Math.exp(-t * 3.6);
        const rebound = 0.24 * Math.sin(t * Math.PI * 3.0) * (1 - t);
        const amp = this.kickStrength * (env + rebound);
        shakeX = -this.kickDirX * amp * 0.036;
        shakeY = -amp * 0.044;
        shakeZ = this.kickDirZ * amp * 0.026;
      } else {
        const chatter = Math.sin(t * Math.PI * 5.5) * Math.exp(-t * 4.2) * this.kickStrength;
        shakeX = chatter * 0.038;
        shakeY = -Math.abs(chatter) * 0.016;
        shakeZ = 0;
      }
      if (this.kickElapsed >= this.kickDuration) {
        this.kickStrength = 0;
      }
    }
    if (!isPaused) {
      this.fovPunch = MathUtils.lerp(this.fovPunch, 0, Math.min(1, realDt * 13.5));
      if (Math.abs(this.fovPunch) < 0.01) this.fovPunch = 0;
    }

    const finalFov = targetFov + (isPaused ? 0 : this.fovPunch);
    this.camera.fov = MathUtils.lerp(this.camera.fov, finalFov, Math.min(1, realDt * 10));
    this.camera.updateProjectionMatrix();
    this.camera.position.set(
      this.currentPos.x + shakeX,
      this.currentPos.y + shakeY,
      this.currentPos.z + shakeZ
    );
    this.camera.lookAt(this.currentLook);
  }

  /** Interactive 360° free-orbit slow-mo replay camera with focus switching (player / opponent / court) & close-up highlight pan. */
  public updateReplay(
    realDt: number,
    shuttlePos: Vector3,
    playerPos: Vector3,
    _progress01: number,
    opponentPos?: Vector3,
    focus: ReplayFocus = 'player',
    isHighlight = false,
    focusHipOffsetY = 0
  ): void {
    if (isHighlight && !this.isDragging) {
      this.replayAz += realDt * 0.24;
    }
    const liftY = isHighlight ? 1.18 + Math.max(0, focusHipOffsetY) * 0.65 : 1.12;
    if (focus === 'court') {
      this.desiredLook.set(0, 1.05, 0);
    } else if (focus === 'opponent') {
      if (opponentPos) {
        this.desiredLook.set(opponentPos.x, liftY, opponentPos.z);
      } else {
        this.desiredLook.set(shuttlePos.x, Math.max(0.8, shuttlePos.y), shuttlePos.z);
      }
    } else {
      this.desiredLook.set(playerPos.x, liftY, playerPos.z);
    }

    const effDist = focus === 'court' ? Math.min(11.5, this.replayDist * 1.95) : this.replayDist;
    const cosEl = Math.cos(this.replayEl);
    this.desiredPos.set(
      MathUtils.clamp(this.desiredLook.x + Math.sin(this.replayAz) * cosEl * effDist, -9.5, 9.5),
      Math.max(0.42, this.desiredLook.y + Math.sin(this.replayEl) * effDist),
      MathUtils.clamp(this.desiredLook.z + Math.cos(this.replayAz) * cosEl * effDist, -13.5, 13.5)
    );

    const aspect = this.camera.aspect;
    const wideComp = aspect > 1.85 ? MathUtils.clamp((aspect - 1.85) * 8, 0, 5) : 0;
    const narrowComp = aspect < 1.35 ? MathUtils.clamp((1.35 - aspect) * 24, 0, 16) : 0;
    const targetFov = (isHighlight ? 38 : 44) + wideComp + narrowComp;

    const alpha = 1 - Math.exp(-realDt * 12);
    this.currentPos.lerp(this.desiredPos, alpha);
    this.currentPos.y = Math.max(0.38, this.currentPos.y);
    this.currentLook.lerp(this.desiredLook, alpha);
    this.camera.fov = MathUtils.lerp(this.camera.fov, targetFov, Math.min(1, realDt * 8));
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLook);
  }
}
