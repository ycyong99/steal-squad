// E2E: two bots; bot A fetches the nearest floor item and deposits it.
import { Bot, createRoom, sleep } from './bot';
import { stashValue } from '../worker/protocol';
import { MAP } from '../worker/sim';

const host = process.env.HOST ?? 'localhost:8787';
const code = await createRoom(host);
const a = new Bot(host, code, 'BotA');
const b = new Bot(host, code, 'BotB');
await a.connect();
await b.connect();
a.send({ t: 'startRound' });
await sleep(4000);
const score = () => stashValue(a.snap!.stashes.find((s) => s.o === a.id)!.t);
console.log('phase', a.snap?.phase, 'start score', score(), 'items on floor', a.snap?.items.length);
const me = a.me()!;
const item = [...a.snap!.items].sort((p, q) => Math.hypot(p.x - me.x, p.y - me.y) - Math.hypot(q.x - me.x, q.y - me.y))[0];
a.goTo(item.x, item.y);
for (let i = 0; i < 200 && a.me()!.c === -1; i++) await sleep(100);
console.log('carrying tier', a.me()!.c, 'B sees A carrying', b.snap!.players.find((p) => p.i === a.id)!.c);
const base = MAP.bases[a.roster.find((r) => r.id === a.id)!.base];
a.goTo(base.cx, base.cy);
for (let i = 0; i < 200 && a.me()!.c !== -1; i++) await sleep(100);
await sleep(300);
console.log('after deposit score', score(), 'events', a.events.map((e) => e.kind).join(','));
a.close();
b.close();
process.exit(0);
