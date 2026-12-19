// E2E: a full best-of-three series. Run against `wrangler dev --var ROUND_SECONDS:10`.
// Checks: intermission with READY (all ready -> next round at once; nobody ready -> 20 s),
// a mid-series joiner spectates then plays from 0 points, stashes reset every round,
// series tally matches the round results, series end, host-only NEW MATCH back to the lobby.
import { Bot, createRoom, sleep } from './bot';
import { INTERMISSION_SECONDS, SERIES_ROUNDS, SERIES_WIN_POINTS, TICK_HZ, type Score } from '../worker/protocol';
import { MAP } from '../worker/sim';

const host = process.env.HOST ?? 'localhost:8787';
let fail = false;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) fail = true;
};
const until = async (cond: () => boolean, ms = 60000) => {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error('timeout');
    await sleep(50);
  }
};

const code = await createRoom(host);
const ana = new Bot(host, code, 'Ana');
await ana.connect();
const ben = new Bot(host, code, 'Ben');
await ben.connect();
// BOTS=0: idle humans tie every round, which forces round 3 (ties give each tied player a point).
for (let i = 0; i < Number(process.env.BOTS ?? 2); i++) ana.send({ t: 'addBot' });
await sleep(300);
ana.send({ t: 'startRound' });

// Independent tally from the roundEnd events.
const expected = new Map<number, number>();
const top = (sc: Score[]) => {
  const m = Math.max(...sc.map((s) => s.score));
  return sc.filter((s) => s.score === m).map((s) => s.id);
};
let cat: Bot | null = null;
let seen = 0;
for (let round = 1; round <= SERIES_ROUNDS; round++) {
  await until(() => ana.snap?.phase === 'countdown' && ana.match?.round === round);
  const s = ana.snap!;
  const fresh = s.stashes.every((st) => st.t.length === 2 && st.t.every((t) => t === 0));
  const atSpawn = s.players.every((p) => {
    const b = MAP.bases[ana.roster.find((r) => r.id === p.i)!.base];
    return p.x === b.cx && p.y === b.cy && p.c === -1;
  });
  check(fresh && atSpawn, `round ${round}: stashes reset to 2 coins, everyone at spawn, hands empty`);
  if (round === 2 && cat) {
    check(s.players.some((p) => p.i === cat!.id), 'mid-series joiner plays from round 2');
    check(ana.match!.points.find((p) => p.id === cat!.id)?.score === 0, 'mid-series joiner starts on 0 series points');
  }
  await until(() => ana.snap?.phase === 'playing');
  if (round === 1) {
    cat = new Bot(host, code, 'Cat');
    await cat.connect();
    await sleep(300);
    const me = cat.roster.find((r) => r.id === cat!.id)!;
    check(me.spectating && !cat.snap!.players.some((p) => p.i === cat!.id), 'joiner during round 1 spectates');
  }
  await until(() => ana.events.filter((e) => e.kind === 'roundEnd').length > seen);
  const end = ana.events.filter((e) => e.kind === 'roundEnd')[seen++];
  if (end.kind !== 'roundEnd') throw new Error();
  for (const id of top(end.scores)) expected.set(id, (expected.get(id) ?? 0) + 1);
  for (const sc of end.scores) if (!expected.has(sc.id)) expected.set(sc.id, 0);
  await until(() => ana.snap?.phase === 'intermission' || ana.snap?.phase === 'seriesEnd');
  await sleep(200);
  const pts = Object.fromEntries(ana.match!.points.map((p) => [p.id, p.score]));
  const exp = Object.fromEntries(expected);
  console.log(`  round ${round}: stash ${end.scores.map((s) => `${s.id}:${s.score}`).join(' ')} -> series ${JSON.stringify(pts)}`);
  check(JSON.stringify(pts) === JSON.stringify(exp), `round ${round}: series tally matches round results`);
  const leaders = [...expected].filter(([, v]) => v === Math.max(...expected.values()));
  const shouldEnd = round === SERIES_ROUNDS || (leaders.length === 1 && leaders[0][1] >= SERIES_WIN_POINTS);
  check((ana.snap!.phase === 'seriesEnd') === shouldEnd, `round ${round}: ${shouldEnd ? 'series over' : 'intermission'}`);
  if (shouldEnd) break;

  const left = Math.round(ana.snap!.timeLeft / TICK_HZ);
  check(Math.abs(left - INTERMISSION_SECONDS) <= 1, `intermission timer starts at ${left} s`);
  const t0 = Date.now();
  if (round === 1) {
    for (const b of [ana, ben, cat!]) b.send({ t: 'ready' });
    await until(() => ana.snap?.phase === 'countdown');
    check(Date.now() - t0 < 2000, `all ready: next round after ${Date.now() - t0} ms`);
  } else {
    ana.send({ t: 'ready' }); // only one of three humans
    await until(() => ana.snap?.phase === 'countdown', 30000);
    const secs = (Date.now() - t0) / 1000;
    check(Math.abs(secs - INTERMISSION_SECONDS) < 1.5, `not all ready: auto-advance after ${secs.toFixed(1)} s`);
  }
}

const m = ana.match!;
const best = Math.max(...m.points.map((p) => p.score));
check(
  JSON.stringify([...m.winners].sort()) === JSON.stringify(m.points.filter((p) => p.score === best).map((p) => p.id).sort()),
  `series winner(s): ${m.winners.map((id) => ana.roster.find((r) => r.id === id)?.name).join(' & ')}`,
);
ben.send({ t: 'newMatch' });
await sleep(300);
check(ben.errors.includes('not_host') && ana.snap!.phase === 'seriesEnd', 'only the host can start a new match');
ana.send({ t: 'newMatch' });
await until(() => ana.snap?.phase === 'lobby');
check(ana.match!.round === 0 && ana.roster.every((r) => !r.spectating), 'NEW MATCH returns everyone to the lobby');

for (const b of [ana, ben, cat!]) b.close();
console.log(fail ? 'FAIL' : 'PASS');
process.exit(fail ? 1 : 0);
