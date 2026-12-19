// E2E: bot A walks into B's base and steals; B then tags A before A escapes.
import { Bot, createRoom, sleep } from './bot';
import { MAP } from '../worker/sim';
import { PF } from '../worker/protocol';

const host = process.env.HOST ?? 'localhost:8787';
const code = await createRoom(host);
const a = new Bot(host, code, 'Thief');
const b = new Bot(host, code, 'Guard');
await a.connect();
await b.connect();
a.send({ t: 'startRound' });
await sleep(4000);
const bBase = MAP.bases[b.roster.find((r) => r.id === b.id)!.base];
const aBase = MAP.bases[a.roster.find((r) => r.id === a.id)!.base];
async function walk(bot: Bot, x: number, y: number) {
  bot.goTo(x, y);
  for (let i = 0; i < 400; i++) {
    const m = bot.me()!;
    if (Math.hypot(m.x - x, m.y - y) < 10) return;
    await sleep(100);
  }
  throw new Error('walk timed out');
}
const t0 = Date.now();
for (let tries = 0; tries < 4; tries++) {
  await walk(a, bBase.cx + 40, bBase.cy);
  if (a.me()!.c === -1) break;
  // Picked up floor loot on the way: bank it first so our hands are empty.
  await walk(a, aBase.cx, aBase.cy);
}
console.log('A reached B base empty-handed in', ((Date.now() - t0) / 1000).toFixed(1), 's');
a.wantInteract = true;
await sleep(400);
console.log('A stealing flag', !!(a.me()!.f & PF.Stealing), 'progress', a.me()!.s);
await sleep(1600);
console.log('A carrying', a.me()!.c, 'steal event', a.events.some((e) => e.kind === 'steal'));
const stashLenBefore = b.snap!.stashes.find((s) => s.o === b.id)!.t.length;
b.goTo(a.me()!.x, a.me()!.y);
for (let i = 0; i < 50 && !b.events.some((e) => e.kind === 'tag'); i++) await sleep(100);
await sleep(200);
const am = a.me()!;
console.log('tag event', b.events.some((e) => e.kind === 'tag'), 'A frozen', !!(am.f & PF.Frozen), 'A carrying', am.c);
await sleep(1500);
console.log('B stash length before/after recovery', stashLenBefore, b.snap!.stashes.find((s) => s.o === b.id)!.t.length);
a.close();
b.close();
process.exit(0);
