// Rule checks for the pure game simulation. Run: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GameSim } from '../worker/game';
import { Tier } from '../worker/protocol';
import { MAP } from '../worker/sim';

function sim(n = 2) {
  let seed = 42;
  const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  return new GameSim(Array.from({ length: n }, (_, i) => ({ id: i + 1, base: i })), { rng });
}

test('floor loot spawns in neutral loot tiles only', () => {
  const g = sim(4);
  assert.ok(g.items.size >= 6);
  for (const it of g.items.values()) {
    assert.ok(MAP.lootTiles.some((t) => t.x === it.x && t.y === it.y));
    assert.notEqual(it.t, Tier.Legendary);
  }
});

test('walking onto an item picks it up; walking into own base deposits it', () => {
  const g = sim();
  const p = g.players.get(1)!;
  const [item] = g.items.values();
  p.x = item.x;
  p.y = item.y;
  g.step();
  assert.equal(p.carry, item.t);
  assert.ok(!g.items.has(item.id));
  const before = g.scores().find((s) => s.id === 1)!.score;
  const b = MAP.bases[p.base];
  p.x = b.cx;
  p.y = b.cy;
  const ev = g.step();
  assert.equal(p.carry, -1);
  assert.ok(ev.some((e) => e.kind === 'deposit'));
  assert.equal(g.scores().find((s) => s.id === 1)!.score, before + (item.t === Tier.Rare ? 3 : 1));
});

test('carrying one item at a time', () => {
  const g = sim();
  const p = g.players.get(1)!;
  const items = [...g.items.values()];
  p.x = items[0].x;
  p.y = items[0].y;
  g.step();
  const carried = p.carry;
  p.x = items[1].x;
  p.y = items[1].y;
  g.step();
  assert.equal(p.carry, carried);
  assert.ok(g.items.has(items[1].id));
});

test('server ignores out-of-order inputs and caps speed', () => {
  const g = sim();
  const p = g.players.get(1)!;
  const x0 = p.x;
  // Flood 8 inputs in one tick: only budgeted steps are applied.
  for (let s = 1; s <= 8; s++) g.queueInput(1, s, 100, 0);
  g.queueInput(1, 3, 100, 0); // stale seq, ignored
  g.step();
  assert.ok(p.x - x0 <= 10, `moved ${p.x - x0}px in one tick`);
});

import { FREEZE_TICKS, STEAL_TICKS } from '../worker/game';

function putInBase(g: GameSim, pid: number, base: number, ox = 0, oy = 0) {
  const p = g.players.get(pid)!;
  p.x = MAP.bases[base].cx + ox;
  p.y = MAP.bases[base].cy + oy;
  return p;
}

test('steal takes 1.5 s standing still and takes the most recent stash item', () => {
  const g = sim();
  g.stashes.get(1)!.push(Tier.Rare); // victim (player 2, base 1) top item
  const thief = putInBase(g, 1, 1, 40, 0); // away from the victim's spawn point
  putInBase(g, 2, 0); // victim is elsewhere
  g.interact(1);
  for (let i = 0; i < STEAL_TICKS - 1; i++) g.step();
  assert.equal(thief.carry, -1, 'not yet');
  const ev = g.step();
  assert.equal(thief.carry, Tier.Rare);
  assert.ok(ev.some((e) => e.kind === 'steal' && e.thief === 1 && e.victim === 2));
  assert.deepEqual(g.stashes.get(1), [Tier.Common, Tier.Common]);
});

test('moving cancels a steal', () => {
  const g = sim();
  const thief = putInBase(g, 1, 1, 40, 0);
  putInBase(g, 2, 0);
  g.interact(1);
  for (let i = 0; i < 10; i++) g.step();
  g.queueInput(1, 1, 0, 100);
  g.step();
  for (let i = 0; i < STEAL_TICKS; i++) g.step();
  assert.equal(thief.carry, -1);
  assert.equal(g.stashes.get(1)!.length, 2);
});

test('defender in own base tags a thief mid-steal: freeze 3 s, steal cancelled', () => {
  const g = sim();
  const thief = putInBase(g, 1, 1, 40, 0);
  putInBase(g, 2, 1, 70, 0); // defender far enough not to touch yet
  g.interact(1);
  g.step();
  const def = g.players.get(2)!;
  def.x = thief.x + 20; // touch
  const ev = g.step();
  assert.ok(ev.some((e) => e.kind === 'tag' && e.defender === 2 && e.thief === 1));
  assert.ok(g.isFrozen(thief));
  for (let i = 0; i < STEAL_TICKS + 5; i++) g.step();
  assert.equal(thief.carry, -1);
  // Frozen: inputs do not move the thief.
  const x = thief.x;
  g.queueInput(1, 99, 100, 0);
  g.step();
  assert.equal(thief.x, x);
  for (let i = 0; i < FREEZE_TICKS; i++) g.step();
  assert.ok(!g.isFrozen(thief));
});

test('tagged thief carrying stolen loot drops it; defender can recover it', () => {
  const g = sim();
  const thief = putInBase(g, 1, 1, 40, 0);
  putInBase(g, 2, 0);
  g.interact(1);
  for (let i = 0; i < STEAL_TICKS; i++) g.step();
  assert.notEqual(thief.carry, -1);
  const def = putInBase(g, 2, 1, 60, 0);
  def.x = thief.x + 26; // touching, but outside pickup range of the drop
  g.step();
  assert.equal(thief.carry, -1);
  assert.ok(g.isFrozen(thief));
  const dropped = [...g.items.values()].find((it) => it.x === thief.x && it.y === thief.y);
  assert.ok(dropped, 'item dropped on the spot');
  // Thief is frozen and blocked from re-grabbing; the defender walks over it.
  def.x = thief.x;
  g.step(); // pick up
  g.step(); // deposit (still in own base)
  assert.equal(g.stashes.get(1)!.length, 2);
  assert.equal(thief.carry, -1);
});

test('only the base owner can tag, and only inside their own base', () => {
  const g = sim(3);
  const thief = putInBase(g, 1, 1, 40, 0);
  putInBase(g, 2, 0);
  const other = g.players.get(3)!;
  g.interact(1);
  g.step();
  other.x = thief.x + 10;
  other.y = thief.y;
  const ev = g.step();
  assert.ok(!ev.some((e) => e.kind === 'tag'));
});

test('after a rejoin the server accepts input numbering from 1 again', () => {
  const g = sim();
  const p = g.players.get(1)!;
  for (let s = 1; s <= 50; s++) g.queueInput(1, s, 0, 0);
  for (let i = 0; i < 60; i++) g.step();
  g.setDisconnected(1);
  g.resetInputs(1);
  const x0 = p.x;
  g.queueInput(1, 1, 100, 0);
  g.step();
  assert.ok(p.x > x0);
});

// ---------------------------------------------------------------- bots

import { BotSquad } from '../worker/bots';
import { STEP_PX } from '../worker/sim';
import { TICK_HZ } from '../worker/protocol';
import type { GameEvent } from '../worker/protocol';

/** Run a round the way GameRoom does (bots drive, then step; legendary waves at 60 s and 30 s). */
function botRound(seed: number, humans: number, bots: number, level: 'easy' | 'normal', secs = 180) {
  const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const order = [0, 4, 2, 6, 1, 5, 3, 7];
  const roster = Array.from({ length: humans + bots }, (_, i) => ({ id: i + 1, base: order[i] }));
  const g = new GameSim(roster, { rng });
  const squad = new BotSquad(roster.slice(humans).map((r) => r.id), level, rng);
  const events: GameEvent[] = [];
  let maxStep = 0;
  for (let left = secs * TICK_HZ; left > 0; left--) {
    const before = new Map([...g.players.values()].map((p) => [p.id, { x: p.x, y: p.y }]));
    squad.drive(g);
    const ev = g.step();
    ev.push(...squad.react(ev).map((e) => ({ kind: 'emote' as const, player: e.player, id: e.id })));
    events.push(...ev);
    if (left === 60 * TICK_HZ) g.spawnLegendaries(3);
    if (left === 30 * TICK_HZ) g.spawnLegendaries(2);
    for (const p of g.players.values()) {
      const b = before.get(p.id)!;
      maxStep = Math.max(maxStep, Math.abs(p.x - b.x), Math.abs(p.y - b.y));
    }
  }
  return { g, events, maxStep, botIds: squad.brains.map((b) => b.id) };
}

test('bots collect loot and bank it', () => {
  const { events, botIds } = botRound(7, 1, 3, 'easy', 60);
  for (const id of botIds) {
    assert.ok(events.some((e) => e.kind === 'deposit' && e.player === id), `bot ${id} never deposited`);
  }
});

test('bots steal from each other, not only from humans', () => {
  let botOnBot = 0;
  for (const seed of [1, 2, 3]) {
    const { events, botIds } = botRound(seed, 1, 3, 'easy');
    botOnBot += events.filter((e) => e.kind === 'steal' && botIds.includes(e.thief) && botIds.includes(e.victim)).length;
  }
  assert.ok(botOnBot >= 1, 'no bot-on-bot steal in three rounds');
});

test('bots move no faster than a human and emote at most once per round', () => {
  const { events, maxStep, botIds } = botRound(11, 1, 7, 'normal');
  // A tick allows at most one queued step (budget refills by 1), so never more than STEP_PX per axis.
  assert.ok(maxStep <= STEP_PX, `moved ${maxStep}px in one tick`);
  for (const id of botIds) {
    assert.ok(events.filter((e) => e.kind === 'emote' && e.player === id).length <= 1);
  }
});

test('a raiding bot is tagged by a defending human exactly like a human thief', () => {
  // Human (id 1) stands on their own stash; the bot raids it.
  const g = sim(2);
  const squad = new BotSquad([2], 'easy', () => 0);
  const brain = squad.brains[0] as unknown as { state: string; raidBase: number; stateSince: number };
  brain.state = 'raid';
  brain.raidBase = 0;
  let tagged = false;
  for (let t = 0; t < 40 * TICK_HZ && !tagged; t++) {
    squad.drive(g);
    tagged = g.step().some((e) => e.kind === 'tag' && e.defender === 1 && e.thief === 2);
  }
  assert.ok(tagged, 'bot was never tagged');
  assert.ok(g.players.get(2)!.frozenUntil > g.tick);
});

test('1 human + 7 bots: a full round costs well under the 66 ms tick budget', () => {
  const t0 = performance.now();
  botRound(5, 1, 7, 'normal');
  const perTick = (performance.now() - t0) / (180 * TICK_HZ);
  assert.ok(perTick < 2, `average ${perTick.toFixed(3)} ms per tick`);
});

// ---------------------------------------------------------------- best-of-three series

import { MatchState } from '../worker/match';

function series(ids: number[]) {
  const m = new MatchState();
  const players = ids.map((id, i) => ({ id, base: i, bot: false }));
  const play = (scores: Record<number, number>) => {
    m.startRound(players, 'easy');
    return m.endRound(Object.entries(scores).map(([id, score]) => ({ id: Number(id), score })));
  };
  return { m, play, players };
}
const pts = (m: MatchState) => Object.fromEntries(m.points);

test('series: 2-0 ends after round 2', () => {
  const { m, play } = series([1, 2, 3]);
  assert.equal(play({ 1: 10, 2: 5, 3: 2 }), false);
  assert.equal(play({ 1: 9, 2: 8, 3: 2 }), true);
  assert.deepEqual(pts(m), { 1: 2, 2: 0, 3: 0 });
  assert.deepEqual(m.winners, [1]);
  assert.equal(m.round, 2);
});

test('series: 1-1 and a three-way split both go to round 3', () => {
  const a = series([1, 2]);
  a.play({ 1: 5, 2: 3 });
  assert.equal(a.play({ 1: 3, 2: 5 }), false);
  assert.equal(a.play({ 1: 7, 2: 4 }), true);
  assert.deepEqual(a.m.winners, [1]);

  const b = series([1, 2, 3]);
  b.play({ 1: 5, 2: 3, 3: 1 });
  assert.equal(b.play({ 1: 1, 2: 5, 3: 3 }), false);
  assert.deepEqual(pts(b.m), { 1: 1, 2: 1, 3: 0 });
  assert.equal(b.play({ 1: 1, 2: 2, 3: 9 }), true);
  assert.deepEqual(pts(b.m), { 1: 1, 2: 1, 3: 1 });
  assert.deepEqual(b.m.winners.sort(), [1, 2, 3], 'three-way split after 3 rounds is a shared win');
});

test('series: a tied round gives each tied player a point; two players on 2 play round 3', () => {
  const { m, play } = series([1, 2, 3]);
  play({ 1: 6, 2: 6, 3: 1 });
  assert.deepEqual(pts(m), { 1: 1, 2: 1, 3: 0 });
  assert.equal(play({ 1: 4, 2: 4, 3: 0 }), false, '2-2 is not decided');
  assert.equal(play({ 1: 4, 2: 4, 3: 0 }), true);
  assert.deepEqual(m.winners.sort(), [1, 2]);
});

test('series: each round starts from fresh stashes; a mid-series joiner starts on 0 points', () => {
  const { m, players } = series([1, 2]);
  const g1 = m.startRound(players, 'easy');
  g1.stashes.get(0)!.push(2, 2, 2);
  m.endRound(g1.scores());
  const g2 = m.startRound([...players, { id: 9, base: 2, bot: false }], 'easy');
  assert.notEqual(g1, g2);
  for (const st of g2.stashes.values()) assert.deepEqual(st, [0, 0], 'stash reset to the starting 2 coins');
  assert.equal(m.points.get(9), 0);
  assert.equal(m.points.get(1), 1);
  assert.equal(m.round, 2);
  // Round state persists to storage and back without the GameSim.
  const back = MatchState.fromRecord(JSON.parse(JSON.stringify(m.toRecord())));
  assert.deepEqual(back.info(), m.info());
});
