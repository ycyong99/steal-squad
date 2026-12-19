// Adaptive background music: three pre-rendered loops (calm / tense / frantic)
// that all play at once from round start, phase-locked, with only one audible.
// Moving up a level is an equal-power gain crossfade (no playbackRate, so no
// pitch change), scheduled ahead of time on a bar line shared by all three
// loops. Everything is optional: missing files, blocked audio or a muted
// player simply mean no music, and the game is unaffected.
//
// Asset spec: assets/audio/README.md. Loop timing below must match the files.

import { BLACKOUT_SECONDS } from '../worker/protocol';
import { sfx } from './audio';

/** Every loop is exactly this long. 96 BPM x 4 bars = 120 BPM x 5 bars = 144 BPM x 6 bars = 10 s. */
export const LOOP_SECONDS = 10;
/** Wrapped audio before and after the loop in each file; playback loops between PAD and PAD + LOOP. */
const PAD_SECONDS = 0.5;
export const LOOPS = [
  { name: 'calm', bpm: 96, bars: 4 },
  { name: 'tense', bpm: 120, bars: 5 },
  { name: 'frantic', bpm: 144, bars: 6 },
] as const;

/** Seconds of round time left when each level starts. Frantic lines up with lights out. */
const TENSE_AT = 60;
const FRANTIC_AT = BLACKOUT_SECONDS;
const HEARTBEAT_AT = 10;
const CROSSFADE_SECONDS = 1.5;
const END_FADE_SECONDS = 0.8;
/** If our idea of when the round ends moves by more than this (tab was in the background), restart in phase. */
const RESYNC_SECONDS = 0.35;

interface Playing {
  sources: AudioBufferSourceNode[];
  gains: GainNode[];
  ticks: OscillatorNode[];
  roundEnd: number; // AudioContext time of the buzzer
}

class Music {
  private files: Promise<ArrayBuffer[] | null> | null = null;
  private buffers: AudioBuffer[] | null = null;
  private decoding = false;
  private playing: Playing | null = null;
  private lastTimeLeft = -1;

  constructor() {
    // Mute pressed (or audio became available): stop now; sync() restarts in phase on the next snapshot.
    sfx.onChange(() => {
      if (sfx.muted || !sfx.running) this.stop(0.1);
      else if (this.lastTimeLeft > 0) this.sync(this.lastTimeLeft);
    });
  }

  /** Start downloading the loops. Safe before any gesture (no AudioContext needed). */
  preload(): void {
    if (this.files) return;
    const probe = document.createElement('audio');
    // Ogg Vorbis where supported (Chrome, Firefox, Android); AAC in .m4a for Safari.
    const ext = probe.canPlayType('audio/ogg; codecs="vorbis"') ? 'ogg' : 'm4a';
    this.files = Promise.all(
      LOOPS.map(async (l) => {
        const r = await fetch(`/audio/${l.name}.${ext}`);
        if (!r.ok) throw new Error(`${l.name}: ${r.status}`);
        return r.arrayBuffer();
      }),
    ).catch(() => null);
  }

  private async decode(ctx: AudioContext): Promise<void> {
    if (this.buffers || this.decoding) return;
    this.decoding = true;
    try {
      this.preload();
      const files = await this.files;
      if (files) this.buffers = await Promise.all(files.map((f) => ctx.decodeAudioData(f.slice(0))));
    } catch {
      this.buffers = null; // music is optional
    } finally {
      this.decoding = false;
    }
    if (this.buffers && this.lastTimeLeft > 0) this.sync(this.lastTimeLeft);
  }

  /** Call on every snapshot while a round is being played: seconds left on the round clock. */
  sync(timeLeft: number): void {
    this.lastTimeLeft = timeLeft;
    const ctx = sfx.context;
    if (!ctx || !sfx.running || sfx.muted || !sfx.musicBus) return;
    if (!this.buffers) {
      void this.decode(ctx);
      return;
    }
    const roundEnd = ctx.currentTime + timeLeft;
    if (this.playing && Math.abs(this.playing.roundEnd - roundEnd) < RESYNC_SECONDS) return;
    this.stop(0.05);
    this.start(ctx, roundEnd);
  }

  /**
   * Start all three loops together. The loop grid is anchored to the buzzer:
   * a loop boundary falls on (roundEnd - k * LOOP_SECONDS). The 60 s and 30 s
   * marks are multiples of 10 s, so every level change lands on a bar line of
   * all three loops, whenever the player joined.
   */
  private start(ctx: AudioContext, roundEnd: number): void {
    const buffers = this.buffers!;
    const when = ctx.currentTime + 0.05;
    const left = roundEnd - when;
    const phase = mod(LOOP_SECONDS - mod(left, LOOP_SECONDS), LOOP_SECONDS);
    const level = left > TENSE_AT ? 0 : left > FRANTIC_AT ? 1 : 2;
    const p: Playing = { sources: [], gains: [], ticks: [], roundEnd };
    buffers.forEach((buf, i) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.loopStart = PAD_SECONDS;
      src.loopEnd = PAD_SECONDS + LOOP_SECONDS;
      const g = ctx.createGain();
      g.gain.setValueAtTime(i === level ? 1 : 0, ctx.currentTime);
      src.connect(g).connect(sfx.musicBus!);
      src.start(when, PAD_SECONDS + phase);
      p.sources.push(src);
      p.gains.push(g);
    });
    // Level changes, scheduled now on the audio clock (sample-accurate, independent of frame rate).
    for (const [to, at] of [
      [1, TENSE_AT],
      [2, FRANTIC_AT],
    ] as const) {
      const t = roundEnd - levelChangeAt(at);
      if (t > when && to > level) crossfade(p.gains[to - 1], p.gains[to], t);
    }
    // Final 10 s: a heartbeat on every beat of the frantic loop (beats are anchored to the buzzer too).
    const beat = 60 / LOOPS[2].bpm;
    for (let k = Math.round(HEARTBEAT_AT / beat); k >= 1; k--) {
      const t = roundEnd - k * beat;
      if (t > when) p.ticks.push(...heartbeat(ctx, t, k % 4 === 0));
    }
    this.playing = p;
  }

  /** Buzzer: fade the music out, then a short sting. */
  roundEnd(): void {
    this.lastTimeLeft = -1;
    const had = this.playing !== null;
    this.stop(END_FADE_SECONDS);
    sfx.play('end', 1, had ? END_FADE_SECONDS : 0);
  }

  /** Fade out and release everything (leaving the round, muting, resync). */
  stop(fade = 0.1): void {
    const p = this.playing;
    const ctx = sfx.context;
    this.playing = null;
    if (!p || !ctx) return;
    const now = ctx.currentTime;
    for (const g of p.gains) {
      holdAt(g.gain, now);
      g.gain.linearRampToValueAtTime(0, now + fade);
    }
    for (const s of p.sources) s.stop(now + fade + 0.02);
    for (const o of p.ticks) {
      try {
        o.stop(now);
      } catch {
        /* already stopped */
      }
    }
  }

  /** Leaving the play screen. */
  reset(): void {
    this.lastTimeLeft = -1;
    this.stop(0.1);
  }

  private analyser: AnalyserNode | null = null;

  /** State for automated checks (dev builds expose it as __dbg(-1)). */
  debug(): Record<string, unknown> {
    const ctx = sfx.context;
    const p = this.playing;
    if (ctx && sfx.musicBus && !this.analyser) {
      this.analyser = ctx.createAnalyser();
      sfx.musicBus.connect(this.analyser);
    }
    const buf = new Float32Array(2048);
    this.analyser?.getFloatTimeDomainData(buf);
    const rms = Math.sqrt(buf.reduce((a, v) => a + v * v, 0) / buf.length);
    return {
      rms: Math.round(rms * 1000) / 1000,
      duck: Math.round(sfx.duckLevel * 100) / 100,
      ctx: ctx?.state ?? 'none',
      loaded: this.buffers !== null,
      playing: p !== null,
      gains: p?.gains.map((g) => Math.round(g.gain.value * 100) / 100) ?? [],
      rates: p?.sources.map((s) => s.playbackRate.value) ?? [],
      secondsToEnd: p && ctx ? Math.round((p.roundEnd - ctx.currentTime) * 100) / 100 : null,
    };
  }
}

/**
 * Seconds-left value at which a level change happens: the first shared bar line
 * (10 s grid counted back from the buzzer) at or after the threshold. For the
 * standard thresholds (60 s, 30 s) that is the threshold itself.
 */
function levelChangeAt(secondsLeft: number): number {
  return Math.floor(secondsLeft / LOOP_SECONDS) * LOOP_SECONDS || secondsLeft;
}

function mod(a: number, n: number): number {
  return ((a % n) + n) % n;
}

/** Freeze a param at its current value so new ramps start from there. */
function holdAt(param: AudioParam, t: number): void {
  if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(t);
  else {
    const v = param.value;
    param.cancelScheduledValues(t);
    param.setValueAtTime(v, t);
  }
}

const FADE_OUT = new Float32Array(32).map((_, i) => Math.cos((i / 31) * (Math.PI / 2)));
const FADE_IN = new Float32Array(32).map((_, i) => Math.sin((i / 31) * (Math.PI / 2)));

/** Equal-power crossfade starting at t (constant loudness through the change). */
function crossfade(from: GainNode, to: GainNode, t: number): void {
  from.gain.setValueCurveAtTime(FADE_OUT, t, CROSSFADE_SECONDS);
  to.gain.setValueCurveAtTime(FADE_IN, t, CROSSFADE_SECONDS);
}

/** One heartbeat thump at time t (a low sine with a fast pitch drop), louder on the bar's downbeat. */
function heartbeat(ctx: AudioContext, t: number, strong: boolean): OscillatorNode[] {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(110, t);
  o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(strong ? 0.9 : 0.55, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
  o.connect(g).connect(sfx.musicBus!);
  o.start(t);
  o.stop(t + 0.18);
  return [o];
}

export const music = new Music();
