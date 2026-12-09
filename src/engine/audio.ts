/**
 * Procedural Web Audio synthesizer for POUR OFF.
 * Zero external audio assets needed; unlocks cleanly on first user gesture.
 */

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private muted = false;

  // Continuous pour synth nodes
  private pourActive = false;
  private pourGain: GainNode | null = null;
  private pourFilter: BiquadFilterNode | null = null;
  private pourGlugLfo: OscillatorNode | null = null;
  private pourSource: AudioBufferSourceNode | null = null;

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    if (muted) {
      this.stopPour();
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.muted || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /** Start or update continuous pouring sound whose resonant pitch rises as the glass fills */
  updatePour(active: boolean, fillRatio: number, flowIntensity: number) {
    if (this.muted || !active || flowIntensity <= 0.02) {
      if (this.pourActive) this.stopPour();
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx) return;

    if (!this.pourActive) {
      // Create looped pink-ish noise buffer
      const bufferSize = ctx.sampleRate * 2;
      const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.95 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2 + white * 0.18) * 0.7;
      }

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = 5.5;
      filter.frequency.value = 340 + fillRatio * 960;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, ctx.currentTime);
      gain.gain.linearRampToValueAtTime(
        0.18 * flowIntensity,
        ctx.currentTime + 0.08,
      );

      // Glug-glug LFO modulating gain subtly
      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 6.5;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 0.045;
      lfo.connect(lfoGain);
      lfoGain.connect(gain.gain);

      source.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);

      source.start();
      lfo.start();

      this.pourSource = source;
      this.pourFilter = filter;
      this.pourGain = gain;
      this.pourGlugLfo = lfo;
      this.pourActive = true;
    } else if (this.pourFilter && this.pourGain && this.pourGlugLfo) {
      const now = ctx.currentTime;
      const targetFreq = 320 + Math.pow(fillRatio, 1.15) * 1120;
      this.pourFilter.frequency.setTargetAtTime(targetFreq, now, 0.05);
      this.pourGain.gain.setTargetAtTime(
        0.04 + 0.16 * Math.min(1, flowIntensity),
        now,
        0.04,
      );
      this.pourGlugLfo.frequency.setTargetAtTime(
        5 + flowIntensity * 4.5,
        now,
        0.08,
      );
    }
  }

  stopPour() {
    if (!this.pourActive) return;
    const ctx = this.ctx;
    if (ctx && this.pourGain) {
      const now = ctx.currentTime;
      this.pourGain.gain.cancelScheduledValues(now);
      this.pourGain.gain.setTargetAtTime(0.0001, now, 0.03);
    }
    const src = this.pourSource;
    const lfo = this.pourGlugLfo;
    setTimeout(() => {
      try {
        src?.stop();
        src?.disconnect();
        lfo?.stop();
        lfo?.disconnect();
      } catch {
        // ignore
      }
    }, 120);
    this.pourSource = null;
    this.pourFilter = null;
    this.pourGain = null;
    this.pourGlugLfo = null;
    this.pourActive = false;
  }

  /** Crisp micro-drip plink */
  playDrip(fillRatio = 0.2) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const base = 480 + fillRatio * 520;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 1.65, now + 0.075);
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  /** Muffled headphone lock-in thud */
  playLockIn() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(170, now);
    osc.frequency.exponentialRampToValueAtTime(62, now + 0.14);
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  /** Dramatic divider lift bass riser + air whoosh */
  playDividerLift() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(75, now);
    osc.frequency.exponentialRampToValueAtTime(210, now + 0.55);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(220, now);
    filter.frequency.exponentialRampToValueAtTime(1100, now + 0.55);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.25);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.62);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.65);
  }

  /** Close-call glass clink + tense heartbeat */
  playCloseCallSlide() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    // Glass clink
    const clink = ctx.createOscillator();
    const clinkGain = ctx.createGain();
    clink.type = 'sine';
    clink.frequency.setValueAtTime(2180, now + 0.35);
    clinkGain.gain.setValueAtTime(0.0001, now);
    clinkGain.gain.setValueAtTime(0.12, now + 0.35);
    clinkGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.65);
    clink.connect(clinkGain);
    clinkGain.connect(ctx.destination);
    clink.start(now + 0.34);
    clink.stop(now + 0.66);

    // Double heartbeat thump
    [0.05, 0.26].forEach((offset, idx) => {
      const beat = ctx.createOscillator();
      const beatGain = ctx.createGain();
      beat.type = 'sine';
      beat.frequency.setValueAtTime(idx === 0 ? 74 : 62, now + offset);
      beat.frequency.exponentialRampToValueAtTime(36, now + offset + 0.14);
      beatGain.gain.setValueAtTime(0.24, now + offset);
      beatGain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.16);
      beat.connect(beatGain);
      beatGain.connect(ctx.destination);
      beat.start(now + offset);
      beat.stop(now + offset + 0.18);
    });
  }

  playRoundResult(kind: 'win' | 'loss' | 'tie' | 'match_win' | 'sudden_death') {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const notes: Record<typeof kind, number[]> = {
      win: [523.25, 659.25, 783.99],
      loss: [311.13, 261.63],
      tie: [440, 440],
      match_win: [523.25, 659.25, 783.99, 1046.5],
      sudden_death: [146.83, 220, 293.66],
    };

    notes[kind].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = kind === 'loss' ? 'triangle' : 'sine';
      const start = now + i * 0.085;
      const dur = kind === 'match_win' ? 0.36 : 0.22;
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.14, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    });
  }
}

export const soundEngine = new SoundEngine();
