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
