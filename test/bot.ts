// Headless bot client used for end-to-end checks against `wrangler dev`.
// It plays by the same protocol as the browser client: sends only intents.
/** Set SECURE=1 to test a deployed site over https/wss. */
const SECURE = process.env.SECURE === '1';

import type { ClientMsg, GameEvent, RosterEntry, ServerMsg, Snapshot } from '../worker/protocol';
import { TICK_MS } from '../worker/protocol';
import { MAP, step } from '../worker/sim';

export class Bot {
  ws!: WebSocket;
  id = -1;
  roster: RosterEntry[] = [];
  snap: Snapshot | null = null;
  events: GameEvent[] = [];
  errors: string[] = [];
  maxSnapshotBytes = 0;
  private seq = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  target: { x: number; y: number } | null = null;
  wantInteract = false;
  private path: { x: number; y: number }[] = [];
  private pending: { seq: number; dx: number; dy: number }[] = [];
  /** Predicted own position (server position + unacknowledged inputs), like the browser client. */
  pos() {
    const me = this.me();
    if (!me) return null;
    let x = me.x;
    let y = me.y;
    this.pending = this.pending.filter((p) => p.seq > me.a);
    for (const p of this.pending) [x, y] = step(MAP, x, y, p.dx, p.dy);
    return { x, y };
  }

  constructor(readonly host: string, readonly code: string, readonly name: string) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`${SECURE ? 'wss' : 'ws'}://${this.host}/room/${this.code}`);
      this.ws.onopen = () => this.send({ t: 'join', roomCode: this.code, displayName: this.name });
      this.ws.onerror = (e) => reject(e);
      this.ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data)) as ServerMsg;
        if (m.t === 'joined') {
          this.id = m.playerId;
          this.roster = m.roster;
          this.snap = m.snapshot;
          resolve();
        } else if (m.t === 'roster') this.roster = m.roster;
        else if (m.t === 'snapshot') {
          this.snap = m;
          this.maxSnapshotBytes = Math.max(this.maxSnapshotBytes, String(e.data).length);
        }
        else if (m.t === 'event') this.events.push(m.ev);
        else if (m.t === 'error') {
          this.errors.push(m.code);
          reject(new Error(m.code));
        }
      };
      this.timer = setInterval(() => this.tick(), TICK_MS);
    });
  }

  send(m: ClientMsg): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  me() {
    return this.snap?.players.find((p) => p.i === this.id);
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.ws.close();
  }

  goTo(x: number, y: number): void {
    const me = this.pos();
    this.target = { x, y };
    this.path = me ? findPath(me.x, me.y, x, y) : [];
  }

  private tick(): void {
    const me = this.pos();
    if (!me || this.snap?.phase !== 'playing') return;
    if (this.wantInteract) {
      this.send({ t: 'interact' });
      this.wantInteract = false;
    }
    while (this.path.length && Math.hypot(this.path[0].x - me.x, this.path[0].y - me.y) < 8) this.path.shift();
    const wp = this.path[0];
    if (!wp) return;
    const dx = wp.x - me.x;
    const dy = wp.y - me.y;
    const len = Math.hypot(dx, dy) || 1;
    const k = len < 10 ? len * 10 : 100;
    const inp = { seq: ++this.seq, dx: Math.round((dx / len) * k), dy: Math.round((dy / len) * k) };
    this.pending.push(inp);
    this.send({ t: 'input', ...inp });
  }
}

/** BFS over walkable tiles; returns tile-centre waypoints ending at the exact target. */
export function findPath(sx: number, sy: number, tx: number, ty: number) {
  const t = MAP.tile;
  const start = Math.floor(sy / t) * MAP.cols + Math.floor(sx / t);
  const goal = Math.floor(ty / t) * MAP.cols + Math.floor(tx / t);
  const prev = new Int32Array(MAP.cols * MAP.rows).fill(-2);
  prev[start] = -1;
  const q = [start];
  // Keep a 1-tile margin from walls where possible so the 22px hitbox fits.
  const open = (i: number) => !MAP.solid[i];
  while (q.length) {
    const c = q.shift()!;
    if (c === goal) break;
    const cx = c % MAP.cols;
    const cy = (c / MAP.cols) | 0;
    for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + ox;
      const ny = cy + oy;
      if (nx < 0 || ny < 0 || nx >= MAP.cols || ny >= MAP.rows) continue;
      const n = ny * MAP.cols + nx;
      if (prev[n] !== -2 || !open(n)) continue;
      prev[n] = c;
      q.push(n);
    }
  }
  if (prev[goal] === -2) return [];
  const out: { x: number; y: number }[] = [];
  for (let c = goal; c !== -1; c = prev[c]) out.push({ x: (c % MAP.cols) * t + t / 2, y: ((c / MAP.cols) | 0) * t + t / 2 });
  out.reverse();
  out[out.length - 1] = { x: tx, y: ty };
  return out;
}

export async function createRoom(host: string): Promise<string> {
  const r = await fetch(`${SECURE ? 'https' : 'http'}://${host}/api/rooms`, { method: 'POST' });
  return ((await r.json()) as { code: string }).code;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
