// Web Audio: one AudioContext for the whole page. Sound effects are
// synthesised here (no files). Background music (src/music.ts) plays through
// `musicBus`, which ducks briefly under the important effects.
//
// Autoplay rules: the context is created or resumed only from a user gesture
// (unlock()). It is suspended while the tab is in the background and resumed
// when the player returns.

type Sfx = 'steal' | 'deposit' | 'tag' | 'pickup' | 'legendary' | 'beep' | 'go' | 'emote' | 'end' | 'lightsOut';

const MUTE_KEY = 'steal-squad:muted';
/** Music level under the effects, and how far it dips when one of them fires (-4 dB). */
const MUSIC_LEVEL = 0.55;
const DUCK_GAIN = Math.pow(10, -4 / 20);
const DUCK_MS = 200;
const DUCKING: ReadonlySet<Sfx> = new Set(['steal', 'tag', 'deposit']);

class Audio {
  private ctx: AudioContext | null = null;
  private duck: GainNode | null = null;
  /** Background music connects here. Null until the first gesture. */
  musicBus: GainNode | null = null;
  /** Once muted, stays muted on this device until the player unmutes. */
  muted = readMuted();
  private listeners: (() => void)[] = [];

  constructor() {
    document.addEventListener('visibilitychange', () => {
      const ctx = this.ctx;
      if (!ctx) return;
      // Phones background tabs constantly: stop the audio clock instead of draining the battery.
      if (document.hidden) void ctx.suspend().catch(() => {});
      else void ctx.resume().catch(() => {});
    });
  }

  get context(): AudioContext | null {
    return this.ctx;
  }

  /** Current duck gain (1 = no ducking). For automated checks. */
  get duckLevel(): number {
    return this.duck?.gain.value ?? 1;
  }

  get running(): boolean {
    return this.ctx?.state === 'running';
  }

  /** Called when audio becomes usable (first gesture) or the mute setting changes. */
  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  /** Browsers only allow audio after a user gesture; call from any tap/click/key handler. */
  unlock(): void {
    if (!this.ctx) {
      try {
        this.ctx = new AudioContext();
        this.duck = this.ctx.createGain();
        this.musicBus = this.ctx.createGain();
        this.musicBus.gain.value = MUSIC_LEVEL;
        this.musicBus.connect(this.duck).connect(this.ctx.destination);
        this.ctx.addEventListener('statechange', () => this.emit());
      } catch {
        this.ctx = null;
        return;
      }
    }
    if (this.ctx.state !== 'running' && !document.hidden) void this.ctx.resume().catch(() => {});
    this.emit();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    try {
      localStorage.setItem(MUTE_KEY, m ? '1' : '0');
    } catch {
      /* private mode */
    }
    this.emit();
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  /** Dip the music for a moment so an important effect cuts through. */
  private duckMusic(at: number): void {
    const g = this.duck?.gain;
    if (!g) return;
    g.cancelScheduledValues(at);
    g.setTargetAtTime(DUCK_GAIN, at, 0.015);
    g.setTargetAtTime(1, at + DUCK_MS / 1000, 0.05);
  }

  /** Play an effect, optionally `delay` seconds from now. */
  play(s: Sfx, volume = 1, delay = 0): void {
    const ctx = this.ctx;
    if (!ctx || this.muted || ctx.state !== 'running') return;
    const t = ctx.currentTime + delay;
    if (DUCKING.has(s)) this.duckMusic(t);
    const v = 0.25 * volume;
    switch (s) {
      case 'steal':
        this.tone('sawtooth', 700, 180, t, 0.28, v);
        this.tone('square', 350, 90, t + 0.05, 0.25, v * 0.5);
        break;
      case 'deposit':
        this.tone('sine', 880, 880, t, 0.1, v);
        this.tone('sine', 1320, 1320, t + 0.08, 0.18, v);
        break;
      case 'tag':
        this.tone('square', 220, 60, t, 0.22, v);
        this.noise(t, 0.12, v * 0.8);
        break;
      case 'pickup':
        this.tone('triangle', 520, 900, t, 0.08, v * 0.7);
        break;
      case 'legendary':
        [523, 659, 784, 1047].forEach((f, i) => this.tone('square', f, f, t + i * 0.09, 0.16, v * 0.6));
        break;
      case 'beep':
        this.tone('square', 440, 440, t, 0.12, v * 0.6);
        break;
      case 'go':
        this.tone('square', 880, 880, t, 0.25, v * 0.6);
        break;
      case 'emote':
        this.tone('sine', 660, 990, t, 0.07, v * 0.4);
        break;
      case 'end':
        [784, 659, 523, 784].forEach((f, i) => this.tone('triangle', f, f, t + i * 0.12, 0.2, v));
        break;
      case 'lightsOut':
        // Power-down: a big switch clunk, then everything winds down.
        this.noise(t, 0.08, v);
        this.tone('sawtooth', 320, 30, t + 0.05, 0.9, v * 0.7);
        this.tone('square', 160, 20, t + 0.05, 0.9, v * 0.4);
        break;
    }
  }

  private tone(type: OscillatorType, f0: number, f1: number, at: number, dur: number, vol: number): void {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, at);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), at + dur);
    g.gain.setValueAtTime(vol, at);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(g).connect(ctx.destination);
    o.start(at);
    o.stop(at + dur + 0.02);
  }

  private noise(at: number, dur: number, vol: number): void {
    const ctx = this.ctx!;
    const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    const src = ctx.createBufferSource();
    const g = ctx.createGain();
    g.gain.value = vol;
    src.buffer = buf;
    src.connect(g).connect(ctx.destination);
    src.start(at);
  }
}

function readMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

export const sfx = new Audio();
