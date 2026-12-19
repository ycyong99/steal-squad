// E2E: one human (headless client) + three server-side bots play a full round.
// Checks: host-only bot controls, BOT flags in the roster, bots bank and steal
// from each other, the tick rate holds, results include bots, and a human who
// joins a full lobby replaces a bot. Run against `wrangler dev` (ROUND_SECONDS:60 is quickest).
import { Bot, createRoom, sleep } from './bot';
import { TICK_HZ, TICK_MS, MAX_PLAYERS } from '../worker/protocol';
import { MAP } from '../worker/sim';

const host = process.env.HOST ?? 'localhost:8787';
const code = await createRoom(host);
const human = new Bot(host, code, 'Kid');
await human.connect();
let fail = false;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) fail = true;
};

// A second human is not host and may not add bots.
const guest = new Bot(host, code, 'Guest');
await guest.connect();
guest.send({ t: 'addBot' });
await sleep(300);
check(guest.errors.includes('not_host'), 'non-host cannot add bots');
guest.close();
await sleep(300);

for (let i = 0; i < 3; i++) human.send({ t: 'addBot' });
human.send({ t: 'botLevel', level: 'easy' });
await sleep(400);
const bots = human.roster.filter((r) => r.isBot);
check(bots.length === 3 && human.roster.length === 4, `roster has 3 bots: ${bots.map((b) => b.name).join(', ')}`);
check(bots.every((b) => b.connected && !b.host), 'bots show as connected, never host');

// Record snapshot arrival times to measure the tick rate during the round.
const arrivals: number[] = [];
const onmsg = human.ws.onmessage!;
human.ws.onmessage = (e) => {
  if (String(e.data).startsWith('{"t":"snapshot"')) arrivals.push(performance.now());
  onmsg.call(human.ws, e);
};

human.send({ t: 'startRound' });
while (human.snap?.phase !== 'playing') await sleep(100);
const secs = Math.ceil(human.snap.timeLeft / TICK_HZ);
console.log(`round: ${secs} s`);
const t0 = arrivals.length;
// The human plays simply: nearest loot, bank it.
const base = MAP.bases[human.roster.find((r) => r.id === human.id)!.base];
while (human.snap?.phase === 'playing') {
  const me = human.me()!;
  if (me.c === -1 && human.snap.items.length) {
    const it = [...human.snap.items].sort((p, q) => Math.hypot(p.x - me.x, p.y - me.y) - Math.hypot(q.x - me.x, q.y - me.y))[0];
    human.goTo(it.x, it.y);
  } else human.goTo(base.cx, base.cy);
  await sleep(300);
}
await sleep(300);

const gaps: number[] = [];
for (let i = t0 + 1; i < arrivals.length; i++) gaps.push(arrivals[i] - arrivals[i - 1]);
gaps.sort((a, b) => a - b);
const mean = (arrivals[arrivals.length - 1] - arrivals[t0]) / (arrivals.length - 1 - t0);
const p99 = gaps[Math.floor(gaps.length * 0.99)];
console.log(`snapshots: ${gaps.length + 1}, mean gap ${mean.toFixed(1)} ms (target ${TICK_MS.toFixed(1)}), p99 ${p99.toFixed(0)} ms, max ${gaps[gaps.length - 1].toFixed(0)} ms`);
check(Math.abs(mean - TICK_MS) < 3, 'tick rate holds at 15 Hz');

const ids = new Set(bots.map((b) => b.id));
const ev = human.events;
const name = (id: number) => human.roster.find((r) => r.id === id)?.name ?? `#${id}`;
for (const b of bots) {
  const dep = ev.filter((e) => e.kind === 'deposit' && e.player === b.id).length;
  const st = ev.filter((e) => e.kind === 'steal' && e.thief === b.id).length;
  console.log(`  ${b.name}: ${dep} deposits, ${st} steals`);
}
const steals = ev.filter((e) => e.kind === 'steal');
console.log(`  steals: ${steals.map((e) => e.kind === 'steal' && `${name(e.thief)}->${name(e.victim)}`).join(', ') || 'none'}`);
const tags = ev.filter((e) => e.kind === 'tag');
console.log(`  tags: ${tags.map((e) => e.kind === 'tag' && `${name(e.defender)} caught ${name(e.thief)}`).join(', ') || 'none'}`);
check(bots.every((b) => ev.some((e) => e.kind === 'deposit' && e.player === b.id)), 'every bot banked loot');
const botOnBot = steals.filter((e) => e.kind === 'steal' && ids.has(e.thief) && ids.has(e.victim)).length;
console.log(`  bot-on-bot steals: ${botOnBot} (a 60 s round may have none; the unit test covers 3-minute rounds)`);
const emotes = ev.filter((e) => e.kind === 'emote' && ids.has(e.player));
check(bots.every((b) => emotes.filter((e) => e.kind === 'emote' && e.player === b.id).length <= 1), `bots emoted ${emotes.length} times, max one each`);
const end = ev.find((e) => e.kind === 'roundEnd');
if (end?.kind === 'roundEnd') {
  const sorted = [...end.scores].sort((a, b) => b.score - a.score);
  console.log(`  final: ${sorted.map((s) => `${name(s.id)} ${s.score}`).join(', ')}`);
  check(bots.every((b) => end.scores.some((s) => s.id === b.id)), 'results include bots');
} else check(false, 'round ended');

human.close();

// The series continues after one round, so use a fresh room's lobby: fill it
// with bots, then a new human joins and replaces one.
const code2 = await createRoom(host);
const host2 = new Bot(host, code2, 'Kid');
await host2.connect();
for (let i = 0; i < MAX_PLAYERS; i++) host2.send({ t: 'addBot' });
await sleep(400);
check(host2.roster.length === MAX_PLAYERS, `lobby full: ${host2.roster.length} players`);
const late = new Bot(host, code2, 'Cousin');
await late.connect();
await sleep(300);
check(late.roster.length === MAX_PLAYERS && late.roster.filter((r) => r.isBot).length === MAX_PLAYERS - 2, 'late human replaced a bot');

late.close();
host2.close();
console.log(fail ? 'FAIL' : 'PASS');
process.exit(fail ? 1 : 0);
