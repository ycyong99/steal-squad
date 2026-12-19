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
