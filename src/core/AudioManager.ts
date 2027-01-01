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
  private crackBuffer: AudioBuffer | null = null;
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
        this.compressor.threshold.value = -9;
        this.compressor.knee.value = 12;
        this.compressor.ratio.value = 3.6;
        this.compressor.attack.value = 0.008;
        this.compressor.release.value = 0.095;
        this.masterGain.connect(this.compressor).connect(this.ctx.destination);
        this.createNoiseBuffer();
        this.createCrackBuffer();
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

  private createCrackBuffer(): void {
    if (!this.ctx) return;
    const sr = this.ctx.sampleRate;
    const len = Math.max(128, Math.floor(sr * 0.028));
    const buffer = this.ctx.createBuffer(1, len, sr);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const env = (i < 6 ? i / 6 : 1) * Math.exp(-t * 210);
      data[i] = (Math.random() * 2 - 1) * env;
    }
    this.crackBuffer = buffer;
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
      const dur = shotType === 'smash' || shotType === 'drive' ? 0.092 : shotType === 'drop' ? 0.075 : 0.108;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 1.85;
      bp.frequency.setValueAtTime(380, now);
      bp.frequency.exponentialRampToValueAtTime(1750, now + dur * 0.45);
      bp.frequency.exponentialRampToValueAtTime(560, now + dur);

      const g = ctx.createGain();
      const peak = shotType === 'smash' ? 0.23 : shotType === 'drive' ? 0.17 : 0.14;
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(peak, now + dur * 0.45);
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

      // 0. Dry instant carbon-rim impact click ("CLACK!")
      const rimCrack = ctx.createBufferSource();
      rimCrack.buffer = this.crackBuffer ?? this.noiseBuffer;
      const rimBP = ctx.createBiquadFilter();
      rimBP.type = 'bandpass';
      rimBP.frequency.setValueAtTime(1950 * jitter, now);
      rimBP.Q.value = 2.6;
      const rimGain = ctx.createGain();
      rimGain.gain.setValueAtTime(0.78, now);
      rimGain.gain.exponentialRampToValueAtTime(0.001, now + 0.022);
      rimCrack.connect(rimBP).connect(rimGain).connect(frameGain);
      rimCrack.start(now);
      rimCrack.stop(now + 0.028);

      // 1. Woody carbon frame body thud
      const bodyOsc = ctx.createOscillator();
      const bodyGain = ctx.createGain();
      bodyOsc.type = 'triangle';
      bodyOsc.frequency.setValueAtTime(465 * jitter, now);
      bodyOsc.frequency.exponentialRampToValueAtTime(270 * jitter, now + 0.072);
      bodyGain.gain.setValueAtTime(0.60, now);
      bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
      bodyOsc.connect(bodyGain).connect(frameGain);
      bodyOsc.start(now);
      bodyOsc.stop(now + 0.085);

      // 2. Hollow graphite shell overtone
      const shellOsc = ctx.createOscillator();
      const shellGain = ctx.createGain();
      shellOsc.type = 'sine';
      shellOsc.frequency.setValueAtTime(940 * jitter, now);
      shellOsc.frequency.exponentialRampToValueAtTime(610 * jitter, now + 0.055);
      shellGain.gain.setValueAtTime(0.32, now);
      shellGain.gain.exponentialRampToValueAtTime(0.001, now + 0.058);
      shellOsc.connect(shellGain).connect(frameGain);
      shellOsc.start(now);
      shellOsc.stop(now + 0.068);

      // 3. Dry tight rim impact noise body
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1150 * jitter, now);
      bp.Q.value = 2.4;
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.56, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.040);
      noise.connect(bp).connect(nGain).connect(frameGain);
      noise.start(now);
      noise.stop(now + 0.050);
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
        smash: 1.18,
        clear: 0.96,
        drive: 0.95,
        lift: 0.85,
        drop: 0.66,
        net: 0.54,
      };
      const qualityScale = quality === 'perfect' ? 1.0 : quality === 'early' ? 0.90 : 0.78;
      const masterLevel =
        powerMap[shotType] *
        qualityScale *
        distanceGain *
        (1 + speedFactor * 0.32) *
        (isSuperSmash ? 1.26 : 1.0);

      const hitGain = ctx.createGain();
      hitGain.gain.setValueAtTime(masterLevel, now);

      if (distanceGain < 0.8) {
        const distLP = ctx.createBiquadFilter();
        distLP.type = 'lowpass';
        distLP.frequency.value = 4800;
        hitGain.connect(distLP).connect(out);
      } else {
        hitGain.connect(out);
      }
      if (this.reverbNode) {
        hitGain.connect(this.reverbNode);
      }

      const pingSpecs: Record<ShotType, { f1: number; f2?: number; dur: number; gain: number; resGain: number }> = {
        smash: { f1: 1760, f2: 2780, dur: 0.118, gain: 0.44, resGain: 0.34 },
        clear: { f1: 1320, f2: 2085, dur: 0.112, gain: 0.36, resGain: 0.28 },
        drive: { f1: 1480, f2: 2340, dur: 0.082, gain: 0.38, resGain: 0.30 },
        lift: { f1: 1160, f2: 1835, dur: 0.095, gain: 0.32, resGain: 0.24 },
        drop: { f1: 880, dur: 0.068, gain: 0.26, resGain: 0.18 },
        net: { f1: 640, dur: 0.048, gain: 0.21, resGain: 0.14 },
      };
      const pSpec = isSuperSmash
        ? { f1: 2120, f2: 3350, dur: 0.148, gain: 0.52, resGain: 0.42 }
        : pingSpecs[shotType];
      const pitchMul =
        jitter * (isMishit ? 0.85 : isOffCenter ? 0.87 : 1.0) * (1 + speedFactor * 0.22);
      const ringDur = isMishit ? pSpec.dur * 0.72 : isOffCenter ? pSpec.dur * 0.72 : pSpec.dur;

      // Layer 1: Ultra-crisp < 3ms dry cork-string transient crack
      const crackScale = isOffCenter ? 0.62 : isMishit ? 0.78 : 1.0;
      const crackSrc = ctx.createBufferSource();
      crackSrc.buffer = this.crackBuffer ?? this.noiseBuffer;
      const crackFilter = ctx.createBiquadFilter();
      const crackGain = ctx.createGain();

      if (shotType === 'smash' || isSuperSmash) {
        crackFilter.type = 'bandpass';
        crackFilter.frequency.setValueAtTime((isSuperSmash ? 4500 : 3700) * jitter, now);
        crackFilter.Q.value = 1.05;
        const shaper = ctx.createWaveShaper();
        shaper.curve = this.softClipCurve;
        const crackDur = isSuperSmash ? 0.026 : 0.022;
        crackGain.gain.setValueAtTime((isSuperSmash ? 1.0 : 0.88) * crackScale, now);
        crackGain.gain.exponentialRampToValueAtTime(0.001, now + crackDur);
        crackSrc.connect(crackFilter).connect(shaper).connect(crackGain).connect(hitGain);
        crackSrc.start(now);
        crackSrc.stop(now + crackDur + 0.008);

        if (isSuperSmash) {
          const snap2 = ctx.createBufferSource();
          snap2.buffer = this.crackBuffer ?? this.noiseBuffer;
          const bp2 = ctx.createBiquadFilter();
          bp2.type = 'bandpass';
          bp2.frequency.setValueAtTime(3600 * jitter, now + 0.004);
          bp2.Q.value = 1.15;
          const g2 = ctx.createGain();
          g2.gain.setValueAtTime(0.42, now + 0.004);
          g2.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
          snap2.connect(bp2).connect(g2).connect(hitGain);
          snap2.start(now + 0.004);
          snap2.stop(now + 0.032);
        }
      } else if (shotType === 'drive') {
        crackFilter.type = 'bandpass';
        crackFilter.frequency.setValueAtTime(3300 * jitter, now);
        crackFilter.Q.value = 1.15;
        crackGain.gain.setValueAtTime(0.76 * crackScale, now);
        crackGain.gain.exponentialRampToValueAtTime(0.001, now + 0.019);
        crackSrc.connect(crackFilter).connect(crackGain).connect(hitGain);
        crackSrc.start(now);
        crackSrc.stop(now + 0.026);
      } else if (shotType === 'drop' || shotType === 'net') {
        crackFilter.type = 'highpass';
        crackFilter.frequency.setValueAtTime((shotType === 'net' ? 4400 : 3800) * jitter, now);
        const crackDur = shotType === 'net' ? 0.014 : 0.016;
        crackGain.gain.setValueAtTime((shotType === 'net' ? 0.34 : 0.42) * crackScale, now);
        crackGain.gain.exponentialRampToValueAtTime(0.001, now + crackDur);
        crackSrc.connect(crackFilter).connect(crackGain).connect(hitGain);
        crackSrc.start(now);
        crackSrc.stop(now + crackDur + 0.008);
      } else {
        crackFilter.type = 'bandpass';
        crackFilter.frequency.setValueAtTime((shotType === 'clear' ? 2800 : 2500) * jitter, now);
        crackFilter.Q.value = 1.2;
        crackGain.gain.setValueAtTime(0.66 * crackScale, now);
        crackGain.gain.exponentialRampToValueAtTime(0.001, now + 0.020);
        crackSrc.connect(crackFilter).connect(crackGain).connect(hitGain);
        crackSrc.start(now);
        crackSrc.stop(now + 0.028);
      }

      // Layer 2: Physical Stringbed Membrane Resonator (Fundamental + Overtone + High-Q Noise)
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
        g2.gain.setValueAtTime(pSpec.gain * (isSuperSmash ? 0.72 : 0.45), now);
        g2.gain.exponentialRampToValueAtTime(0.001, now + ringDur * 0.85);
        o2.connect(g2).connect(hitGain);
        o2.start(now);
        o2.stop(now + ringDur + 0.01);
      }

      const resSrc = ctx.createBufferSource();
      resSrc.buffer = this.noiseBuffer;
      const resBP = ctx.createBiquadFilter();
      resBP.type = 'bandpass';
      resBP.frequency.setValueAtTime(pSpec.f1 * pitchMul, now);
      resBP.Q.value = isOffCenter ? 4.2 : 7.5;
      const resGain = ctx.createGain();
      const resDur = ringDur * 0.72;
      resGain.gain.setValueAtTime(pSpec.resGain * (isOffCenter ? 0.65 : 1.0), now);
      resGain.gain.exponentialRampToValueAtTime(0.001, now + resDur);
      resSrc.connect(resBP).connect(resGain).connect(hitGain);
      resSrc.start(now);
      resSrc.stop(now + resDur + 0.01);

      // Super Smash extra crystalline stadium string shimmer
      if (isSuperSmash) {
        const o3 = ctx.createOscillator();
        const g3 = ctx.createGain();
        o3.type = 'sine';
        o3.frequency.setValueAtTime(4480 * jitter, now);
        o3.frequency.exponentialRampToValueAtTime(3600 * jitter, now + 0.145);
        g3.gain.setValueAtTime(0.34, now);
        g3.gain.exponentialRampToValueAtTime(0.001, now + 0.145);
        o3.connect(g3).connect(hitGain);
        o3.start(now);
        o3.stop(now + 0.16);
      }

      // Subtle low-gain dull graphite box thud for off-center stringbed strikes
      if (isOffCenter) {
        const dullOsc = ctx.createOscillator();
        const dullGain = ctx.createGain();
        dullOsc.type = 'triangle';
        dullOsc.frequency.setValueAtTime(510 * jitter, now);
        dullOsc.frequency.exponentialRampToValueAtTime(340 * jitter, now + 0.050);
        dullGain.gain.setValueAtTime(0.22, now);
        dullGain.gain.exponentialRampToValueAtTime(0.001, now + 0.054);
        dullOsc.connect(dullGain).connect(hitGain);
        dullOsc.start(now);
        dullOsc.stop(now + 0.06);
      }

      // Layer 3: Tight Cork Compression Thump
      const punchSpecs: Record<ShotType, { start: number; end: number; dur: number; gain: number }> = {
        smash: { start: 300, end: 80, dur: 0.044, gain: 0.72 },
        clear: { start: 225, end: 74, dur: 0.042, gain: 0.52 },
        drive: { start: 255, end: 88, dur: 0.032, gain: 0.56 },
        lift: { start: 195, end: 76, dur: 0.036, gain: 0.40 },
        drop: { start: 160, end: 78, dur: 0.026, gain: 0.22 },
        net: { start: 155, end: 85, dur: 0.020, gain: 0.14 },
      };
      const pu = isSuperSmash
        ? { start: 350, end: 72, dur: 0.052, gain: 0.84 }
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

  public playSideSwitchChime(isDecidingInterval = false): void {
    this.withRunningContext(isDecidingInterval ? 'sideSwitchDeciding' : 'sideSwitch', (ctx, out) => {
      const now = ctx.currentTime;
      const notes = isDecidingInterval
        ? [
            { f: 659.25, t: 0, dur: 0.24 },
            { f: 830.61, t: 0.11, dur: 0.26 },
            { f: 987.77, t: 0.22, dur: 0.36 },
          ]
        : [
            { f: 659.25, t: 0, dur: 0.26 },
            { f: 880.0, t: 0.14, dur: 0.36 },
          ];
      for (const n of notes) {
        const t0 = now + n.t;
        const osc = ctx.createOscillator();
        const over = ctx.createOscillator();
        const g = ctx.createGain();
        const gOver = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(n.f, t0);
        over.type = 'triangle';
        over.frequency.setValueAtTime(n.f * 2, t0);
        g.gain.setValueAtTime(0.001, t0);
        g.gain.linearRampToValueAtTime(0.15, t0 + 0.015);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + n.dur);
        gOver.gain.setValueAtTime(0.001, t0);
        gOver.gain.linearRampToValueAtTime(0.042, t0 + 0.012);
        gOver.gain.exponentialRampToValueAtTime(0.001, t0 + n.dur * 0.65);
        osc.connect(g).connect(out);
        over.connect(gOver).connect(out);
        if (this.reverbNode) {
          g.connect(this.reverbNode);
          gOver.connect(this.reverbNode);
        }
        osc.start(t0);
        over.start(t0);
        osc.stop(t0 + n.dur + 0.03);
        over.stop(t0 + n.dur + 0.03);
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
