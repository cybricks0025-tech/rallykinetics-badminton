import { Camera, MathUtils, Plane, Raycaster, Vector2, Vector3 } from 'three';
import { COURT, type DrillMode } from '../config/constants.ts';
import type { ShotIntent } from '../character/PlayerController.ts';

export interface InputFrame {
  moveX: number;
  moveZ: number;
  aimTarget: Vector3;
  aimActive: boolean;
  shotAction: ShotIntent | null;
  shotBufferExpired: ShotIntent | null;
  heldShotIntent: ShotIntent | null;
  heldShotDuration: number;
  shotReleased: { intent: ShotIntent; heldSec: number } | null;
  lungeDashPressed: boolean;
  cycleCameraPressed: boolean;
  toggleSlowMoPressed: boolean;
  togglePausePressed: boolean;
  toggleGripPreviewPressed: boolean;
  toggleHelpersPressed: boolean;
  toggleSweetSpotPressed: boolean;
  resetFeedPressed: boolean;
  toggleReplayPressed: boolean;
  toggleAutoDemoPressed: boolean;
  arrowLeftPressed: boolean;
  arrowRightPressed: boolean;
  toggleMutePressed: boolean;
  escapePressed: boolean;
  drillSelect: DrillMode | null;
  gamepadConnected: boolean;
  gamepadName: string;
}

const STICK_DEADZONE = 0.16;

export const TOUCH_STICK_TUNING = {
  deadzone: 0.15,
  outerSaturation: 0.92,
  curveExponent: 1.32,
  aimThreshold: 0.20,
} as const;

function applyDeadzone(val: number): number {
  const abs = Math.abs(val);
  if (abs < STICK_DEADZONE) return 0;
  return Math.sign(val) * ((abs - STICK_DEADZONE) / (1 - STICK_DEADZONE));
}

export class InputManager {
  private readonly keys = new Set<string>();
  private readonly raycaster = new Raycaster();
  private readonly floorPlane = new Plane(new Vector3(0, 1, 0), 0);
  private readonly pointerNDC = new Vector2(0, 0);
  private readonly aimTarget = new Vector3(0, 0, -4.6);
  private hasPointerMoved = false;

  // Mobile landscape virtual joystick & smart touch aim
  private touchModeEnabled = false;
  private touchMoveX = 0;
  private touchMoveZ = 0;
  private touchAimBiasX = 0;
  private touchAimBiasZ = 0;
  private hasTouchAimOverride = false;

  private bufferedShot: ShotIntent | null = null;
  private shotBufferTimer = 0;

  // Hold-to-Charge state (coil early, glide into pocket, auto-fire or release at sweet spot!)
  private heldShotIntent: ShotIntent | null = null;
  private heldShotDuration = 0;
  private shotReleasedQueued: { intent: ShotIntent; heldSec: number } | null = null;
  private heldPointerButton: number | null = null;
  private heldKeyCode: string | null = null;
  private heldGpButton: number | null = null;

  private lungeDashQueued = false;
  private cycleCameraQueued = false;
  private toggleSlowMoQueued = false;
  private togglePauseQueued = false;
  private toggleGripQueued = false;
  private toggleHelpersQueued = false;
  private toggleSweetSpotQueued = false;
  private resetFeedQueued = false;
  private toggleReplayQueued = false;
  private toggleAutoDemoQueued = false;
  private arrowLeftQueued = false;
  private arrowRightQueued = false;
  private toggleMuteQueued = false;
  private escapeQueued = false;
  private drillSelectQueued: DrillMode | null = null;

  private prevGpButtons: boolean[] = [];
  public gamepadConnected = false;
  public gamepadName = '';
  private readonly domElement: HTMLElement;

  constructor(domElement: HTMLElement) {
    this.domElement = domElement;
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('gamepadconnected', this.handleGamepadConnected);
    window.addEventListener('gamepaddisconnected', this.handleGamepadDisconnected);

    domElement.addEventListener('pointermove', this.handlePointerMove);
    domElement.addEventListener('pointerdown', this.handlePointerDown);
    domElement.addEventListener('contextmenu', this.handleContextMenu);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('blur', this.handleWindowBlur);
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('gamepadconnected', this.handleGamepadConnected);
    window.removeEventListener('gamepaddisconnected', this.handleGamepadDisconnected);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    this.domElement.removeEventListener('pointermove', this.handlePointerMove);
    this.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.domElement.removeEventListener('contextmenu', this.handleContextMenu);
  }

  public setTouchMode(enabled: boolean): void {
    this.touchModeEnabled = enabled;
    if (enabled) {
      this.hasPointerMoved = false;
    } else {
      this.touchMoveX = 0;
      this.touchMoveZ = 0;
      this.touchAimBiasX = 0;
      this.touchAimBiasZ = 0;
      this.hasTouchAimOverride = false;
    }
  }

  public isTouchMode(): boolean {
    return this.touchModeEnabled;
  }

  public setVirtualStick(x: number, z: number): void {
    const rawLen = Math.hypot(x, z);
    const cx = rawLen > 1 ? x / rawLen : x;
    const cz = rawLen > 1 ? z / rawLen : z;
    const { deadzone, outerSaturation, curveExponent, aimThreshold } = TOUCH_STICK_TUNING;
    const absLen = Math.hypot(cx, cz);
    if (absLen < deadzone) {
      this.touchMoveX = 0;
      this.touchMoveZ = 0;
    } else {
      const norm = Math.min(1, (absLen - deadzone) / (outerSaturation - deadzone));
      const curved = Math.pow(norm, curveExponent);
      this.touchMoveX = (cx / absLen) * curved;
      this.touchMoveZ = (cz / absLen) * curved;
    }
    if (rawLen > aimThreshold) {
      this.touchAimBiasX = MathUtils.clamp(cx, -1, 1);
      this.touchAimBiasZ = MathUtils.clamp(cz, -1, 1);
      this.hasTouchAimOverride = false;
    }
  }

  public setTouchAimSwipe(aimSwipeX: number): void {
    this.touchAimBiasX = MathUtils.clamp(aimSwipeX, -1, 1);
    this.hasTouchAimOverride = true;
  }

  public triggerVirtualShot(intent: ShotIntent, aimSwipeX?: number): void {
    if (aimSwipeX !== undefined && Math.abs(aimSwipeX) > 0.12) {
      this.touchAimBiasX = MathUtils.clamp(aimSwipeX, -1, 1);
      this.hasTouchAimOverride = true;
    }
    this.queueShot(intent);
  }

  public startVirtualShotHold(intent: ShotIntent): void {
    this.beginShotHold(intent);
    this.queueShot(intent);
  }

  public releaseVirtualShotHold(intent: ShotIntent, aimSwipeX?: number): void {
    if (aimSwipeX !== undefined && Math.abs(aimSwipeX) > 0.12) {
      this.touchAimBiasX = MathUtils.clamp(aimSwipeX, -1, 1);
      this.hasTouchAimOverride = true;
    }
    this.endShotHold(intent);
  }

  public cancelHeldShot(): void {
    this.heldShotIntent = null;
    this.heldShotDuration = 0;
    this.shotReleasedQueued = null;
    this.heldPointerButton = null;
    this.heldKeyCode = null;
    this.heldGpButton = null;
  }

  public triggerVirtualLunge(): void {
    this.lungeDashQueued = true;
  }

  private beginShotHold(intent: ShotIntent): void {
    this.heldShotIntent = intent;
    this.heldShotDuration = 0;
    this.shotReleasedQueued = null;
  }

  private endShotHold(intent: ShotIntent): void {
    if (this.heldShotIntent !== intent) return;
    this.shotReleasedQueued = { intent, heldSec: this.heldShotDuration };
    this.heldShotIntent = null;
    this.heldShotDuration = 0;
    this.heldPointerButton = null;
    this.heldKeyCode = null;
    this.heldGpButton = null;
  }

  private handleWindowBlur = (): void => {
    this.keys.clear();
    this.cancelHeldShot();
  };

  private queueShot(intent: ShotIntent): void {
    this.bufferedShot = intent;
    this.shotBufferTimer = 0.16; // 160 ms forgiving input buffer
  }

  private handleContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private handleGamepadConnected = (e: GamepadEvent): void => {
    this.gamepadConnected = true;
    this.gamepadName = e.gamepad.id.slice(0, 38);
  };

  private handleGamepadDisconnected = (): void => {
    this.gamepadConnected = false;
    this.gamepadName = '';
  };

  private handlePointerMove = (e: PointerEvent): void => {
    if (this.touchModeEnabled) return;
    const rect = this.domElement.getBoundingClientRect();
    this.pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.hasPointerMoved = true;
  };

  private handlePointerDown = (e: PointerEvent): void => {
    if (this.touchModeEnabled) return;
    // Ignore UI button/panel/touch-control/replay-deck interactions
    if ((e.target as HTMLElement)?.closest('button, input, select, label, .touch-controls, .panel, .replay-deck')) return;
    if (e.button === 0) {
      this.heldPointerButton = 0;
      this.beginShotHold('clear_lift');
      this.queueShot('clear_lift');
    } else if (e.button === 2) {
      this.heldPointerButton = 2;
      this.beginShotHold('smash_drive');
      this.queueShot('smash_drive');
    } else if (e.button === 1) {
      e.preventDefault();
      this.heldPointerButton = 1;
      this.beginShotHold('drop_net');
      this.queueShot('drop_net');
    }
  };

  private handlePointerUp = (e: PointerEvent): void => {
    if (this.heldPointerButton === null || e.button !== this.heldPointerButton) return;
    const intent: ShotIntent =
      e.button === 0 ? 'clear_lift' : e.button === 2 ? 'smash_drive' : 'drop_net';
    this.endShotHold(intent);
  };

  private handleKeyDown = (e: KeyboardEvent): void => {
    const code = e.code;
    if (!this.keys.has(code)) {
      if (code === 'Space') {
        e.preventDefault();
        this.lungeDashQueued = true;
      } else if (code === 'KeyJ') {
        this.heldKeyCode = code;
        this.beginShotHold('clear_lift');
        this.queueShot('clear_lift');
      } else if (code === 'KeyK') {
        this.heldKeyCode = code;
        this.beginShotHold('smash_drive');
        this.queueShot('smash_drive');
      } else if (code === 'KeyL' || code === 'KeyQ') {
        this.heldKeyCode = code;
        this.beginShotHold('drop_net');
        this.queueShot('drop_net');
      } else if (code === 'KeyE') {
        this.heldKeyCode = code;
        this.beginShotHold('smart_hit');
        this.queueShot('smart_hit');
      } else if (code === 'KeyV') {
        this.cycleCameraQueued = true;
      } else if (code === 'KeyT') {
        this.toggleSlowMoQueued = true;
      } else if (code === 'KeyP') {
        this.togglePauseQueued = true;
      } else if (code === 'KeyG') {
        this.toggleGripQueued = true;
      } else if (code === 'KeyH') {
        this.toggleHelpersQueued = true;
      } else if (code === 'KeyB') {
        this.toggleSweetSpotQueued = true;
      } else if (code === 'KeyR') {
        this.resetFeedQueued = true;
      } else if (code === 'KeyC') {
        this.toggleReplayQueued = true;
      } else if (code === 'KeyU') {
        this.toggleAutoDemoQueued = true;
      } else if (code === 'KeyM') {
        this.toggleMuteQueued = true;
      } else if (code === 'Escape') {
        this.escapeQueued = true;
      } else if (code === 'Digit1') {
        this.drillSelectQueued = 'clear';
      } else if (code === 'Digit2') {
        this.drillSelectQueued = 'net';
      } else if (code === 'Digit3') {
        this.drillSelectQueued = 'drive';
      } else if (code === 'Digit4') {
        this.drillSelectQueued = 'footwork';
      } else if (code === 'Digit5') {
        this.drillSelectQueued = 'ai';
      }
    }
    if (code === 'ArrowLeft') {
      this.arrowLeftQueued = true;
    } else if (code === 'ArrowRight') {
      this.arrowRightQueued = true;
    }
    this.keys.add(code);
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
    if (this.heldKeyCode === e.code && this.heldShotIntent) {
      this.endShotHold(this.heldShotIntent);
    }
  };

  public poll(realDt: number, camera: Camera): InputFrame {
    let moveX = 0;
    let moveZ = 0;

    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) moveX -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) moveX += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveZ -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveZ += 1;

    // Poll Gamepad API (Xbox / DualSense / Switch Pro standard mapping)
    const gps = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = Array.from(gps).find((g) => g && g.connected) ?? null;
    if (gp) {
      this.gamepadConnected = true;
      this.gamepadName = gp.id.slice(0, 38);

      const lx = applyDeadzone(gp.axes[0] ?? 0);
      const ly = applyDeadzone(gp.axes[1] ?? 0);
      if (Math.abs(lx) > 0 || Math.abs(ly) > 0) {
        moveX = lx;
        moveZ = ly;
      }

      const rx = applyDeadzone(gp.axes[2] ?? 0);
      const ry = applyDeadzone(gp.axes[3] ?? 0);
      if (Math.abs(rx) > 0 || Math.abs(ry) > 0) {
        this.aimTarget.x = rx * (COURT.HALF_SINGLES_WIDTH - 0.35);
        this.aimTarget.z = -3.4 + ry * 2.8;
        this.hasPointerMoved = false;
      }

      const justPressed = (idx: number): boolean => {
        const cur = Boolean(gp.buttons[idx]?.pressed);
        const prev = Boolean(this.prevGpButtons[idx]);
        return cur && !prev;
      };

      const justReleased = (idx: number): boolean => {
        const cur = Boolean(gp.buttons[idx]?.pressed);
        const prev = Boolean(this.prevGpButtons[idx]);
        return !cur && prev;
      };

      if (justPressed(0)) { this.heldGpButton = 0; this.beginShotHold('clear_lift'); this.queueShot('clear_lift'); } // A / Cross
      if (justPressed(2)) { this.heldGpButton = 2; this.beginShotHold('smash_drive'); this.queueShot('smash_drive'); } // X / Square
      if (justPressed(1)) { this.heldGpButton = 1; this.beginShotHold('drop_net'); this.queueShot('drop_net'); } // B / Circle
      if (justPressed(3)) { this.heldGpButton = 3; this.beginShotHold('smart_hit'); this.queueShot('smart_hit'); } // Y / Triangle
      if (this.heldGpButton !== null && justReleased(this.heldGpButton) && this.heldShotIntent) {
        this.endShotHold(this.heldShotIntent);
      }
      if (justPressed(4) || justPressed(5)) this.lungeDashQueued = true; // LB / RB
      if (justPressed(8)) this.cycleCameraQueued = true; // Back / Select
      if (justPressed(9)) this.togglePauseQueued = true; // Start / Options

      this.prevGpButtons = gp.buttons.map((b) => b.pressed);
    }

    // Virtual joystick overrides keyboard/gamepad when actively deflected
    if (Math.abs(this.touchMoveX) > 0 || Math.abs(this.touchMoveZ) > 0) {
      moveX = this.touchMoveX;
      moveZ = this.touchMoveZ;
    }

    // Update smart mobile directional aim or mouse aim raycast onto opponent court plane
    if (this.touchModeEnabled) {
      const aimX = this.touchAimBiasX * (COURT.HALF_SINGLES_WIDTH - 0.42);
      const aimZ = -3.8 + this.touchAimBiasZ * 1.9;
      const aimAlpha = Math.min(1, realDt * 12);
      this.aimTarget.x = MathUtils.lerp(this.aimTarget.x, aimX, aimAlpha);
      this.aimTarget.z = MathUtils.lerp(this.aimTarget.z, aimZ, aimAlpha);
      if (!this.hasTouchAimOverride && Math.abs(this.touchMoveX) < 0.12) {
        const decay = Math.exp(-3.2 * realDt);
        this.touchAimBiasX *= decay;
        this.touchAimBiasZ *= decay;
      }
    } else if (this.hasPointerMoved) {
      this.raycaster.setFromCamera(this.pointerNDC, camera);
      const hit = new Vector3();
      if (this.raycaster.ray.intersectPlane(this.floorPlane, hit)) {
        if (hit.z < 0.2) {
          this.aimTarget.set(
            Math.max(-COURT.HALF_SINGLES_WIDTH + 0.3, Math.min(COURT.HALF_SINGLES_WIDTH - 0.3, hit.x)),
            0,
            Math.max(-COURT.HALF_LENGTH + 0.3, Math.min(-0.55, hit.z))
          );
        }
      }
    }

    // Advance hold-to-charge timer
    if (this.heldShotIntent) {
      this.heldShotDuration = Math.min(1.5, this.heldShotDuration + realDt);
    }

    // Decay shot buffer
    let shotAction: ShotIntent | null = null;
    let shotBufferExpired: ShotIntent | null = null;
    if (this.bufferedShot) {
      shotAction = this.bufferedShot;
      this.shotBufferTimer -= realDt;
      if (this.shotBufferTimer <= 0) {
        shotBufferExpired = this.bufferedShot;
        this.bufferedShot = null;
      }
    }

    const shotReleased = this.shotReleasedQueued;
    this.shotReleasedQueued = null;

    const frame: InputFrame = {
      moveX,
      moveZ,
      aimTarget: this.aimTarget.clone(),
      aimActive: true,
      shotAction,
      shotBufferExpired,
      heldShotIntent: this.heldShotIntent,
      heldShotDuration: this.heldShotDuration,
      shotReleased,
      lungeDashPressed: this.lungeDashQueued,
      cycleCameraPressed: this.cycleCameraQueued,
      toggleSlowMoPressed: this.toggleSlowMoQueued,
      togglePausePressed: this.togglePauseQueued,
      toggleGripPreviewPressed: this.toggleGripQueued,
      toggleHelpersPressed: this.toggleHelpersQueued,
      toggleSweetSpotPressed: this.toggleSweetSpotQueued,
      resetFeedPressed: this.resetFeedQueued,
      toggleReplayPressed: this.toggleReplayQueued,
      toggleAutoDemoPressed: this.toggleAutoDemoQueued,
      arrowLeftPressed: this.arrowLeftQueued,
      arrowRightPressed: this.arrowRightQueued,
      toggleMutePressed: this.toggleMuteQueued,
      escapePressed: this.escapeQueued,
      drillSelect: this.drillSelectQueued,
      gamepadConnected: this.gamepadConnected,
      gamepadName: this.gamepadName,
    };

    // Reset edge-triggered flags
    this.lungeDashQueued = false;
    this.cycleCameraQueued = false;
    this.toggleSlowMoQueued = false;
    this.togglePauseQueued = false;
    this.toggleGripQueued = false;
    this.toggleHelpersQueued = false;
    this.toggleSweetSpotQueued = false;
    this.resetFeedQueued = false;
    this.toggleReplayQueued = false;
    this.toggleAutoDemoQueued = false;
    this.arrowLeftQueued = false;
    this.arrowRightQueued = false;
    this.toggleMuteQueued = false;
    this.escapeQueued = false;
    this.drillSelectQueued = null;

    return frame;
  }

  public consumeShotBuffer(): void {
    this.bufferedShot = null;
    this.shotBufferTimer = 0;
    this.hasTouchAimOverride = false;
  }

  public triggerRumble(strong: number, weak: number, durationMs: number): void {
    try {
      const gps = navigator.getGamepads ? navigator.getGamepads() : [];
      const gp = Array.from(gps).find((g) => g && g.connected) as
        | (Gamepad & {
            vibrationActuator?: {
              playEffect?: (
                type: string,
                params: { startDelay: number; duration: number; weakMagnitude: number; strongMagnitude: number }
              ) => Promise<unknown>;
            };
          })
        | undefined;
      void gp?.vibrationActuator?.playEffect?.('dual-rumble', {
        startDelay: 0,
        duration: durationMs,
        weakMagnitude: weak,
        strongMagnitude: strong,
      });
      if (this.touchModeEnabled && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        const pulseMs = Math.max(8, Math.min(45, Math.round(durationMs * strong * 0.5)));
        navigator.vibrate(pulseMs);
      }
    } catch {
      // Ignore browsers/devices without dual-rumble or vibrate support
    }
  }
}
