import type { ShotIntent } from '../character/PlayerController.ts';
import { TOUCH_STICK_TUNING } from './InputManager.ts';

export interface TouchControlsCallbacks {
  onStickMove: (x: number, z: number) => void;
  onShot: (intent: ShotIntent, aimSwipeX?: number) => void;
  onShotStart?: (intent: ShotIntent) => void;
  onShotRelease?: (intent: ShotIntent, aimSwipeX?: number) => void;
  onAimSwipe?: (swipeX: number) => void;
  onLunge: () => void;
}

const DEFAULT_MAX_RADIUS = 46;

/**
 * Multi-touch mobile landscape virtual joystick & thumb-arc action cluster.
 * Uses isolated PointerEvent IDs so movement and strokes work simultaneously.
 */
export class TouchControls {
  private readonly rootEl = document.getElementById('touch-controls')!;
  private readonly stickZone = document.getElementById('touch-stick-zone')!;
  private readonly stickBase = document.getElementById('touch-stick-base')!;
  private readonly stickKnob = document.getElementById('touch-stick-knob')!;
  private readonly btnSmash = document.getElementById('touch-btn-smash')!;
  private readonly btnClear = document.getElementById('touch-btn-clear')!;
  private readonly btnDrop = document.getElementById('touch-btn-drop')!;
  private readonly btnLunge = document.getElementById('touch-btn-lunge')!;
  private readonly btnSmart = document.getElementById('touch-btn-smart')!;
  private readonly rotateOverlay = document.getElementById('rotate-overlay')!;
  private readonly btnRotateFullscreen = document.getElementById('btn-rotate-fullscreen')!;
  private readonly btnRotateDismiss = document.getElementById('btn-rotate-dismiss')!;

  private enabled = false;
  private suppressed = false;
  private portraitDismissed = false;
  private stickPointerId: number | null = null;
  private stickOriginX = 0;
  private stickOriginY = 0;
  private stickMaxRadius = DEFAULT_MAX_RADIUS;

  private readonly callbacks: TouchControlsCallbacks;

  constructor(callbacks: TouchControlsCallbacks) {
    this.callbacks = callbacks;
    this.bindStick();
    this.bindShotButton(this.btnSmash, 'smash_drive');
    this.bindShotButton(this.btnClear, 'clear_lift');
    this.bindShotButton(this.btnDrop, 'drop_net');
    this.bindShotButton(this.btnSmart, 'smart_hit');
    this.bindLungeButton(this.btnLunge);
    this.bindRotateOverlay();
  }

  public static shouldAutoEnable(): boolean {
    if (typeof window === 'undefined') return false;
    const coarse = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;
    return coarse && Math.min(window.innerWidth, window.innerHeight) <= 950;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    document.body.classList.toggle('touch-mode', enabled);
    if (!enabled) {
      this.resetStick();
      this.portraitDismissed = false;
    }
    this.syncVisibility();
  }

  public setSuppressed(suppressed: boolean): void {
    this.suppressed = suppressed;
    if (suppressed) {
      this.resetStick();
    }
    this.syncVisibility();
  }

  public handleViewportChange(): void {
    if (window.innerWidth >= window.innerHeight) {
      this.rotateOverlay.classList.add('hidden');
    } else {
      this.syncRotateOverlay();
    }
  }

  public setServeMode(isPlayerServe: boolean): void {
    this.setButtonLabel(
      this.btnClear,
      isPlayerServe ? '高遠發球' : '高遠 / 挑',
      isPlayerServe ? 'CLEAR' : 'CLEAR'
    );
    this.setButtonLabel(
      this.btnSmash,
      isPlayerServe ? '平快發球' : '殺 / 平抽',
      isPlayerServe ? 'FLICK' : 'SMASH'
    );
    this.setButtonLabel(
      this.btnDrop,
      isPlayerServe ? '網前短球' : '切 / 網前',
      isPlayerServe ? 'SHORT' : 'DROP'
    );
    this.setButtonLabel(
      this.btnSmart,
      isPlayerServe ? '發球' : '智能',
      isPlayerServe ? 'SERVE' : 'HIT'
    );
    this.btnClear.classList.toggle('serve-pulse', isPlayerServe);
    this.btnDrop.classList.toggle('serve-pulse', isPlayerServe);
    this.btnSmash.classList.toggle('serve-pulse', isPlayerServe);
    this.btnSmart.classList.toggle('serve-pulse', isPlayerServe);
  }

  public updateContextualState(
    mode: 'idle' | 'smash_chance' | 'drive_chance' | 'net_chance' | 'defense',
    chargingIntent: ShotIntent | null,
    charge01: number,
    isPlayerServe: boolean
  ): void {
    if (!isPlayerServe) {
      if (mode === 'smash_chance') {
        this.setButtonLabel(this.btnSmash, '殺球！', 'SMASH');
      } else if (mode === 'drive_chance') {
        this.setButtonLabel(this.btnSmash, '平抽', 'DRIVE');
      } else {
        this.setButtonLabel(this.btnSmash, '殺 / 平抽', 'SMASH');
      }
    }
    this.btnSmash.classList.toggle('smash-opportunity', !isPlayerServe && mode === 'smash_chance');
    this.btnSmash.classList.toggle('drive-mode', !isPlayerServe && mode === 'drive_chance');
    this.btnSmash.classList.toggle(
      'dimmed',
      !isPlayerServe && mode !== 'idle' && mode !== 'smash_chance' && mode !== 'drive_chance'
    );
    this.btnDrop.classList.toggle('net-opportunity', !isPlayerServe && mode === 'net_chance');
    this.btnClear.classList.toggle('recommended', !isPlayerServe && mode === 'defense');

    const deg = `${Math.round(Math.max(0, Math.min(1, charge01)) * 360)}deg`;
    const btnMap: [HTMLElement, ShotIntent][] = [
      [this.btnSmash, 'smash_drive'],
      [this.btnClear, 'clear_lift'],
      [this.btnDrop, 'drop_net'],
      [this.btnSmart, 'smart_hit'],
    ];
    for (const [el, id] of btnMap) {
      const isCharging = chargingIntent === id;
      el.classList.toggle('charging', isCharging);
      if (isCharging) {
        el.style.setProperty('--charge-deg', deg);
      }
    }
  }

  private setButtonLabel(btn: HTMLElement, main: string, sub: string): void {
    const mainEl = btn.querySelector('.touch-btn-main');
    const subEl = btn.querySelector('.touch-btn-sub');
    if (mainEl) mainEl.textContent = main;
    if (subEl) subEl.textContent = sub;
  }

  private syncVisibility(): void {
    const showControls = this.enabled && !this.suppressed;
    this.rootEl.classList.toggle('hidden', !showControls);
    this.syncRotateOverlay();
  }

  private syncRotateOverlay(): void {
    const welcomeOpen = !document.getElementById('mobile-welcome-overlay')?.classList.contains('hidden');
    const shouldShow =
      this.enabled &&
      !this.suppressed &&
      !welcomeOpen &&
      !this.portraitDismissed &&
      window.innerHeight > window.innerWidth;
    this.rotateOverlay.classList.toggle('hidden', !shouldShow);
  }

  public getStickTuning() {
    return TOUCH_STICK_TUNING;
  }

  private resetStick(): void {
    this.stickPointerId = null;
    this.stickBase.classList.remove('active', 'dir-up', 'dir-down', 'dir-left', 'dir-right');
    this.stickKnob.classList.remove('engaged');
    this.stickBase.style.left = '';
    this.stickBase.style.top = '';
    this.stickBase.style.bottom = '';
    this.stickKnob.style.transform = 'translate3d(0px, 0px, 0px)';
    this.callbacks.onStickMove(0, 0);
  }

  private bindStick(): void {
    const onDown = (e: PointerEvent) => {
      if (!this.enabled || this.suppressed || this.stickPointerId !== null) return;
      e.preventDefault();
      e.stopPropagation();

      this.stickPointerId = e.pointerId;
      try {
        this.stickZone.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events or unsupported environments may skip capture
      }

      const rect = this.stickZone.getBoundingClientRect();
      const rawX = e.clientX - rect.left;
      const rawY = e.clientY - rect.top;
      const baseW = this.stickBase.offsetWidth || 118;
      const halfBase = baseW * 0.5;
      this.stickMaxRadius = Math.max(38, Math.min(54, halfBase * 0.84));
      const padX = halfBase + 14;
      const padTop = halfBase + 10;
      const padBottom = halfBase + 22;
      const cx = Math.max(padX, Math.min(rect.width - padX, rawX));
      const cy = Math.max(padTop, Math.min(rect.height - padBottom, rawY));

      this.stickOriginX = rect.left + cx;
      this.stickOriginY = rect.top + cy;
      this.stickBase.style.left = `${cx - halfBase}px`;
      this.stickBase.style.top = `${cy - halfBase}px`;
      this.stickBase.style.bottom = 'auto';
      this.stickBase.classList.add('active');

      this.updateStickFromPoint(e.clientX, e.clientY);
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== this.stickPointerId) return;
      e.preventDefault();
      e.stopPropagation();
      this.updateStickFromPoint(e.clientX, e.clientY);
    };

    const onEnd = (e: PointerEvent) => {
      if (e.pointerId !== this.stickPointerId) return;
      e.preventDefault();
      e.stopPropagation();
      this.resetStick();
    };

    this.stickZone.addEventListener('pointerdown', onDown);
    this.stickZone.addEventListener('pointermove', onMove);
    this.stickZone.addEventListener('pointerup', onEnd);
    this.stickZone.addEventListener('pointercancel', onEnd);
    this.stickZone.addEventListener('lostpointercapture', onEnd);
  }

  private updateStickFromPoint(clientX: number, clientY: number): void {
    let dx = clientX - this.stickOriginX;
    let dy = clientY - this.stickOriginY;
    let dist = Math.hypot(dx, dy);
    const maxR = this.stickMaxRadius;

    // Gentle floating-stick follow past 1.32× max radius for snappy direction reversals
    const followLimit = maxR * 1.32;
    if (dist > followLimit) {
      const rect = this.stickZone.getBoundingClientRect();
      const baseW = this.stickBase.offsetWidth || 118;
      const halfBase = baseW * 0.5;
      const padX = halfBase + 14;
      const padTop = halfBase + 10;
      const padBottom = halfBase + 22;
      const shift = dist - followLimit;
      const nx = dx / dist;
      const ny = dy / dist;
      const nextCx = Math.max(
        padX,
        Math.min(rect.width - padX, this.stickOriginX - rect.left + nx * shift)
      );
      const nextCy = Math.max(
        padTop,
        Math.min(rect.height - padBottom, this.stickOriginY - rect.top + ny * shift)
      );
      this.stickOriginX = rect.left + nextCx;
      this.stickOriginY = rect.top + nextCy;
      this.stickBase.style.left = `${nextCx - halfBase}px`;
      this.stickBase.style.top = `${nextCy - halfBase}px`;
      dx = clientX - this.stickOriginX;
      dy = clientY - this.stickOriginY;
      dist = Math.hypot(dx, dy);
    }

    const scale = dist > maxR ? maxR / dist : 1;
    const clampedX = dx * scale;
    const clampedY = dy * scale;
    const normX = clampedX / maxR;
    const normY = clampedY / maxR;
    const engaged = Math.hypot(normX, normY) >= TOUCH_STICK_TUNING.deadzone;

    this.stickKnob.classList.toggle('engaged', engaged);
    this.stickBase.classList.toggle('dir-up', engaged && normY < -0.35);
    this.stickBase.classList.toggle('dir-down', engaged && normY > 0.35);
    this.stickBase.classList.toggle('dir-left', engaged && normX < -0.35);
    this.stickBase.classList.toggle('dir-right', engaged && normX > 0.35);

    this.stickKnob.style.transform = `translate3d(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px, 0px)`;
    this.callbacks.onStickMove(normX, normY);
  }

  private bindShotButton(btn: HTMLElement, intent: ShotIntent): void {
    let activeId: number | null = null;
    let startX = 0;
    let lastSwipeX = 0;

    btn.addEventListener('pointerdown', (e) => {
      if (!this.enabled || this.suppressed) return;
      e.preventDefault();
      e.stopPropagation();
      activeId = e.pointerId;
      startX = e.clientX;
      lastSwipeX = 0;
      btn.classList.add('pressed');
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failure on synthetic pointers
      }
      try {
        navigator.vibrate?.(10);
      } catch {
        // Ignore unsupported vibrate API
      }
      if (this.callbacks.onShotStart) {
        this.callbacks.onShotStart(intent);
      } else {
        this.callbacks.onShot(intent);
      }
    });

    btn.addEventListener('pointermove', (e) => {
      if (e.pointerId !== activeId) return;
      const swipeX = Math.max(-1, Math.min(1, (e.clientX - startX) / 48));
      lastSwipeX = swipeX;
      if (Math.abs(swipeX) > 0.25) {
        this.callbacks.onAimSwipe?.(swipeX);
      }
    });

    const release = (e: PointerEvent) => {
      if (e.pointerId !== activeId) return;
      activeId = null;
      btn.classList.remove('pressed', 'charging');
      this.callbacks.onShotRelease?.(intent, Math.abs(lastSwipeX) > 0.2 ? lastSwipeX : undefined);
    };
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('lostpointercapture', release);
  }

  private bindLungeButton(btn: HTMLElement): void {
    let activeId: number | null = null;

    btn.addEventListener('pointerdown', (e) => {
      if (!this.enabled || this.suppressed) return;
      e.preventDefault();
      e.stopPropagation();
      activeId = e.pointerId;
      btn.classList.add('pressed');
      try {
        navigator.vibrate?.(14);
      } catch {
        // Ignore unsupported vibrate API
      }
      this.callbacks.onLunge();
    });

    const release = (e: PointerEvent) => {
      if (e.pointerId !== activeId) return;
      activeId = null;
      btn.classList.remove('pressed');
    };
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('lostpointercapture', release);
  }

  private bindRotateOverlay(): void {
    this.btnRotateFullscreen.addEventListener('click', () => {
      const root = document.documentElement;
      const fsPromise = root.requestFullscreen?.();
      const tryLock = () => {
        const ori = screen.orientation as unknown as { lock?: (o: string) => Promise<void> } | undefined;
        void ori?.lock?.('landscape').catch(() => {});
      };
      if (fsPromise) {
        void fsPromise.then(tryLock, tryLock);
      } else {
        tryLock();
      }
    });

    this.btnRotateDismiss.addEventListener('click', () => {
      this.portraitDismissed = true;
      this.rotateOverlay.classList.add('hidden');
    });
  }
}
