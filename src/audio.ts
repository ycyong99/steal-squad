// Tiny synthesised sound effects (Web Audio). No audio files to load.

type Sfx = 'steal' | 'deposit' | 'tag' | 'pickup' | 'legendary' | 'beep' | 'go' | 'emote' | 'end' | 'lightsOut';

const MUTE_KEY = 'steal-squad:muted';

class Audio {
  private ctx: AudioContext | null = null;
  muted = localStorage.getItem(MUTE_KEY) === '1';

  /** Browsers only allow audio after a user gesture; call from any tap/click/key. */
  unlock(): void {
    if (!this.ctx) {
      try {
        this.ctx = new AudioContext();
      } catch {
        return;
      }
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    localStorage.setItem(MUTE_KEY, m ? '1' : '0');
  }

  play(s: Sfx, volume = 1): void {
    const ctx = this.ctx;
    if (!ctx || this.muted || ctx.state !== 'running') return;
    const t = ctx.currentTime;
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

export const sfx = new Audio();
