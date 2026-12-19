// Client-side game state: snapshot buffer, interpolation of other players,
// and prediction + reconciliation of the local player's own movement.

import { PF, TICK_MS, type ClientMsg, type SnapPlayer, type Snapshot } from '../worker/protocol';
import { MAP, baseAt, step } from '../worker/sim';
import type { Input } from './input';

/** How far behind "now" remote entities are drawn, so there are two snapshots to blend. */
const INTERP_DELAY_MS = 110;

interface Timed {
  t: number; // estimated local time this snapshot represents
  s: Snapshot;
}

export interface ViewPlayer {
  id: number;
  x: number;
  y: number;
  flags: number;
  carry: number;
  steal: number;
}

export class ClientGame {
  private buf: Timed[] = [];
  private clockOffset: number | null = null;
  latest: Snapshot | null = null;

  // Local prediction.
  private seq = 0;
  private pending: { seq: number; dx: number; dy: number }[] = [];
  private pred = { x: 0, y: 0 };
  private prevPred = { x: 0, y: 0 };
  private predAt = 0;
  private corr = { x: 0, y: 0 }; // visual error offset that decays after a correction
  private hasPred = false;
  private timer = 0;

  constructor(
    readonly myId: number,
    private readonly input: Input,
    private readonly send: (m: ClientMsg) => void,
  ) {}

  start(): void {
    this.timer = window.setInterval(() => this.inputTick(), TICK_MS);
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** New connection to the same room: the server restarted our input numbering. */
  resetPrediction(): void {
    this.seq = 0;
    this.pending = [];
    this.hasPred = false;
    this.corr = { x: 0, y: 0 };
  }

  me(): SnapPlayer | undefined {
    return this.latest?.players.find((p) => p.i === this.myId);
  }

  /** Called for every server snapshot. */
  onSnapshot(s: Snapshot): void {
    if (this.latest && s.tick < this.latest.tick) {
      // A new round restarted the server's tick counter: start the clock and prediction over.
      this.buf = [];
      this.clockOffset = null;
      this.resetPrediction();
    }
    const now = performance.now();
    const serverTime = s.tick * TICK_MS;
    const off = now - serverTime;
    // Smoothed estimate of (local clock - server clock), biased toward the fastest arrivals.
    if (this.clockOffset === null || off < this.clockOffset) this.clockOffset = off;
    else this.clockOffset += (off - this.clockOffset) * 0.02;
    this.buf.push({ t: serverTime + this.clockOffset, s });
    while (this.buf.length > 30) this.buf.shift();
    this.latest = s;
    this.reconcile(s);
  }

  private reconcile(s: Snapshot): void {
    const me = s.players.find((p) => p.i === this.myId);
    if (!me) return;
    this.pending = this.pending.filter((p) => p.seq > me.a);
    let x = me.x;
    let y = me.y;
    if (!(me.f & PF.Frozen)) for (const p of this.pending) [x, y] = step(MAP, x, y, p.dx, p.dy);
    if (!this.hasPred) {
      this.pred = { x, y };
      this.prevPred = { x, y };
      this.hasPred = true;
      return;
    }
    const dx = this.pred.x - x;
    const dy = this.pred.y - y;
    if (dx !== 0 || dy !== 0) {
      if (Math.hypot(dx, dy) > 96) {
        // Big jump (e.g. respawn): snap without smoothing.
        this.corr = { x: 0, y: 0 };
        this.prevPred = { x, y };
      } else {
        this.corr.x += dx;
        this.corr.y += dy;
        this.prevPred.x -= dx;
        this.prevPred.y -= dy;
      }
      this.pred = { x, y };
    }
  }

  private inputTick(): void {
    const s = this.latest;
    this.prevPred = { ...this.pred };
    this.predAt = performance.now();
    if (!s || s.phase !== 'playing') return;
    if (this.input.takeInteract()) this.send({ t: 'interact' });
    const [dx, dy] = this.input.vector();
    if (dx === 0 && dy === 0) return;
    const seq = ++this.seq;
    this.pending.push({ seq, dx, dy });
    const me = this.me();
    if (this.hasPred && !(me && me.f & PF.Frozen)) {
      [this.pred.x, this.pred.y] = step(MAP, this.pred.x, this.pred.y, dx, dy);
    }
    this.send({ t: 'input', seq, dx, dy });
  }

  /** What the interact button would do right now (for the button label), or null. */
  action(myBase: number): 'steal' | 'stealing' | 'frozen' | null {
    const s = this.latest;
    const me = this.me();
    if (!s || !me || s.phase !== 'playing') return null;
    if (me.f & PF.Frozen) return 'frozen';
    if (me.f & PF.Stealing) return 'stealing';
    if (me.c !== -1) return null;
    const b = baseAt(MAP, me.x, me.y);
    if (b < 0 || b === myBase) return null;
    const st = s.stashes.find((q) => q.b === b);
    return st && st.t.length > 0 ? 'steal' : null;
  }

  /** Local player's position for drawing (smooth between 15 Hz prediction steps). */
  myRenderPos(now: number, dtMs: number): { x: number; y: number } | null {
    if (!this.hasPred) return null;
    const a = Math.min(1, Math.max(0, (now - this.predAt) / TICK_MS));
    const decay = Math.pow(0.0001, dtMs / 1000); // ~ -92% per 0.25s
    this.corr.x *= decay;
    this.corr.y *= decay;
    return {
      x: this.prevPred.x + (this.pred.x - this.prevPred.x) * a + this.corr.x,
      y: this.prevPred.y + (this.pred.y - this.prevPred.y) * a + this.corr.y,
    };
  }

  /** Other players, interpolated between the two snapshots around render time. */
  interpolated(now: number): ViewPlayer[] {
    const rt = now - INTERP_DELAY_MS;
    const b = this.buf;
    if (b.length === 0) return [];
    let i = b.length - 1;
    while (i > 0 && b[i - 1].t > rt) i--;
    const s1 = b[i];
    const s0 = i > 0 ? b[i - 1] : s1;
    const span = s1.t - s0.t;
    const a = span > 0 ? Math.min(1, Math.max(0, (rt - s0.t) / span)) : 1;
    const out: ViewPlayer[] = [];
    for (const p1 of s1.s.players) {
      const p0 = s0.s.players.find((q) => q.i === p1.i) ?? p1;
      // Use the newest flags so freezes and pickups show without delay.
      const pl = this.latest?.players.find((q) => q.i === p1.i) ?? p1;
      out.push({
        id: p1.i,
        x: p0.x + (p1.x - p0.x) * a,
        y: p0.y + (p1.y - p0.y) * a,
        flags: pl.f,
        carry: pl.c,
        steal: pl.s,
      });
    }
    return out;
  }
}
