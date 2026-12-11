import { clamp, damp } from './util';

interface Chord {
  notes: number[];
  bass: number;
}

const CHORDS: Chord[] = [
  { notes: [146.83, 174.61, 220.0], bass: 73.42 }, // Dm
  { notes: [116.54, 146.83, 174.61], bass: 58.27 }, // Bb
  { notes: [87.31, 110.0, 130.81], bass: 43.65 }, // F
  { notes: [130.81, 164.81, 196.0], bass: 65.41 }, // C
];

const STEPS_PER_BAR = 8;
const BPM = 84;
const MUTE_KEY = 'onlyraid.muted';

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private music: GainNode | null = null;
  private sfx: GainNode | null = null;
  private echo: DelayNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private started = false;
  private muted = false;
  private intensity = 0;
  private targetIntensity = 0.38;
  private nextStepTime = 0;
  private step = 0;
  private readonly beat = 60 / BPM;

  constructor() {
    try {
      this.muted = window.localStorage.getItem(MUTE_KEY) === '1';
    } catch {
      this.muted = false;
    }
  }

  get isMuted(): boolean {
    return this.muted;
  }

  get isStarted(): boolean {
    return this.started;
  }

  /** Must be called from a user gesture the first time. */
  start(): void {
    if (this.started) {
      void this.ctx?.resume();
      return;
    }
    try {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      const ctx = new Ctor();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.85;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.knee.value = 18;
      comp.ratio.value = 4;
      comp.attack.value = 0.006;
      comp.release.value = 0.2;
      master.connect(comp);
      comp.connect(ctx.destination);
      this.master = master;

      const music = ctx.createGain();
      music.gain.value = 0;
      music.connect(master);
      this.music = music;

      const echo = ctx.createDelay(0.8);
      echo.delayTime.value = 0.42;
      const feedback = ctx.createGain();
      feedback.gain.value = 0.28;
      const echoFilter = ctx.createBiquadFilter();
      echoFilter.type = 'lowpass';
      echoFilter.frequency.value = 2400;
      echo.connect(echoFilter);
      echoFilter.connect(feedback);
      feedback.connect(echo);
      echo.connect(music);
      this.echo = echo;

      const sfx = ctx.createGain();
      sfx.gain.value = 0.9;
      sfx.connect(master);
      this.sfx = sfx;

      this.noiseBuffer = this.makeNoise(ctx, 1.5);
      this.nextStepTime = ctx.currentTime + 0.12;
      this.step = 0;
      this.started = true;
      music.gain.setTargetAtTime(0.34, ctx.currentTime, 2.4);
      void ctx.resume();
    } catch {
      this.started = false;
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(muted ? 0 : 0.85, this.ctx.currentTime, 0.08);
    }
    try {
      window.localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
    } catch {
      // ignore
    }
  }

  toggleMuted(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  setIntensity(value: number): void {
    this.targetIntensity = clamp(value, 0, 1.6);
  }

  update(dt: number): void {
    if (!this.ctx || !this.started) return;
    this.intensity = damp(this.intensity, this.targetIntensity, 0.9, dt);

    const ctx = this.ctx;
    // If the tab was idle (editor scene view, throttled), skip ahead instead of dumping notes.
    if (this.nextStepTime < ctx.currentTime - 0.4) {
      this.nextStepTime = ctx.currentTime + 0.05;
    }
    const horizon = ctx.currentTime + 0.35;
    let guard = 0;
    while (this.nextStepTime < horizon && guard < 12) {
      this.scheduleStep(this.step, this.nextStepTime);
      this.nextStepTime += this.beat / 2;
      this.step = (this.step + 1) % (STEPS_PER_BAR * 4);
      guard++;
    }
  }

  private scheduleStep(step: number, time: number): void {
    const ctx = this.ctx;
    const music = this.music;
    if (!ctx || !music) return;
    const chord = CHORDS[Math.floor(step / STEPS_PER_BAR) % CHORDS.length];
    const inBar = step % STEPS_PER_BAR;
    const intensity = this.intensity;

    if (inBar === 0) {
      this.playPad(chord, time);
      this.playBass(chord.bass, time);
    }

    if (intensity > 0.62) {
      if (inBar === 0 || inBar === 4) this.playKick(time, inBar === 0 ? 0.22 : 0.13);
      if (intensity > 1.0 && (inBar === 2 || inBar === 6)) this.playKick(time, 0.07);
    }
    if (intensity > 1.02) {
      this.playHat(time, inBar % 2 === 0 ? 0.05 : 0.025);
      if (inBar === 2 || inBar === 6) this.playShimmer(chord, time);
    }
    if (intensity > 1.22 && inBar === 7) {
      this.playHat(time + this.beat * 0.25, 0.02);
    }
  }

  private playPad(chord: Chord, time: number): void {
    const ctx = this.ctx;
    const music = this.music;
    if (!ctx || !music) return;
    const dur = this.beat * STEPS_PER_BAR * 1.05;
    const gainLevel = 0.022 * clamp(this.intensity / 0.9, 0.25, 1.04);
    for (const freq of chord.notes) {
      for (const detune of [-5, 4]) {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = freq;
        osc.detune.value = detune;
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.Q.value = 0.8;
        filter.frequency.setValueAtTime(500, time);
        filter.frequency.linearRampToValueAtTime(1050 + this.intensity * 500, time + dur * 0.55);
        filter.frequency.linearRampToValueAtTime(620, time + dur);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, time);
        g.gain.linearRampToValueAtTime(gainLevel, time + 0.9);
        g.gain.setValueAtTime(gainLevel, time + dur * 0.72);
        g.gain.exponentialRampToValueAtTime(0.0001, time + dur);
        osc.connect(filter);
        filter.connect(g);
        g.connect(music);
        if (this.echo) g.connect(this.echo);
        osc.start(time);
        osc.stop(time + dur + 0.1);
      }
    }
  }

  private playBass(freq: number, time: number): void {
    const ctx = this.ctx;
    const music = this.music;
    if (!ctx || !music) return;
    const dur = this.beat * STEPS_PER_BAR;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(0.11, time + 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur * 0.95);
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const sub = ctx.createOscillator();
    sub.type = 'triangle';
    sub.frequency.value = freq * 2;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.16;
    osc.connect(g);
    sub.connect(subGain);
    subGain.connect(g);
    g.connect(music);
    osc.start(time);
    sub.start(time);
    osc.stop(time + dur);
    sub.stop(time + dur);
  }

  private playKick(time: number, gain: number): void {
    const ctx = this.ctx;
    const music = this.music;
    if (!ctx || !music) return;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(88, time);
    osc.frequency.exponentialRampToValueAtTime(38, time + 0.16);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, time);
    g.gain.exponentialRampToValueAtTime(0.0001, time + 0.3);
    osc.connect(g);
    g.connect(music);
    osc.start(time);
    osc.stop(time + 0.32);

    const noise = this.makeNoiseSource(ctx, time, 0.05);
    if (!noise) return;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 320;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(gain * 0.6, time);
    ng.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);
    noise.connect(filter);
    filter.connect(ng);
    ng.connect(music);
  }

  private playHat(time: number, gain: number): void {
    const ctx = this.ctx;
    const music = this.music;
    if (!ctx || !music) return;
    const noise = this.makeNoiseSource(ctx, time, 0.04);
    if (!noise) return;
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 7000;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, time);
    g.gain.exponentialRampToValueAtTime(0.0001, time + 0.045);
    noise.connect(filter);
    filter.connect(g);
    g.connect(music);
  }

  private playShimmer(chord: Chord, time: number): void {
    const ctx = this.ctx;
    const music = this.music;
    if (!ctx || !music) return;
    const freq = chord.notes[Math.floor(Math.random() * chord.notes.length)] * 4;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(0.028, time + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, time + 1.4);
    osc.connect(g);
    g.connect(music);
    if (this.echo) g.connect(this.echo);
    osc.start(time);
    osc.stop(time + 1.45);
  }

  // ---- SFX -------------------------------------------------------------

  playSfx(name: string): void {
    if (!this.ctx || !this.started || !this.sfx) return;
    const t = this.ctx.currentTime + 0.005;
    switch (name) {
      case 'slash':
        this.noiseBurst(t, 'bandpass', 1500, 0.9, 0.1, 0.09);
        this.tone(t, 'sine', 720, 420, 0.07, 0.03);
        break;
      case 'hit':
        this.tone(t, 'sine', 230, 70, 0.1, 0.16);
        this.noiseBurst(t, 'lowpass', 900, 0.7, 0.06, 0.1);
        break;
      case 'crit':
        this.tone(t, 'sine', 380, 90, 0.16, 0.2);
        this.noiseBurst(t, 'bandpass', 2600, 1.4, 0.12, 0.12);
        break;
      case 'hurt':
        this.tone(t, 'sawtooth', 130, 48, 0.32, 0.09);
        this.noiseBurst(t, 'lowpass', 700, 0.7, 0.2, 0.12);
        break;
      case 'dash':
        this.noiseSweep(t, 380, 2600, 0.22, 0.075);
        break;
      case 'pulse':
        this.tone(t, 'sine', 130, 36, 0.55, 0.15);
        this.noiseBurst(t, 'lowpass', 340, 0.8, 0.4, 0.12);
        break;
      case 'boom':
        this.tone(t, 'sine', 74, 30, 0.9, 0.24);
        this.noiseBurst(t, 'lowpass', 420, 0.7, 0.65, 0.2);
        break;
      case 'cast':
        this.tone(t, 'sine', 58, 48, 0.4, 0.05);
        break;
      case 'mark':
        this.tone(t, 'sine', 660, 660, 0.12, 0.05);
        this.tone(t + 0.12, 'sine', 880, 880, 0.14, 0.05);
        break;
      case 'potion':
        this.tone(t, 'sine', 520, 880, 0.28, 0.06);
        break;
      case 'select':
        this.tone(t, 'triangle', 880, 880, 0.08, 0.05);
        break;
      case 'clear':
        this.sting([293.66, 349.23, 440.0, 587.33], 1.8, 0.055);
        break;
      case 'fail':
        this.sting([220.0, 174.61, 146.83], 1.6, 0.045);
        break;
      default:
        break;
    }
  }

  private tone(
    time: number,
    type: OscillatorType,
    from: number,
    to: number,
    dur: number,
    gain: number,
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.sfx) return;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, time);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), time + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, time);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    osc.connect(g);
    g.connect(this.sfx);
    osc.start(time);
    osc.stop(time + dur + 0.02);
  }

  private noiseBurst(
    time: number,
    type: BiquadFilterType,
    freq: number,
    q: number,
    dur: number,
    gain: number,
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.sfx) return;
    const src = this.makeNoiseSource(ctx, time, dur);
    if (!src) return;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, time);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.sfx);
  }

  private noiseSweep(
    time: number,
    from: number,
    to: number,
    dur: number,
    gain: number,
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.sfx) return;
    const src = this.makeNoiseSource(ctx, time, dur);
    if (!src) return;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.5;
    filter.frequency.setValueAtTime(from, time);
    filter.frequency.exponentialRampToValueAtTime(to, time + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, time);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.sfx);
  }

  private sting(notes: number[], dur: number, gain: number): void {
    const ctx = this.ctx;
    const music = this.music;
    if (!ctx || !music) return;
    const t = ctx.currentTime + 0.02;
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const g = ctx.createGain();
      const start = t + i * 0.06;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(gain, start + 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      osc.connect(g);
      g.connect(music);
      if (this.echo) g.connect(this.echo);
      osc.start(start);
      osc.stop(start + dur + 0.05);
    });
  }

  private makeNoiseSource(ctx: AudioContext, time: number, dur: number): AudioBufferSourceNode | null {
    if (!this.noiseBuffer) return null;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const offset = Math.random() * Math.max(0, this.noiseBuffer.duration - dur - 0.05);
    src.start(time, offset, dur + 0.02);
    return src;
  }

  private makeNoise(ctx: AudioContext, duration: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * duration);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }
}
