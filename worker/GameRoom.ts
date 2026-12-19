import { DurableObject } from 'cloudflare:workers';
import type { Env } from './index';
import {
  CODE_RE,
  MAX_PLAYERS,
  MIN_PLAYERS,
  PF,
  TICK_MS,
  cleanName,
  type SnapPlayer,
  type ClientMsg,
  type ErrorCode,
  type Phase,
  type RosterEntry,
  type ServerMsg,
  type Snapshot,
} from './protocol';
import { BASE_ORDER, MAP, step } from './sim';

/** Room is wiped after this long with no connected sockets. */
const IDLE_DESTROY_MS = 10 * 60 * 1000;

/** What we attach to each WebSocket so it survives hibernation. */
interface Attachment {
  pid: number;
}

/** Long-lived player info. Persisted to storage so a hibernated lobby can wake up. */
interface PlayerInfo {
  id: number;
  name: string;
  token: string;
  base: number;
  order: number; // join order; earliest connected player is host
}

/** Persisted room record (small; written only on roster / phase changes). */
interface RoomRecord {
  code: string;
  nextId: number;
  nextOrder: number;
  phase: Phase;
  players: PlayerInfo[];
}

/** Per-player state during a round. Lives in memory only (the tick loop keeps the object awake). */
interface LivePlayer {
  id: number;
  base: number;
  x: number;
  y: number;
  carry: number; // tier, or -1
  frozenUntil: number; // tick
  immuneUntil: number; // tick
  steal: { base: number; ticks: number } | null;
  q: { seq: number; dx: number; dy: number }[]; // pending inputs, one tick of movement each
  lastQueuedSeq: number;
  budget: number; // movement steps allowed; refills 1 per tick, so speed can't be cheated
  ack: number; // last applied input seq
}

interface Game {
  tick: number;
  players: Map<number, LivePlayer>;
}

const MAX_QUEUED_INPUTS = 8;
const MAX_STEP_BUDGET = 3;

export class GameRoom extends DurableObject<Env> {
  private room: RoomRecord | null = null;
  private game: Game | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Lets clients detect dead connections without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      this.room = (await ctx.storage.get<RoomRecord>('room')) ?? null;
      if (this.room && this.room.phase !== 'lobby') {
        // The in-memory game does not survive an eviction; fall back to the lobby.
        this.room.phase = 'lobby';
      }
    });
  }

  // ------------------------------------------------------------ RPC from the Worker

  /** Reserve this room for a newly generated code. Returns false if it is in use. */
  async claim(code: string): Promise<boolean> {
    if (this.room) return false;
    this.room = { code, nextId: 1, nextOrder: 1, phase: 'lobby', players: [] };
    await this.save();
    await this.ctx.storage.setAlarm(Date.now() + IDLE_DESTROY_MS);
    return true;
  }

  // ------------------------------------------------------------ WebSocket lifecycle

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('expected websocket', { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    if (typeof data !== 'string' || data.length > 512) return;
    let msg: ClientMsg;
    try {
      msg = JSON.parse(data) as ClientMsg;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    const att = ws.deserializeAttachment() as Attachment | null;

    if (msg.t === 'join') {
      await this.onJoin(ws, msg);
      return;
    }
    if (!att || !this.room) return; // must join first
    const pid = att.pid;
    switch (msg.t) {
      case 'startRound':
        this.onStartRound(ws, pid);
        break;
      case 'input':
        this.onInput(pid, msg);
        break;
      default:
        break;
    }
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 ? 1000 : code, 'bye');
    } catch {
      /* already closed */
    }
    await this.onSocketGone(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.onSocketGone(ws);
  }

  async alarm(): Promise<void> {
    if (this.openSockets().length > 0) {
      await this.ctx.storage.setAlarm(Date.now() + IDLE_DESTROY_MS);
      return;
    }
    // Self-destruct: forget everything. The code becomes free again.
    this.room = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  // ------------------------------------------------------------ handlers

  private async onJoin(ws: WebSocket, msg: Extract<ClientMsg, { t: 'join' }>): Promise<void> {
    const room = this.room;
    if (!room || typeof msg.roomCode !== 'string' || !CODE_RE.test(msg.roomCode) || msg.roomCode !== room.code) {
      return this.fail(ws, 'no_room', 'That room does not exist. Check the code.', true);
    }
    if (ws.deserializeAttachment()) return; // already joined on this socket

    // Rejoin after a dropped connection.
    if (typeof msg.rejoinToken === 'string') {
      const p = room.players.find((q) => q.token === msg.rejoinToken);
      if (p) {
        for (const other of this.socketsFor(p.id)) {
          other.serializeAttachment(null);
          try {
            other.close(4000, 'replaced');
          } catch {
            /* ignore */
          }
        }
        ws.serializeAttachment({ pid: p.id } satisfies Attachment);
        this.sendJoined(ws, p);
        this.broadcastRoster();
        return;
      }
    }

    const name = cleanName(msg.displayName);
    if (!name) return this.fail(ws, 'bad_name', 'Pick a name using letters or numbers.', true);
    if (room.phase !== 'lobby') {
      return this.fail(ws, 'in_progress', 'A round is being played. Try again when it ends.', true);
    }
    const freeBase = BASE_ORDER.filter((b) => b < MAP.bases.length).find(
      (b) => !room.players.some((p) => p.base === b),
    );
    if (room.players.length >= MAX_PLAYERS || freeBase === undefined) {
      return this.fail(ws, 'room_full', 'This room is full.', true);
    }
    const p: PlayerInfo = {
      id: room.nextId++,
      name,
      token: crypto.randomUUID(),
      base: freeBase,
      order: room.nextOrder++,
    };
    room.players.push(p);
    ws.serializeAttachment({ pid: p.id } satisfies Attachment);
    await this.save();
    await this.ctx.storage.deleteAlarm();
    this.sendJoined(ws, p);
    this.broadcastRoster();
  }

  private onStartRound(ws: WebSocket, pid: number): void {
    const room = this.room!;
    if (this.hostId() !== pid) return this.fail(ws, 'not_host', 'Only the host can start.');
    if (room.phase !== 'lobby') return;
    if (this.connectedIds().size < MIN_PLAYERS) {
      return this.fail(ws, 'too_few_players', `Need at least ${MIN_PLAYERS} players.`);
    }
    this.startGame();
  }

  private onInput(pid: number, msg: Extract<ClientMsg, { t: 'input' }>): void {
    const lp = this.game?.players.get(pid);
    if (!lp) return;
    const { seq, dx, dy } = msg;
    if (!Number.isInteger(seq) || seq <= lp.lastQueuedSeq) return;
    if (typeof dx !== 'number' || typeof dy !== 'number') return;
    lp.lastQueuedSeq = seq;
    lp.q.push({ seq, dx, dy });
    if (lp.q.length > MAX_QUEUED_INPUTS) lp.q.splice(0, lp.q.length - MAX_QUEUED_INPUTS);
  }

  // ------------------------------------------------------------ game loop

  private startGame(): void {
    const room = this.room!;
    const live = this.connectedIds();
    // Players who left before the start are dropped.
    room.players = room.players.filter((p) => live.has(p.id));
    const players = new Map<number, LivePlayer>();
    for (const p of room.players) {
      const b = MAP.bases[p.base];
      players.set(p.id, {
        id: p.id,
        base: p.base,
        x: b.cx,
        y: b.cy,
        carry: -1,
        frozenUntil: 0,
        immuneUntil: 0,
        steal: null,
        q: [],
        lastQueuedSeq: 0,
        budget: 0,
        ack: 0,
      });
    }
    this.game = { tick: 0, players };
    room.phase = 'playing';
    void this.save();
    this.broadcastRoster();
    this.stopTimer();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private tick(): void {
    const g = this.game;
    if (!g) return this.stopTimer();
    g.tick++;
    for (const lp of g.players.values()) {
      lp.budget = Math.min(MAX_STEP_BUDGET, lp.budget + 1);
      while (lp.budget >= 1 && lp.q.length > 0) {
        const inp = lp.q.shift()!;
        lp.budget--;
        lp.ack = inp.seq;
        if (lp.frozenUntil > g.tick) continue;
        [lp.x, lp.y] = step(MAP, lp.x, lp.y, inp.dx, inp.dy);
      }
    }
    this.broadcast({ t: 'snapshot', ...this.snapshot() });
  }

  private async onSocketGone(ws: WebSocket): Promise<void> {
    let att: Attachment | null = null;
    try {
      att = ws.deserializeAttachment() as Attachment | null;
      ws.serializeAttachment(null);
    } catch {
      /* socket already gone */
    }
    const room = this.room;
    if (room && att) {
      const stillHere = this.socketsFor(att.pid).some((s) => s !== ws);
      if (!stillHere && room.phase === 'lobby') {
        room.players = room.players.filter((p) => p.id !== att.pid);
        await this.save();
      }
      this.broadcastRoster();
    }
    if (this.openSockets().filter((s) => s !== ws).length === 0) {
      await this.ctx.storage.setAlarm(Date.now() + IDLE_DESTROY_MS);
    }
  }

  // ------------------------------------------------------------ helpers

  private async save(): Promise<void> {
    if (this.room) await this.ctx.storage.put('room', this.room);
  }

  private openSockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter((s) => s.readyState === WebSocket.OPEN);
  }

  private socketsFor(pid: number): WebSocket[] {
    return this.openSockets().filter((s) => (s.deserializeAttachment() as Attachment | null)?.pid === pid);
  }

  private connectedIds(): Set<number> {
    const ids = new Set<number>();
    for (const s of this.openSockets()) {
      const a = s.deserializeAttachment() as Attachment | null;
      if (a) ids.add(a.pid);
    }
    return ids;
  }

  /** Host = earliest-joined player who is still connected. */
  private hostId(): number {
    const live = this.connectedIds();
    let best: PlayerInfo | null = null;
    for (const p of this.room?.players ?? []) {
      if (live.has(p.id) && (!best || p.order < best.order)) best = p;
    }
    return best?.id ?? -1;
  }

  private roster(): RosterEntry[] {
    const live = this.connectedIds();
    const host = this.hostId();
    return (this.room?.players ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      base: p.base,
      host: p.id === host,
      connected: live.has(p.id),
    }));
  }

  private snapshot(): Snapshot {
    const g = this.game;
    const phase = this.room?.phase ?? 'lobby';
    if (!g) return { tick: 0, phase, timeLeft: 0, players: [], items: [], stashes: [] };
    const live = this.connectedIds();
    const players: SnapPlayer[] = [];
    for (const lp of g.players.values()) {
      let f = 0;
      if (lp.frozenUntil > g.tick) f |= PF.Frozen;
      if (lp.steal) f |= PF.Stealing;
      if (live.has(lp.id)) f |= PF.Connected;
      if (lp.immuneUntil > g.tick) f |= PF.Immune;
      players.push({ i: lp.id, x: lp.x, y: lp.y, f, c: lp.carry, s: 0, a: lp.ack });
    }
    return { tick: g.tick, phase, timeLeft: 0, players, items: [], stashes: [] };
  }

  private send(ws: WebSocket, msg: ServerMsg): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* socket closing */
    }
  }

  private broadcast(msg: ServerMsg): void {
    const text = JSON.stringify(msg);
    for (const s of this.openSockets()) {
      if (!s.deserializeAttachment()) continue;
      try {
        s.send(text);
      } catch {
        /* ignore */
      }
    }
  }

  private broadcastRoster(): void {
    this.broadcast({ t: 'roster', roster: this.roster() });
  }

  private sendJoined(ws: WebSocket, p: PlayerInfo): void {
    this.send(ws, {
      t: 'joined',
      playerId: p.id,
      isHost: this.hostId() === p.id,
      rejoinToken: p.token,
      roster: this.roster(),
      snapshot: this.snapshot(),
    });
  }

  private fail(ws: WebSocket, code: ErrorCode, message: string, closeAfter = false): void {
    this.send(ws, { t: 'error', code, message });
    if (closeAfter) {
      try {
        ws.close(4001, code);
      } catch {
        /* ignore */
      }
    }
  }
}
