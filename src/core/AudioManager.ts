import { type ShotType, type TimingQuality } from '../config/constants.ts';
import type { ContactZone } from '../physics/RacketContact.ts';

function makeSoftClipCurve(amount = 2.4): Float32Array<ArrayBuffer> {
  const n = 256;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = Math.tanh(x * amount) / Math.tanh(amount);
  }
  return curve;
}

export class AudioManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbGain: GainNode | null = null;
  private softClipCurve: Float32Array<ArrayBuffer> = makeSoftClipCurve(2.6);
  private muted = false;
  private volume = 0.85;
  private playedCount = 0;
  private lastEvent = 'none';
  private lastError: string | null = null;

  public unlock(): Promise<boolean> {
    try {
      if (!this.ctx) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) {
          this.lastError = 'AudioContext unsupported';
          return Promise.resolve(false);
        }
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0 : this.volume * 1.45;
        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.value = -12;
        this.compressor.knee.value = 14;
        this.compressor.ratio.value = 4;
        this.compressor.attack.value = 0.002;
        this.compressor.release.value = 0.12;
        this.masterGain.connect(this.compressor).connect(this.ctx.destination);
        this.createNoiseBuffer();
        this.createGymReverb();
      }
      if (this.ctx.state === 'suspended') {
        return this.ctx.resume().then(
          () => this.ctx?.state === 'running',
          (err) => {
            this.lastError = err instanceof Error ? err.message : String(err);
            return false;
          }
        );
      }
      return Promise.resolve(this.ctx.state === 'running');
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      return Promise.resolve(false);
    }
  }

  public isUnlocked(): boolean {
    return Boolean(this.ctx && this.ctx.state === 'running');
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public getVolume(): number {
    return this.volume;
  }

  public getDebugInfo() {
    return {
      unlocked: this.isUnlocked(),
      state: this.ctx?.state ?? 'uninitialized',
      muted: this.muted,
      volume: this.volume,
      playedCount: this.playedCount,
      lastEvent: this.lastEvent,
      lastError: this.lastError,
    };
  }

  public setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : this.volume * 1.45;
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : this.volume * 1.45;
    }
  }

  public toggleMute(): boolean {
    if (!this.isUnlocked() || this.muted) {
      this.muted = false;
      if (this.masterGain) this.masterGain.gain.value = this.volume * 1.45;
      void this.unlock().then((ok) => {
        if (ok) this.playConfirmPing();
      });
      return true;
    }
    this.muted = true;
    if (this.masterGain) this.masterGain.gain.value = 0;
    return false;
  }

  private getOutputNode(): AudioNode | null {
    return this.masterGain ?? this.ctx?.destination ?? null;
  }

  private withRunningContext(
    eventName: string,
    fn: (ctx: AudioContext, out: AudioNode) => void
  ): void {
    if (this.muted || this.volume <= 0.001 || !this.ctx) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().then(
        () => {
          if (this.ctx && this.ctx.state === 'running' && !this.muted) {
            const out = this.getOutputNode();
            if (out) {
              this.playedCount++;
              this.lastEvent = eventName;
              fn(this.ctx, out);
            }
          }
        },
        (err) => {
          this.lastError = err instanceof Error ? err.message : String(err);
        }
      );
      return;
    }
    if (this.ctx.state !== 'running') return;
    const out = this.getOutputNode();
    if (!out) return;
    this.playedCount++;
    this.lastEvent = eventName;
    fn(this.ctx, out);
  }

  public playConfirmPing(): void {
    this.withRunningContext('confirmPing', (ctx, out) => {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(1320, now + 0.09);
      g.gain.setValueAtTime(0.28, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.connect(g).connect(out);
      osc.start(now);
      osc.stop(now + 0.18);
    });
  }

  private createNoiseBuffer(): void {
    if (!this.ctx) return;
    const len = Math.floor(this.ctx.sampleRate * 0.35);
    const buffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buffer;
  }

  private createGymReverb(): void {
    if (!this.ctx) return;
    const sr = this.ctx.sampleRate;
    const dur = 0.55;
    const len = Math.floor(sr * dur);
    const ir = this.ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const env = Math.pow(1 - t, 3.2) * (i < sr * 0.008 ? i / (sr * 0.008) : 1);
        const white = Math.random() * 2 - 1;
        lp = lp * 0.62 + white * 0.38;
        data[i] = lp * env * 0.5;
      }
    }
    this.reverbNode = this.ctx.createConvolver();
    this.reverbNode.buffer = ir;
    this.reverbGain = this.ctx.createGain();
    this.reverbGain.gain.value = 0.24;
    const out = this.getOutputNode();
    if (out) {
      this.reverbNode.connect(this.reverbGain).connect(out);
    }
  }

  public playSwingWhoosh(shotType: ShotType): void {
    if (shotType === 'net') return;
    this.withRunningContext(`whoosh:${shotType}`, (ctx, out) => {
      if (!this.noiseBuffer) return;
      const now = ctx.currentTime;
      const dur = 0.125;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 1.9;
      bp.frequency.setValueAtTime(340, now);
      bp.frequency.exponentialRampToValueAtTime(1600, now + dur * 0.52);
      bp.frequency.exponentialRampToValueAtTime(520, now + dur);

      const g = ctx.createGain();
      const peak = shotType === 'smash' ? 0.24 : 0.15;
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(peak, now + dur * 0.48);
      g.gain.exponentialRampToValueAtTime(0.001, now + dur);

      src.connect(bp).connect(g).connect(out);
      src.start(now);
      src.stop(now + dur + 0.01);
    });
  }

  /** Hollow carbon-graphite frame mishit knock ("TOK / CLACK") with zero string ping */
  public playFrameMishit(distanceGain = 1.0, speedKmh?: number): void {
    this.withRunningContext('hit:frame', (ctx, out) => {
      if (!this.noiseBuffer) return;
      const now = ctx.currentTime;
      const jitter = 0.94 + Math.random() * 0.12;
      const speedFactor =
        speedKmh !== undefined ? Math.max(-0.12, Math.min(0.32, (speedKmh - 90) / 240)) : 0;
      const level = Math.max(0.25, distanceGain * (1 + speedFactor * 0.25));

      const frameGain = ctx.createGain();
      frameGain.gain.setValueAtTime(level, now);
      if (distanceGain < 0.8) {
        const distLP = ctx.createBiquadFilter();
        distLP.type = 'lowpass';
        distLP.frequency.value = 3400;
        frameGain.connect(distLP).connect(out);
      } else {
        frameGain.connect(out);
      }
      if (this.reverbNode) {
        frameGain.connect(this.reverbNode);
      }

      // 1. Woody carbon frame body thud
      const bodyOsc = ctx.createOscillator();
      const bodyGain = ctx.createGain();
      bodyOsc.type = 'triangle';
      bodyOsc.frequency.setValueAtTime(445 * jitter, now);
      bodyOsc.frequency.exponentialRampToValueAtTime(275 * jitter, now + 0.072);
      bodyGain.gain.setValueAtTime(0.58, now);
      bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
      bodyOsc.connect(bodyGain).connect(frameGain);
      bodyOsc.start(now);
      bodyOsc.stop(now + 0.085);

      // 2. Hollow graphite shell overtone
      const shellOsc = ctx.createOscillator();
      const shellGain = ctx.createGain();
      shellOsc.type = 'sine';
      shellOsc.frequency.setValueAtTime(920 * jitter, now);
      shellOsc.frequency.exponentialRampToValueAtTime(620 * jitter, now + 0.055);
      shellGain.gain.setValueAtTime(0.30, now);
      shellGain.gain.exponentialRampToValueAtTime(0.001, now + 0.058);
      shellOsc.connect(shellGain).connect(frameGain);
      shellOsc.start(now);
      shellOsc.stop(now + 0.068);

      // 3. Dry tight rim impact click
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1150 * jitter, now);
      bp.Q.value = 2.4;
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.62, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.042);
      noise.connect(bp).connect(nGain).connect(frameGain);
      noise.start(now);
      noise.stop(now + 0.052);
    });
  }

  public playHit(
    shotType: ShotType,
    quality: TimingQuality = 'perfect',
    distanceGain = 1.0,
    speedKmh?: number,
    isSuperSmash = false,
    contactZone: ContactZone = 'sweet'
  ): void {
    if (contactZone === 'frame' && !isSuperSmash) {
      this.playFrameMishit(distanceGain, speedKmh);
      return;
    }
    const isOffCenter = contactZone === 'off_center' && !isSuperSmash;
    this.withRunningContext(
      isSuperSmash ? 'hit:superSmash' : isOffCenter ? `hit:offCenter:${shotType}` : `hit:${shotType}`,
      (ctx, out) => {
      if (!this.noiseBuffer) return;
      const now = ctx.currentTime;
      const jitter = 0.96 + Math.random() * 0.08;
      const isMishit = quality === 'late' || quality === 'stretch';
      const speedFactor =
        speedKmh !== undefined ? Math.max(-0.15, Math.min(0.35, (speedKmh - 90) / 240)) : 0;

      const powerMap: Record<ShotType, number> = {
        smash: 1.15,
        clear: 0.95,
        drive: 0.92,
        lift: 0.85,
        drop: 0.68,
        net: 0.56,
      };
      const qualityScale = quality === 'perfect' ? 1.0 : quality === 'early' ? 0.90 : 0.78;
      const masterLevel =
        powerMap[shotType] *
        qualityScale *
        distanceGain *
        (1 + speedFactor * 0.32) *
        (isSuperSmash ? 1.24 : 1.0);

      const hitGain = ctx.createGain();
      hitGain.gain.setValueAtTime(masterLevel, now);

      if (distanceGain < 0.8) {
        const distLP = ctx.createBiquadFilter();
        distLP.type = 'lowpass';
        distLP.frequency.value = 4600;
        hitGain.connect(distLP).connect(out);
      } else {
        hitGain.connect(out);
      }
      if (this.reverbNode) {
        hitGain.connect(this.reverbNode);
      }

      // 1. High-Tension String-Bed Harmonic Ping ("PANG!")
      const pingSpecs: Record<ShotType, { f1: number; f2?: number; dur: number; gain: number }> = {
        smash: { f1: 1720, f2: 2860, dur: 0.13, gain: 0.48 },
        clear: { f1: 1340, f2: 2250, dur: 0.105, gain: 0.40 },
        drive: { f1: 1340, f2: 2250, dur: 0.105, gain: 0.40 },
        lift: { f1: 1180, f2: 1920, dur: 0.095, gain: 0.36 },
        drop: { f1: 860, dur: 0.075, gain: 0.30 },
        net: { f1: 580, dur: 0.06, gain: 0.26 },
      };
      const pSpec = isSuperSmash
        ? { f1: 2060, f2: 3540, dur: 0.165, gain: 0.56 }
        : pingSpecs[shotType];
      const pitchMul =
        jitter * (isMishit ? 0.84 : isOffCenter ? 0.89 : 1.0) * (1 + speedFactor * 0.22);
      const ringDur = isMishit ? pSpec.dur * 0.75 : isOffCenter ? pSpec.dur * 0.80 : pSpec.dur;

      const o1 = ctx.createOscillator();
      const g1 = ctx.createGain();
      o1.type = 'sine';
      o1.frequency.setValueAtTime(pSpec.f1 * pitchMul, now);
      o1.frequency.exponentialRampToValueAtTime(pSpec.f1 * pitchMul * 0.86, now + ringDur);
      g1.gain.setValueAtTime(pSpec.gain, now);
      g1.gain.exponentialRampToValueAtTime(0.001, now + ringDur);
      o1.connect(g1).connect(hitGain);
      o1.start(now);
      o1.stop(now + ringDur + 0.01);

      if (pSpec.f2) {
        const o2 = ctx.createOscillator();
        const g2 = ctx.createGain();
        o2.type = 'triangle';
        o2.frequency.setValueAtTime(pSpec.f2 * pitchMul, now);
        o2.frequency.exponentialRampToValueAtTime(pSpec.f2 * pitchMul * 0.88, now + ringDur * 0.85);
        g2.gain.setValueAtTime(pSpec.gain * (isSuperSmash ? 0.75 : 0.45), now);
        g2.gain.exponentialRampToValueAtTime(0.001, now + ringDur * 0.85);
        o2.connect(g2).connect(hitGain);
        o2.start(now);
        o2.stop(now + ringDur + 0.01);
      }

      // Super Smash extra crystalline stadium string overtone
      if (isSuperSmash) {
        const o3 = ctx.createOscillator();
        const g3 = ctx.createGain();
        o3.type = 'sine';
        o3.frequency.setValueAtTime(3540 * jitter, now);
        o3.frequency.exponentialRampToValueAtTime(2920 * jitter, now + 0.165);
        g3.gain.setValueAtTime(0.42, now);
        g3.gain.exponentialRampToValueAtTime(0.001, now + 0.165);
        o3.connect(g3).connect(hitGain);
        o3.start(now);
        o3.stop(now + 0.18);
      }

      // Subtle low-gain dull frame resonance for off-center stringbed strikes
      if (isOffCenter) {
        const dullOsc = ctx.createOscillator();
        const dullGain = ctx.createGain();
        dullOsc.type = 'triangle';
        dullOsc.frequency.setValueAtTime(540 * jitter, now);
        dullOsc.frequency.exponentialRampToValueAtTime(360 * jitter, now + 0.048);
        dullGain.gain.setValueAtTime(0.16, now);
        dullGain.gain.exponentialRampToValueAtTime(0.001, now + 0.052);
        dullOsc.connect(dullGain).connect(hitGain);
        dullOsc.start(now);
        dullOsc.stop(now + 0.06);
      }

      // 2. Cork Impact Punch (low-mid thump)
      const punchSpecs: Record<ShotType, { start: number; end: number; dur: number; gain: number }> = {
        smash: { start: 290, end: 82, dur: 0.05, gain: 0.65 },
        clear: { start: 220, end: 75, dur: 0.045, gain: 0.48 },
        drive: { start: 220, end: 75, dur: 0.045, gain: 0.48 },
        lift: { start: 190, end: 75, dur: 0.042, gain: 0.38 },
        drop: { start: 150, end: 70, dur: 0.036, gain: 0.26 },
        net: { start: 145, end: 70, dur: 0.032, gain: 0.24 },
      };
      const pu = isSuperSmash
        ? { start: 340, end: 70, dur: 0.062, gain: 0.78 }
        : punchSpecs[shotType];
      const po = ctx.createOscillator();
      const pg = ctx.createGain();
      po.type = 'sine';
      po.frequency.setValueAtTime(pu.start * jitter, now);
      po.frequency.exponentialRampToValueAtTime(pu.end, now + pu.dur);
      pg.gain.setValueAtTime(pu.gain, now);
      pg.gain.exponentialRampToValueAtTime(0.001, now + pu.dur + 0.01);
      po.connect(pg).connect(hitGain);
      po.start(now);
      po.stop(now + pu.dur + 0.02);

      // 3. Crisp Transient Crack / Feathery Brush
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      const nGain = ctx.createGain();

      if (shotType === 'smash') {
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime((isSuperSmash ? 4200 : 3400) * jitter, now);
        filter.Q.value = isSuperSmash ? 1.0 : 1.2;
        const shaper = ctx.createWaveShaper();
        shaper.curve = this.softClipCurve;
        const crackDur = isSuperSmash ? 0.11 : 0.085;
        nGain.gain.setValueAtTime(isSuperSmash ? 0.88 : 0.75, now);
        nGain.gain.exponentialRampToValueAtTime(0.001, now + crackDur);
        noise.connect(filter).connect(shaper).connect(nGain).connect(hitGain);
        noise.start(now);
        noise.stop(now + crackDur + 0.012);
      } else if (shotType === 'drop' || shotType === 'net') {
        filter.type = 'highpass';
        filter.frequency.setValueAtTime(3800 * jitter, now);
        nGain.gain.setValueAtTime(0.35, now);
        nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.048);
        noise.connect(filter).connect(nGain).connect(hitGain);
        noise.start(now);
        noise.stop(now + 0.058);
      } else {
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(2600 * jitter, now);
        filter.Q.value = 1.3;
        nGain.gain.setValueAtTime(0.55, now);
        nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
        noise.connect(filter).connect(nGain).connect(hitGain);
        noise.start(now);
        noise.stop(now + 0.065);
      }
    });
  }

  public playNetHit(): void {
    this.withRunningContext('netHit', (ctx, out) => {
      if (!this.noiseBuffer) return;
      const now = ctx.currentTime;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(175, now);
      osc.frequency.exponentialRampToValueAtTime(70, now + 0.12);
      gain.gain.setValueAtTime(0.38, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.connect(gain).connect(out);
      if (this.reverbNode) gain.connect(this.reverbNode);
      osc.start(now);
      osc.stop(now + 0.15);

      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1800, now);
      bp.Q.value = 1.8;
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.24, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
      noise.connect(bp).connect(nGain).connect(out);
      noise.start(now);
      noise.stop(now + 0.09);
    });
  }

  public playNetTape(): void {
    this.withRunningContext('netTape', (ctx, out) => {
      if (!this.noiseBuffer) return;
      const now = ctx.currentTime;

      // Subtle taut top-cord twang
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(260, now);
      osc.frequency.exponentialRampToValueAtTime(195, now + 0.09);
      gain.gain.setValueAtTime(0.22, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
      osc.connect(gain).connect(out);
      if (this.reverbNode) gain.connect(this.reverbNode);
      osc.start(now);
      osc.stop(now + 0.12);

      // Crisp high-frequency nylon tape skim
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(3200, now);
      bp.Q.value = 1.6;
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.30, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
      noise.connect(bp).connect(nGain).connect(out);
      noise.start(now);
      noise.stop(now + 0.065);
    });
  }

  public playShoeSqueak(): void {
    this.withRunningContext('squeak', (ctx, out) => {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      const startF = 2200 + Math.random() * 550;
      osc.frequency.setValueAtTime(startF, now);
      osc.frequency.exponentialRampToValueAtTime(startF * 0.62, now + 0.075);
      gain.gain.setValueAtTime(0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
      osc.connect(gain).connect(out);
      osc.start(now);
      osc.stop(now + 0.085);
    });
  }

  public playBounce(): void {
    this.withRunningContext('bounce', (ctx, out) => {
      const now = ctx.currentTime;
      const taps = [
        { delay: 0, fStart: 380, fEnd: 140, gain: 0.30, dur: 0.055 },
        { delay: 0.085, fStart: 310, fEnd: 120, gain: 0.16, dur: 0.048 },
      ];
      for (const tap of taps) {
        const t0 = now + tap.delay;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(tap.fStart, t0);
        osc.frequency.exponentialRampToValueAtTime(tap.fEnd, t0 + tap.dur);
        gain.gain.setValueAtTime(tap.gain, t0);
        gain.gain.exponentialRampToValueAtTime(0.001, t0 + tap.dur + 0.01);
        osc.connect(gain).connect(out);
        if (this.reverbNode) gain.connect(this.reverbNode);
        osc.start(t0);
        osc.stop(t0 + tap.dur + 0.02);
      }
    });
  }

  public playPointChime(playerScored: boolean): void {
    this.withRunningContext(playerScored ? 'pointWin' : 'pointLose', (ctx, out) => {
      const now = ctx.currentTime;
      const notes = playerScored
        ? [{ f: 659.25, t: 0, dur: 0.14 }, { f: 880, t: 0.09, dur: 0.22 }]
        : [{ f: 440, t: 0, dur: 0.14 }, { f: 349.23, t: 0.09, dur: 0.22 }];
      for (const n of notes) {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = playerScored ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(n.f, now + n.t);
        g.gain.setValueAtTime(playerScored ? 0.18 : 0.14, now + n.t);
        g.gain.exponentialRampToValueAtTime(0.001, now + n.t + n.dur);
        osc.connect(g).connect(out);
        if (this.reverbNode) g.connect(this.reverbNode);
        osc.start(now + n.t);
        osc.stop(now + n.t + n.dur + 0.02);
      }
    });
  }

  public playMatchFanfare(playerWon: boolean): void {
    this.withRunningContext(playerWon ? 'matchWin' : 'matchLose', (ctx, out) => {
      const now = ctx.currentTime;
      const notes = playerWon
        ? [523.25, 659.25, 783.99, 1046.5]
        : [440, 392, 329.63];
      notes.forEach((freq, i) => {
        const t0 = now + i * 0.11;
        const dur = i === notes.length - 1 ? 0.52 : 0.22;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t0);
        g.gain.setValueAtTime(playerWon ? 0.22 : 0.16, t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
        osc.connect(g).connect(out);
        if (this.reverbNode) g.connect(this.reverbNode);
        osc.start(t0);
        osc.stop(t0 + dur + 0.03);
      });
    });
  }
}
