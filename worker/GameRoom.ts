import { DurableObject } from 'cloudflare:workers';
import type { Env } from './index';
import {
  CODE_RE,
  MAX_PLAYERS,
  MIN_PLAYERS,
  COUNTDOWN_SECONDS,
  EMOTES,
  INTERMISSION_SECONDS,
  LAST_ITEMS_SECONDS,
  ROUND_SECONDS,
  SERIES_ROUNDS,
  TICK_HZ,
  TICK_MS,
  cleanName,
  BOT_LEVELS,
  type BotLevel,
  type ClientMsg,
  type ErrorCode,
  type GameEvent,
  type MatchInfo,
  type Phase,
  type RosterEntry,
  type ServerMsg,
  type Snapshot,
} from './protocol';
import type { GameSim } from './game';
import { BOT_NAMES } from './bots';
import { MatchState, type MatchRecord } from './match';
import { BASE_ORDER, MAP } from './sim';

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
  bot?: boolean; // server-side bot: no socket, never host
  spectating?: boolean; // joined mid-series; plays from the next round
}

/** Persisted room record (small; written only on roster / phase changes). */
interface RoomRecord {
  code: string;
  nextId: number;
  nextOrder: number;
  phase: Phase;
  players: PlayerInfo[];
  match: MatchRecord | null; // kept so a finished series survives hibernation
  botLevel?: BotLevel; // default 'easy'
}

export class GameRoom extends DurableObject<Env> {
  private room: RoomRecord | null = null;
  /** The series in progress (or just finished). Owns the current round's GameSim. */
  private match: MatchState | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Ticks left in the current countdown or round. */
  private timeLeft = 0;
  private lastItemsAt = 0;
  private secondWaveAt = 0;
  private lastEmote = new Map<number, number>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Lets clients detect dead connections without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      this.room = (await ctx.storage.get<RoomRecord>('room')) ?? null;
      if (this.room && this.room.phase === 'seriesEnd' && this.room.match) {
        this.match = MatchState.fromRecord(this.room.match);
      } else if (this.room) {
        // A round in progress does not survive an eviction; fall back to the lobby.
        this.room.phase = 'lobby';
        this.room.match = null;
      }
    });
  }

  // ------------------------------------------------------------ RPC from the Worker

  /** Reserve this room for a newly generated code. Returns false if it is in use. */
  async claim(code: string): Promise<boolean> {
    if (this.room) return false;
    this.room = { code, nextId: 1, nextOrder: 1, phase: 'lobby', players: [], match: null };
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
      case 'addBot':
      case 'removeBot':
      case 'botLevel':
        await this.onBotCommand(ws, pid, msg);
        break;
      case 'input':
        if (this.room.phase === 'playing') this.game?.queueInput(pid, msg.seq, msg.dx, msg.dy);
        break;
      case 'interact':
        if (this.room.phase === 'playing') this.game?.interact(pid);
        break;
      case 'emote': {
        // Fixed emote set only; rate-limited so it can't be used to spam.
        const id = msg.id;
        if (!Number.isInteger(id) || id < 0 || id >= EMOTES.length) break;
        if (this.room.phase === 'lobby') break;
        const now = Date.now();
        if (now - (this.lastEmote.get(pid) ?? 0) < 1200) break;
        this.lastEmote.set(pid, now);
        this.broadcast({ t: 'event', ev: { kind: 'emote', player: pid, id } });
        break;
      }
      case 'ready':
        this.onReady(pid);
        break;
      case 'newMatch':
        await this.onNewMatch(ws, pid);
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
        this.game?.resetInputs(p.id);
        this.sendJoined(ws, p);
        this.broadcastRoster();
        return;
      }
    }

    const name = cleanName(msg.displayName);
    if (!name) return this.fail(ws, 'bad_name', 'Pick a name using letters or numbers.', true);
    // Mid-series joiners watch until the next round starts.
    const midSeries = room.phase === 'countdown' || room.phase === 'playing' || room.phase === 'intermission';
    if (room.phase === 'lobby' && room.players.length >= MAX_PLAYERS) {
      // Humans take priority: a full lobby gives up its newest bot.
      const bot = this.newestBot();
      if (bot) room.players = room.players.filter((p) => p !== bot);
    }
    const freeBase = this.freeBase();
    if (room.players.length >= MAX_PLAYERS || freeBase === undefined) {
      return this.fail(ws, 'room_full', 'This room is full.', true);
    }
    const p: PlayerInfo = {
      id: room.nextId++,
      name,
      token: crypto.randomUUID(),
      base: freeBase,
      order: room.nextOrder++,
      spectating: midSeries || undefined,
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
    if (this.liveIds().size < MIN_PLAYERS) {
      return this.fail(ws, 'too_few_players', `Need at least ${MIN_PLAYERS} players. Add a bot?`);
    }
    this.startMatch();
  }

  private async onBotCommand(
    ws: WebSocket,
    pid: number,
    msg: Extract<ClientMsg, { t: 'addBot' | 'removeBot' | 'botLevel' }>,
  ): Promise<void> {
    const room = this.room!;
    if (room.phase !== 'lobby') return;
    if (this.hostId() !== pid) return this.fail(ws, 'not_host', 'Only the host can change bots.');
    if (msg.t === 'addBot') {
      const base = this.freeBase();
      if (room.players.length >= MAX_PLAYERS || base === undefined) return;
      const used = new Set(room.players.filter((p) => p.bot).map((p) => p.name));
      const name = BOT_NAMES.find((n) => !used.has(n)) ?? 'BOT';
      room.players.push({ id: room.nextId++, name, token: '', base, order: room.nextOrder++, bot: true });
    } else if (msg.t === 'removeBot') {
      const bot = this.newestBot();
      if (!bot) return;
      room.players = room.players.filter((p) => p !== bot);
    } else {
      if (!BOT_LEVELS.includes(msg.level)) return;
      room.botLevel = msg.level;
    }
    await this.save();
    this.broadcastRoster();
  }

  private newestBot(): PlayerInfo | undefined {
    let best: PlayerInfo | undefined;
    for (const p of this.room?.players ?? []) if (p.bot && (!best || p.order > best.order)) best = p;
    return best;
  }

  private freeBase(): number | undefined {
    const players = this.room?.players ?? [];
    return BASE_ORDER.filter((b) => b < MAP.bases.length).find((b) => !players.some((p) => p.base === b));
  }

  // ------------------------------------------------------------ game loop

  /** Series over: the host takes everyone back to the lobby. */
  private async onNewMatch(ws: WebSocket, pid: number): Promise<void> {
    const room = this.room!;
    if (room.phase !== 'seriesEnd') return;
    if (this.hostId() !== pid) return this.fail(ws, 'not_host', 'Only the host can start a new match.');
    const live = this.liveIds();
    room.players = room.players.filter((p) => live.has(p.id));
    for (const p of room.players) delete p.spectating;
    room.phase = 'lobby';
    this.match = null;
    await this.save();
    this.broadcastRoster();
    this.broadcastMatch();
    this.broadcast({ t: 'snapshot', ...this.snapshot() });
  }

  private onReady(pid: number): void {
    const m = this.match;
    if (!m || this.room?.phase !== 'intermission' || m.ready.has(pid)) return;
    m.ready.add(pid);
    this.broadcastMatch();
    if (this.allReady()) this.startRound();
  }

  /** Every connected human has pressed READY (bots are always ready). */
  private allReady(): boolean {
    const humans = this.connectedIds();
    if (humans.size === 0) return false;
    for (const id of humans) if (!this.match?.ready.has(id)) return false;
    return true;
  }

  private roundTicks(): number {
    const override = Number(this.env.ROUND_SECONDS);
    const secs = Number.isFinite(override) && override >= 10 ? override : ROUND_SECONDS;
    return Math.round(secs * TICK_HZ);
  }

  private startMatch(): void {
    const room = this.room!;
    const live = this.liveIds();
    // Players who left before the start are dropped.
    room.players = room.players.filter((p) => live.has(p.id));
    this.match = new MatchState();
    this.startRound();
  }

  /** Next round of the series: fresh map, fresh stashes. Only series points carry over. */
  private startRound(): void {
    const room = this.room!;
    const m = this.match!;
    // Everyone still in the room plays, including players who are away (they may come
    // back) and players who joined mid-series (they start on 0 points).
    for (const p of room.players) delete p.spectating;
    m.startRound(
      room.players.map((p) => ({ id: p.id, base: p.base, bot: p.bot === true })),
      room.botLevel ?? 'easy',
    );
    room.phase = 'countdown';
    this.timeLeft = COUNTDOWN_SECONDS * TICK_HZ;
    const round = this.roundTicks();
    this.lastItemsAt = Math.min(LAST_ITEMS_SECONDS * TICK_HZ, Math.floor(round / 2));
    this.secondWaveAt = Math.floor(this.lastItemsAt / 2);
    void this.save();
    this.broadcastRoster();
    this.broadcastMatch();
    this.broadcast({ t: 'snapshot', ...this.snapshot() });
    if (!this.timer) this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private get game(): GameSim | null {
    return this.match?.game ?? null;
  }

  private tick(): void {
    const m = this.match;
    const g = m?.game;
    const room = this.room;
    if (!m || !g || !room) return this.stopTimer();
    const events: GameEvent[] = [];
    this.timeLeft--;

    if (room.phase === 'countdown') {
      if (this.timeLeft <= 0) {
        room.phase = 'playing';
        this.timeLeft = this.roundTicks();
        events.push({ kind: 'roundStart' });
      }
    } else if (room.phase === 'playing') {
      // Bots decide first and queue ordinary intents; then everyone moves under the same rules.
      m.squad?.drive(g);
      events.push(...g.step());
      for (const e of m.squad?.react(events) ?? []) events.push({ kind: 'emote', player: e.player, id: e.id });
      if (this.timeLeft === this.lastItemsAt) {
        const n = g.players.size;
        events.push({ kind: 'lastItems' });
        events.push({ kind: 'legendarySpawn', count: g.spawnLegendaries(Math.min(5, Math.ceil(n / 2) + 1)) });
      } else if (this.timeLeft === this.secondWaveAt) {
        const placed = g.spawnLegendaries(Math.max(1, Math.ceil(g.players.size / 3)));
        if (placed > 0) events.push({ kind: 'legendarySpawn', count: placed });
      }
      if (this.timeLeft <= 0) {
        // Buzzer: only stashed items count. Carried items count for nobody.
        const scores = g.scores();
        events.push({ kind: 'roundEnd', scores });
        if (m.endRound(scores)) {
          room.phase = 'seriesEnd';
          this.stopTimer();
        } else {
          room.phase = 'intermission';
          this.timeLeft = INTERMISSION_SECONDS * TICK_HZ;
        }
        void this.save();
        this.broadcastMatch();
      }
    } else if (room.phase === 'intermission') {
      if (this.timeLeft <= 0 || this.allReady()) return this.startRound();
      // Nothing moves during the break: only send the countdown once per second.
      if (this.timeLeft % TICK_HZ !== 0) return;
    } else {
      return this.stopTimer();
    }

    this.broadcast({ t: 'snapshot', ...this.snapshot() });
    for (const ev of events) this.broadcast({ t: 'event', ev });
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
      if (!stillHere && this.game && room.phase !== 'lobby') this.game.setDisconnected(att.pid);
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
    if (!this.room) return;
    this.room.match = this.match?.toRecord() ?? null;
    await this.ctx.storage.put('room', this.room);
  }

  private openSockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter((s) => s.readyState === WebSocket.OPEN);
  }

  private socketsFor(pid: number): WebSocket[] {
    return this.openSockets().filter((s) => (s.deserializeAttachment() as Attachment | null)?.pid === pid);
  }

  /** Connected humans plus all bots: everyone who is "in the room" right now. */
  private liveIds(): Set<number> {
    const ids = this.connectedIds();
    for (const p of this.room?.players ?? []) if (p.bot) ids.add(p.id);
    return ids;
  }

  /** Humans with an open socket. */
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
    const live = this.liveIds();
    const host = this.hostId();
    return (this.room?.players ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      base: p.base,
      host: p.id === host,
      connected: live.has(p.id),
      isBot: p.bot === true,
      spectating: p.spectating === true,
    }));
  }

  private snapshot(): Snapshot {
    const phase = this.room?.phase ?? 'lobby';
    if (!this.game) return { tick: 0, phase, timeLeft: 0, players: [], items: [], stashes: [] };
    const timed = phase === 'countdown' || phase === 'playing' || phase === 'intermission';
    const timeLeft = timed ? Math.max(0, this.timeLeft) : 0;
    return this.game.snapshot(phase, timeLeft, this.liveIds());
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

  private matchInfo(): MatchInfo {
    return this.match?.info() ?? { round: 0, of: SERIES_ROUNDS, points: [], last: null, ready: [], winners: [] };
  }

  private broadcastMatch(): void {
    this.broadcast({ t: 'match', match: this.matchInfo() });
  }

  private broadcastRoster(): void {
    this.broadcast({ t: 'roster', roster: this.roster(), botLevel: this.room?.botLevel ?? 'easy' });
  }

  private sendJoined(ws: WebSocket, p: PlayerInfo): void {
    this.send(ws, {
      t: 'joined',
      playerId: p.id,
      isHost: this.hostId() === p.id,
      rejoinToken: p.token,
      roster: this.roster(),
      botLevel: this.room?.botLevel ?? 'easy',
      snapshot: this.snapshot(),
      match: this.matchInfo(),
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
