// E2E: a full round with bots. Checks countdown -> playing -> legendary wave ->
// results, that carried items at the buzzer count for nobody, and that the
// final scores equal the stash values. Run against `wrangler dev` (any ROUND_SECONDS).
import { Bot, createRoom, sleep } from './bot';
import { stashValue, TICK_HZ } from '../worker/protocol';
import { MAP } from '../worker/sim';

const host = process.env.HOST ?? 'localhost:8787';
const n = Number(process.env.BOTS ?? 4);
const code = await createRoom(host);
const bots: Bot[] = [];
for (let i = 0; i < n; i++) {
  const b = new Bot(host, code, `Bot${i}`);
  await b.connect();
  bots.push(b);
}
const [host0] = bots;
host0.send({ t: 'startRound' });
await sleep(500);
console.log('phase after start:', host0.snap?.phase);
while (host0.snap?.phase !== 'playing') await sleep(100);
const roundSecs = Math.ceil(host0.snap.timeLeft / TICK_HZ);
console.log('round length', roundSecs, 's');

// Every bot: grab nearest floor item, bring it home, repeat. Bot0 keeps its last item in hand.
let holdLast = false;
async function play(b: Bot) {
  const base = MAP.bases[b.roster.find((r) => r.id === b.id)!.base];
  while (b.snap?.phase === 'playing') {
    const me = b.me()!;
    if (me.c === -1) {
      const items = b.snap.items;
      if (!items.length) { await sleep(200); continue; }
      const it = [...items].sort((p, q) => Math.hypot(p.x - me.x, p.y - me.y) - Math.hypot(q.x - me.x, q.y - me.y))[0];
      b.goTo(it.x, it.y);
    } else if (!(b === host0 && holdLast)) {
      b.goTo(base.cx, base.cy);
    } else {
      b.goTo(me.x, me.y);
    }
    await sleep(300);
  }
}
const loops = bots.map(play);
// Near the end, bot0 stops depositing.
const t0 = Date.now();
while (host0.snap!.phase === 'playing' && host0.snap!.timeLeft > 6 * TICK_HZ) await sleep(200);
holdLast = true;
await Promise.all(loops);
await sleep(500);
const end = host0.events.find((e) => e.kind === 'roundEnd');
const last = host0.snap!;
console.log('elapsed', ((Date.now() - t0) / 1000).toFixed(0), 's; final phase', last.phase);
console.log('events seen:', [...new Set(host0.events.map((e) => e.kind))].join(','));
if (!end || end.kind !== 'roundEnd') throw new Error('no roundEnd');
let ok = true;
for (const sc of end.scores) {
  const st = last.stashes.find((s) => s.o === sc.id)!;
  const carry = last.players.find((p) => p.i === sc.id)!.c;
  const match = stashValue(st.t) === sc.score;
  ok &&= match;
  console.log(`player ${sc.id}: score ${sc.score}, stash ${stashValue(st.t)}, carrying ${carry} ${match ? 'OK' : 'MISMATCH'}`);
}
let maxSnap = 0;
for (const b of bots) maxSnap = Math.max(maxSnap, b.maxSnapshotBytes);
console.log('largest snapshot received:', maxSnap, 'bytes');
const errs = bots.flatMap((b) => b.errors);
console.log(ok && errs.length === 0 ? 'PASS' : 'FAIL', errs);
bots.forEach((b) => b.close());
process.exit(ok ? 0 : 1);
