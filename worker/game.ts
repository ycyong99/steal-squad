// Pure game rules for one round. No sockets, no storage: GameRoom feeds it
// inputs and broadcasts what it produces. Kept separate so it can be tested.

import {
  PF,
  TICK_HZ,
  Tier,
  stashValue,
  type GameEvent,
  type Phase,
  type SnapItem,
  type SnapPlayer,
  type SnapStash,
  type Snapshot,
} from './protocol';
import { MAP, baseAt, inRect, step } from './sim';

// ---------------------------------------------------------------- tuning

const MAX_QUEUED_INPUTS = 8;
const MAX_STEP_BUDGET = 3;
const PICKUP_RADIUS = 24; // px between player centre and item centre
const STARTING_STASH: Tier[] = [Tier.Common, Tier.Common];
const FLOOR_RESPAWN_TICKS = 2 * TICK_HZ;
const RARE_CHANCE = 0.25;

interface LivePlayer {
  id: number;
  base: number;
  x: number;
  y: number;
  carry: Tier | -1;
  frozenUntil: number; // tick
  immuneUntil: number; // tick
  steal: { base: number; ticks: number } | null;
  q: { seq: number; dx: number; dy: number }[];
  lastQueuedSeq: number;
  budget: number; // movement steps allowed; refills 1 per tick so speed can't be cheated
  ack: number;
  moved: boolean; // moved during the current tick
}

interface FloorItem {
  id: number;
  x: number;
  y: number;
  t: Tier;
  blockedFor: number; // player id who may not pick it up yet (just dropped it), or -1
  blockedUntil: number;
}

export interface GameOptions {
  rng?: () => number;
}

export class GameSim {
  tick = 0;
  readonly players = new Map<number, LivePlayer>();
  readonly items = new Map<number, FloorItem>();
  /** Stash per base index, bottom -> top. */
  readonly stashes = new Map<number, Tier[]>();
  private nextItemId = 1;
  private events: GameEvent[] = [];
  private rng: () => number;
  private floorTarget: number;

  constructor(roster: { id: number; base: number }[], opts: GameOptions = {}) {
    this.rng = opts.rng ?? Math.random;
    for (const r of roster) {
      const b = MAP.bases[r.base];
      this.players.set(r.id, {
        id: r.id,
        base: r.base,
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
        moved: false,
      });
      this.stashes.set(r.base, [...STARTING_STASH]);
    }
    this.floorTarget = Math.min(6 + 2 * roster.length, Math.floor(MAP.lootTiles.length / 3));
    for (let i = 0; i < this.floorTarget; i++) this.spawnFloorItem(this.randomTier());
  }

  // ------------------------------------------------------------ intents

  queueInput(pid: number, seq: number, dx: number, dy: number): void {
    const lp = this.players.get(pid);
    if (!lp) return;
    if (!Number.isInteger(seq) || seq <= lp.lastQueuedSeq) return;
    if (typeof dx !== 'number' || typeof dy !== 'number') return;
    lp.lastQueuedSeq = seq;
    lp.q.push({ seq, dx, dy });
    if (lp.q.length > MAX_QUEUED_INPUTS) lp.q.splice(0, lp.q.length - MAX_QUEUED_INPUTS);
  }

  /** Context-sensitive action: pick up / deposit / begin steal. */
  interact(pid: number): void {
    const lp = this.players.get(pid);
    if (!lp || this.isFrozen(lp)) return;
    if (lp.carry === -1) this.tryPickup(lp);
    else this.tryDeposit(lp);
  }

  // ------------------------------------------------------------ simulation

  /** Advance one tick. Returns the events that happened during it. */
  step(): GameEvent[] {
    this.tick++;
    for (const lp of this.players.values()) this.movePlayer(lp);
    for (const lp of this.players.values()) {
      if (this.isFrozen(lp)) continue;
      if (lp.carry === -1) this.tryPickup(lp);
      else this.tryDeposit(lp);
    }
    if (this.tick % FLOOR_RESPAWN_TICKS === 0) this.topUpFloor();
    const ev = this.events;
    this.events = [];
    return ev;
  }

  private movePlayer(lp: LivePlayer): void {
    lp.moved = false;
    lp.budget = Math.min(MAX_STEP_BUDGET, lp.budget + 1);
    while (lp.budget >= 1 && lp.q.length > 0) {
      const inp = lp.q.shift()!;
      lp.budget--;
      lp.ack = inp.seq;
      if (this.isFrozen(lp)) continue;
      const [nx, ny] = step(MAP, lp.x, lp.y, inp.dx, inp.dy);
      if (nx !== lp.x || ny !== lp.y) lp.moved = true;
      lp.x = nx;
      lp.y = ny;
    }
  }

  private tryPickup(lp: LivePlayer): void {
    let best: FloorItem | null = null;
    let bestD = PICKUP_RADIUS * PICKUP_RADIUS;
    for (const it of this.items.values()) {
      if (it.blockedFor === lp.id && it.blockedUntil > this.tick) continue;
      const d = (it.x - lp.x) ** 2 + (it.y - lp.y) ** 2;
      if (d <= bestD) {
        best = it;
        bestD = d;
      }
    }
    if (!best) return;
    this.items.delete(best.id);
    lp.carry = best.t;
    this.events.push({ kind: 'pickup', player: lp.id, tier: best.t });
  }

  private tryDeposit(lp: LivePlayer): void {
    if (lp.carry === -1) return;
    if (!inRect(MAP.bases[lp.base].rect, lp.x, lp.y)) return;
    const tier = lp.carry;
    this.stashes.get(lp.base)!.push(tier);
    lp.carry = -1;
    this.events.push({ kind: 'deposit', player: lp.id, tier });
  }

  // ------------------------------------------------------------ items

  private randomTier(): Tier {
    return this.rng() < RARE_CHANCE ? Tier.Rare : Tier.Common;
  }

  private floorCount(tier?: Tier): number {
    let n = 0;
    for (const it of this.items.values()) if (tier === undefined || it.t === tier) n++;
    return n;
  }

  private topUpFloor(): void {
    const normal = this.floorCount() - this.floorCount(Tier.Legendary);
    if (normal < this.floorTarget) this.spawnFloorItem(this.randomTier());
  }

  /** Put an item on a free loot tile in a neutral area. */
  spawnFloorItem(t: Tier): boolean {
    const tiles = MAP.lootTiles;
    for (let attempt = 0; attempt < 20; attempt++) {
      const p = tiles[Math.floor(this.rng() * tiles.length)];
      let clear = true;
      for (const it of this.items.values()) {
        if (Math.abs(it.x - p.x) < 40 && Math.abs(it.y - p.y) < 40) {
          clear = false;
          break;
        }
      }
      for (const lp of this.players.values()) {
        if (Math.abs(lp.x - p.x) < 40 && Math.abs(lp.y - p.y) < 40) clear = false;
      }
      if (!clear) continue;
      const id = this.nextItemId++;
      this.items.set(id, { id, x: p.x, y: p.y, t, blockedFor: -1, blockedUntil: 0 });
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------ queries

  isFrozen(lp: LivePlayer): boolean {
    return lp.frozenUntil > this.tick;
  }

  scores(): { id: number; score: number }[] {
    return [...this.players.values()].map((lp) => ({ id: lp.id, score: stashValue(this.stashes.get(lp.base) ?? []) }));
  }

  baseOwner(base: number): LivePlayer | undefined {
    for (const lp of this.players.values()) if (lp.base === base) return lp;
    return undefined;
  }

  whereIs(pid: number): number {
    const lp = this.players.get(pid);
    return lp ? baseAt(MAP, lp.x, lp.y) : -1;
  }

  snapshot(phase: Phase, timeLeft: number, connected: Set<number>): Snapshot {
    const players: SnapPlayer[] = [];
    for (const lp of this.players.values()) {
      let f = 0;
      if (this.isFrozen(lp)) f |= PF.Frozen;
      if (lp.steal) f |= PF.Stealing;
      if (connected.has(lp.id)) f |= PF.Connected;
      if (lp.immuneUntil > this.tick) f |= PF.Immune;
      players.push({ i: lp.id, x: lp.x, y: lp.y, f, c: lp.carry, s: 0, a: lp.ack });
    }
    const items: SnapItem[] = [];
    for (const it of this.items.values()) items.push({ i: it.id, x: it.x, y: it.y, t: it.t });
    const stashes: SnapStash[] = [];
    for (const lp of this.players.values()) stashes.push({ o: lp.id, b: lp.base, t: this.stashes.get(lp.base) ?? [] });
    return { tick: this.tick, phase, timeLeft, players, items, stashes };
  }
}
