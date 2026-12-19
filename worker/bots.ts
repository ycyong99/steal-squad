// Server-side bot players. They live inside the Durable Object and are stepped
// in the same tick as everyone else. A bot never touches game state directly:
// each tick it produces the same intents a human client sends (a movement
// vector and an occasional "interact"), and GameSim applies the normal rules.
// So bots move at most as fast as a human, can be stolen from, and can be
// tagged exactly like a human.
//
// The AI is deliberately simple. Three states:
//   SEEK - walk to the nearest loot item no other bot is going for; pickup is automatic.
//   BANK - carry it home; deposit is automatic on entering the base.
//   RAID - sometimes, after banking, walk to a rich stash and steal from it.
// One reflex on top: a bot standing in its own base chases a thief who is
// stealing there (touching them is what tags them, same as for a human).

import { MAP, STEP_PX, baseAt, inRect } from './sim';
import { DistanceField, smoothPath, type Point } from './path';
import { TICK_HZ, stashValue, type BotLevel, type GameEvent } from './protocol';
import type { GameSim, LivePlayer } from './game';

export type Difficulty = BotLevel;

/** Bot display names, in the order they are added. Upper case so they read as characters. */
export const BOT_NAMES = ['ROBO', 'BLIP', 'NOVA', 'ZAP', 'BOLT', 'PIXEL', 'TURBO', 'GIZMO'] as const;

interface Tuning {
  /** Stick magnitude, 0..100. Humans can always push 100. */
  speed: number;
  /** Ticks a bot waits inside a target base before it presses STEAL. */
  hesitate: number;
  /** Chance to go raiding after each deposit. */
  raidChance: number;
  /** Idle ticks after a deposit, [min, max]. */
  pause: [number, number];
  /** Ticks between re-choosing which loot item is nearest. */
  rethink: number;
}

/**
 * Tuning. Measured in `npm test` (bot balance test) against a scripted
 * "competent child" who walks at full speed straight to the nearest loot and
 * banks it: easy bots lose to that player in most rounds but not all.
 */
export const BOT_TUNING: Record<Difficulty, Tuning> = {
  easy: { speed: 60, hesitate: Math.round(0.4 * TICK_HZ), raidChance: 0.2, pause: [8, 25], rethink: 30 },
  normal: { speed: 85, hesitate: Math.round(0.2 * TICK_HZ), raidChance: 0.4, pause: [3, 12], rethink: 20 },
};

const RAID_GIVE_UP_TICKS = 30 * TICK_HZ; // a cross-map walk at easy speed takes ~15 s
const STUCK_TICKS = TICK_HZ;
const WAYPOINT_REACHED = 4; // px
/** When raiding, chance to pick the richest stash; otherwise a random non-empty one. */
const RAID_RICHEST_CHANCE = 0.7;

/** Emotes a bot may use, by index into EMOTES. At most one per bot per round. */
const EMOTE_LAUGH = 0; // 😂 after a successful steal
const EMOTE_ANGRY = 2; // 😡 after being tagged

type State = 'seek' | 'bank' | 'raid';

interface Intent {
  dx: number;
  dy: number;
  interact: boolean;
}

const IDLE: Intent = { dx: 0, dy: 0, interact: false };

export class BotBrain {
  state: State = 'seek';
  targetItem = -1;
  seq = 0;
  emoted = false;
  private goal: Point | null = null;
  private path: Point[] = [];
  private raidBase = -1;
  private stateSince = 0;
  private waitUntil = 0;
  private hesitateUntil = -1;
  private nextThink = 0;
  private last = { x: -1, y: -1 };
  private stuckFor = 0;
  private chasing = false;

  constructor(
    readonly id: number,
    readonly difficulty: Difficulty,
    private readonly rng: () => number,
  ) {}

  think(g: GameSim, claimed: Set<number>): Intent {
    const me = g.players.get(this.id);
    if (!me) return IDLE;
    const T = BOT_TUNING[this.difficulty];
    if (g.isFrozen(me)) {
      // Tagged: the item was dropped. Start over once thawed.
      this.reset('seek', g);
      return IDLE;
    }

    if (me.carry !== -1) {
      if (this.state !== 'bank') this.reset('bank', g);
    } else if (this.state === 'bank') {
      // Just deposited. Catch breath, then maybe go raiding.
      this.waitUntil = g.tick + T.pause[0] + Math.floor(this.rng() * (T.pause[1] - T.pause[0] + 1));
      const target = this.rng() < T.raidChance ? this.pickRaidTarget(g, me) : -1;
      this.reset(target >= 0 ? 'raid' : 'seek', g);
      this.raidBase = target;
    }

    const thief = me.carry === -1 ? this.thiefAtHome(g, me) : null;
    if (thief) {
      this.chasing = true;
      this.setGoal(me, { x: thief.x, y: thief.y });
      return this.follow(me, T.speed);
    }
    if (this.chasing) {
      // Thief gone: forget the chase and plan the current state's route again.
      this.chasing = false;
      this.goal = null;
      this.path = [];
      this.nextThink = 0;
    }
    if (g.tick < this.waitUntil) return IDLE;

    if (this.state === 'bank') {
      const home = MAP.bases[me.base];
      if (!this.goal) this.setGoal(me, { x: home.cx, y: home.cy });
      return this.follow(me, T.speed);
    }
    if (this.state === 'raid') {
      const it = this.raid(g, me, T);
      if (it) return it;
      this.reset('seek', g);
    }
    return this.seek(g, me, T, claimed);
  }

  private reset(state: State, g: GameSim): void {
    this.state = state;
    this.stateSince = g.tick;
    this.goal = null;
    this.path = [];
    this.targetItem = -1;
    this.raidBase = -1;
    this.hesitateUntil = -1;
    this.nextThink = 0;
  }

  private seek(g: GameSim, me: LivePlayer, T: Tuning, claimed: Set<number>): Intent {
    if (!g.items.has(this.targetItem) || g.tick >= this.nextThink) {
      this.nextThink = g.tick + T.rethink;
      const field = new DistanceField(MAP, me.x, me.y);
      let best = -1;
      let bestD = Infinity;
      for (const it of g.items.values()) {
        if (claimed.has(it.id)) continue;
        if (it.blockedFor === me.id && it.blockedUntil > g.tick) continue;
        const d = field.distanceTo(it.x, it.y);
        if (d >= 0 && d < bestD) {
          best = it.id;
          bestD = d;
        }
      }
      if (best !== this.targetItem || !this.goal) {
        this.targetItem = best;
        const it = g.items.get(best);
        const home = MAP.bases[me.base];
        // Nothing to fetch: wait at home.
        const goal = it ? { x: it.x, y: it.y } : { x: home.cx, y: home.cy };
        this.goal = goal;
        this.path = smoothPath(MAP, me, field.pathTo(goal.x, goal.y));
      }
    }
    return this.follow(me, T.speed);
  }

  private raid(g: GameSim, me: LivePlayer, T: Tuning): Intent | null {
    const b = this.raidBase;
    const stash = g.stashes.get(b);
    if (b < 0 || !stash || stash.length === 0) return null;
    if (g.tick - this.stateSince > RAID_GIVE_UP_TICKS) return null;
    const target = MAP.bases[b];
    if (!this.goal) this.setGoal(me, { x: target.cx, y: target.cy });
    if (this.path.length > 0 || baseAt(MAP, me.x, me.y) !== b) {
      this.hesitateUntil = -1;
      return this.follow(me, T.speed);
    }
    // Arrived. Stand still while the steal runs (moving would cancel it).
    if (me.steal) return IDLE;
    if (this.hesitateUntil < 0) this.hesitateUntil = g.tick + T.hesitate;
    if (g.tick < this.hesitateUntil) return IDLE;
    this.hesitateUntil = -1;
    return g.canStealHere(me) === b ? { dx: 0, dy: 0, interact: true } : null;
  }

  /** Richest other stash most of the time, a random one otherwise. -1 if none has loot. */
  private pickRaidTarget(g: GameSim, me: LivePlayer): number {
    const cands: { b: number; v: number }[] = [];
    for (const [b, st] of g.stashes) {
      if (b !== me.base && st.length > 0 && g.baseOwner(b)) cands.push({ b, v: stashValue(st) });
    }
    if (cands.length === 0) return -1;
    if (this.rng() < RAID_RICHEST_CHANCE) {
      const top = Math.max(...cands.map((c) => c.v));
      const best = cands.filter((c) => c.v === top);
      return best[Math.floor(this.rng() * best.length)].b;
    }
    return cands[Math.floor(this.rng() * cands.length)].b;
  }

  /** Someone stealing in (or escaping from) this bot's base while the bot is inside it. */
  private thiefAtHome(g: GameSim, me: LivePlayer): LivePlayer | null {
    const home = MAP.bases[me.base].rect;
    if (!inRect(home, me.x, me.y)) return null;
    for (const t of g.players.values()) {
      if (t === me || g.isFrozen(t) || t.immuneUntil > g.tick || !inRect(home, t.x, t.y)) continue;
      if (t.steal?.base === me.base || (t.carry !== -1 && t.carryFrom === me.base)) return t;
    }
    return null;
  }

  private setGoal(me: LivePlayer, goal: Point): void {
    this.goal = goal;
    this.path = smoothPath(MAP, me, new DistanceField(MAP, me.x, me.y).pathTo(goal.x, goal.y));
  }

  /** Steer along the current path at the given stick magnitude. */
  private follow(me: LivePlayer, speed: number): Intent {
    while (this.path.length && Math.hypot(this.path[0].x - me.x, this.path[0].y - me.y) < WAYPOINT_REACHED) {
      this.path.shift();
    }
    const wp = this.path[0];
    if (!wp) return IDLE;
    // Not getting anywhere (pushed against a wall corner): plan again from here.
    if (me.x === this.last.x && me.y === this.last.y) {
      if (++this.stuckFor >= STUCK_TICKS && this.goal) {
        this.stuckFor = 0;
        this.setGoal(me, this.goal);
        return this.follow(me, speed);
      }
    } else this.stuckFor = 0;
    this.last = { x: me.x, y: me.y };
    const dx = wp.x - me.x;
    const dy = wp.y - me.y;
    const len = Math.hypot(dx, dy);
    // Slow down for the last step so we land on the point instead of overshooting.
    const k = Math.min(speed, (len * 100) / STEP_PX);
    return { dx: Math.round((dx / len) * k), dy: Math.round((dy / len) * k), interact: false };
  }
}

/** All bots in one round. */
export class BotSquad {
  readonly brains: BotBrain[];

  constructor(
    ids: number[],
    difficulty: Difficulty,
    private readonly rng: () => number = Math.random,
  ) {
    this.brains = ids.map((id) => new BotBrain(id, difficulty, rng));
  }

  /** Queue this tick's intents for every bot. Call just before GameSim.step(). */
  drive(g: GameSim): void {
    for (const b of this.brains) {
      const claimed = new Set<number>();
      for (const o of this.brains) if (o !== b && o.targetItem >= 0) claimed.add(o.targetItem);
      const it = b.think(g, claimed);
      if (it.interact) g.interact(b.id);
      if (it.dx !== 0 || it.dy !== 0) g.queueInput(b.id, ++b.seq, it.dx, it.dy);
    }
  }

  /** React to what happened this tick. Returns emotes to broadcast (max one per bot per round). */
  react(events: GameEvent[]): { player: number; id: number }[] {
    const out: { player: number; id: number }[] = [];
    for (const ev of events) {
      let bot: BotBrain | undefined;
      let id = -1;
      if (ev.kind === 'steal') {
        bot = this.brains.find((b) => b.id === ev.thief);
        id = EMOTE_LAUGH;
      } else if (ev.kind === 'tag') {
        bot = this.brains.find((b) => b.id === ev.thief);
        id = EMOTE_ANGRY;
      }
      if (!bot || bot.emoted || this.rng() >= 0.5) continue;
      bot.emoted = true;
      out.push({ player: bot.id, id });
    }
    return out;
  }
}
