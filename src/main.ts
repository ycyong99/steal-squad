// Entry point and screen routing: menu -> lobby -> game -> scoreboard.

import './style.css';
import {
  BLACKOUT_SECONDS,
  CODE_RE,
  SERIES_ROUNDS,
  TICK_HZ,
  type BotLevel,
  type GameEvent,
  type MatchInfo,
  type RosterEntry,
  type ServerMsg,
  type Snapshot,
} from '../worker/protocol';
import { sfx } from './audio';
import { music } from './music';
import { GAME_TITLE, ITEM_NAMES } from './config';
import { ClientGame } from './game';
import { Input } from './input';
import { Net, createRoom } from './net';
import { Renderer } from './render';
import { Hud, h, renderLobby, renderMenu, renderMessage } from './ui';

const root = document.getElementById('app')!;
document.title = GAME_TITLE;

interface Session {
  code: string;
  net: Net;
  myId: number;
  roster: RosterEntry[];
  botLevel: BotLevel;
  snap: Snapshot | null;
  notice: string;
  play: PlayScreen | null;
  match: MatchInfo;
}

const NO_MATCH: MatchInfo = { round: 0, of: SERIES_ROUNDS, points: [], last: null, ready: [], winners: [] };

/** Everything that exists only while the game screen is showing. */
interface PlayScreen {
  game: ClientGame;
  input: Input;
  renderer: Renderer;
  hud: Hud;
  raf: number;
}

let session: Session | null = null;

function presetCode(): string | null {
  const q = new URLSearchParams(location.search).get('r')?.toUpperCase() ?? '';
  return CODE_RE.test(q) ? q : null;
}

function showMenu(notice = ''): void {
  if (session) closePlay(session);
  session?.net.close();
  session = null;
  renderMenu(
    root,
    {
      onCreate: async (name) => {
        renderMessage(root, 'Creating room…');
        try {
          const code = await createRoom();
          join(name, code);
        } catch {
          showMenu('Could not create a room. Check your connection.');
        }
      },
      onJoin: (name, code) => join(name, code),
    },
    presetCode(),
    notice,
  );
}

function join(name: string, code: string): void {
  history.replaceState(null, '', `/?r=${code}`);
  renderMessage(root, `Joining ${code}…`);
  const s: Session = { code, myId: -1, roster: [], botLevel: 'easy', snap: null, notice: '', play: null, match: NO_MATCH, net: null as unknown as Net };
  s.net = new Net(code, name, (m) => onMessage(s, m), (st) => {
    if (session !== s) return;
    if (st === 'closed') {
      history.replaceState(null, '', '/');
      showMenu('Disconnected. You may have joined from another tab.');
      return;
    }
    if (st === 'reconnecting') {
      s.notice = 'Connection lost — reconnecting…';
      render();
    }
  });
  session = s;
  s.net.connect();
}

function onMessage(s: Session, m: ServerMsg): void {
  if (session !== s) return;
  switch (m.t) {
    case 'joined':
      if (s.myId !== m.playerId) closePlay(s);
      s.myId = m.playerId;
      s.roster = m.roster;
      s.botLevel = m.botLevel;
      s.snap = m.snapshot;
      s.match = m.match;
      s.notice = '';
      render();
      if (s.play) {
        s.play.game.resetPrediction();
        s.play.game.onSnapshot(m.snapshot);
      }
      break;
    case 'roster':
      s.roster = m.roster;
      s.botLevel = m.botLevel;
      render();
      break;
    case 'snapshot':
      if (s.snap?.phase !== m.phase) {
        s.snap = m;
        render();
      }
      if (m.phase === 'countdown' && s.snap && Math.ceil(m.timeLeft / TICK_HZ) !== Math.ceil(s.snap.timeLeft / TICK_HZ)) {
        sfx.play('beep');
      }
      // Lights out (client-side effect): announce once when the round crosses the 30 s mark.
      if (m.phase === 'playing' && m.timeLeft <= BLACKOUT_SECONDS * TICK_HZ && !(s.snap?.phase === 'playing' && s.snap.timeLeft <= BLACKOUT_SECONDS * TICK_HZ)) {
        s.play?.hud.showLightsOut();
        s.play?.renderer.shake(8);
        sfx.play('lightsOut');
      }
      s.snap = m;
      if (m.phase === 'playing') music.sync(m.timeLeft / TICK_HZ);
      s.play?.game.onSnapshot(m);
      s.play?.hud.update(m, s.roster, s.myId);
      if (m.phase === 'intermission') s.play?.hud.setIntermissionTime(Math.ceil(m.timeLeft / TICK_HZ));
      break;
    case 'match':
      s.match = m.match;
      render();
      break;
    case 'event':
      onEvent(s, m.ev);
      break;
    case 'error':
      if (['no_room', 'room_full', 'in_progress', 'bad_name'].includes(m.code)) {
        history.replaceState(null, '', '/');
        showMenu(m.message);
      } else {
        s.notice = m.message;
        render();
      }
      break;
  }
}

function render(): void {
  const s = session;
  if (!s || s.myId < 0) return;
  const phase = s.snap?.phase ?? 'lobby';
  const leave = () => {
    history.replaceState(null, '', '/');
    showMenu();
  };
  if (phase !== 'lobby') {
    if (!s.play) openPlay(s);
    const hud = s.play!.hud;
    hud.setRound(s.match.round, s.match.of);
    const me = s.roster.find((r) => r.id === s.myId);
    hud.setSpectating((phase === 'countdown' || phase === 'playing') && (me?.spectating ?? false));
    if (phase === 'intermission') {
      hud.showIntermission(s.match, s.roster, s.myId, { onReady: () => s.net.send({ t: 'ready' }), onLeave: leave });
      if (s.snap) hud.setIntermissionTime(Math.ceil(s.snap.timeLeft / TICK_HZ));
    } else if (phase === 'seriesEnd') {
      hud.showSeriesEnd(s.match, s.roster, s.myId, { onNewMatch: () => s.net.send({ t: 'newMatch' }), onLeave: leave });
    } else hud.hideResults();
    return;
  }
  closePlay(s);
  renderLobby(root, s.code, s.roster, s.myId, s.botLevel, {
    onStart: () => s.net.send({ t: 'startRound' }),
    onAddBot: () => s.net.send({ t: 'addBot' }),
    onRemoveBot: () => s.net.send({ t: 'removeBot' }),
    onBotLevel: (level) => s.net.send({ t: 'botLevel', level }),
    onLeave: leave,
  }, s.notice);
}

function onEvent(s: Session, ev: GameEvent): void {
  const play = s.play;
  const hud = play?.hud;
  const me = s.myId;
  const shake = (n: number) => play?.renderer.shake(n);
  switch (ev.kind) {
    case 'roundStart':
      hud?.showBanner('GO!', 'go', 900);
      sfx.play('go');
      break;
    case 'pickup':
      if (ev.player === me) sfx.play('pickup');
      break;
    case 'deposit':
      // Feedback for everyone, strongest for the player involved.
      sfx.play('deposit', ev.player === me ? 1 : 0.35);
      if (ev.player === me) shake(4);
      break;
    case 'steal':
      sfx.play('steal', ev.thief === me || ev.victim === me ? 1 : 0.35);
      if (ev.thief === me) shake(6);
      if (ev.victim === me) {
        shake(12);
        hud?.showBanner(`${nameOf(s, ev.thief)} stole your ${ITEM_NAMES[ev.tier]}!`, 'alert', 1600);
      }
      break;
    case 'tag':
      sfx.play('tag', ev.thief === me || ev.defender === me ? 1 : 0.35);
      if (ev.thief === me) shake(14);
      if (ev.defender === me) {
        shake(8);
        hud?.showBanner(`Caught ${nameOf(s, ev.thief)}!`, 'go-small', 1200);
      }
      break;
    case 'lastItems':
      hud?.showLastItems();
      shake(10);
      break;
    case 'legendarySpawn':
      sfx.play('legendary');
      if (!hud?.flashing) hud?.showBanner(`${ev.count} more ${ITEM_NAMES[2]}s!`, 'legend', 2500);
      break;
    case 'emote':
      play?.renderer.addEmote(ev.player, ev.id);
      sfx.play('emote', ev.player === me ? 1 : 0.5);
      break;
    case 'roundEnd':
      music.roundEnd(); // fade out, then the sting
      break;
  }
}

function nameOf(s: Session, id: number): string {
  return s.roster.find((r) => r.id === id)?.name ?? 'Someone';
}

function openPlay(s: Session): void {
  root.replaceChildren();
  const touch = navigator.maxTouchPoints > 0 || 'ontouchstart' in window;
  const wrap = h('div', { class: touch ? 'play touch' : 'play' });
  const hud = h('div', { class: 'hud' });
  const touchLayer = h('div', { class: 'touch-layer' });
  root.append(wrap);
  const input = new Input();
  const renderer = new Renderer(wrap);
  wrap.append(touchLayer, hud);
  input.attachTouch(touchLayer);
  const game = new ClientGame(s.myId, input, (msg) => s.net.send(msg));
  const play: PlayScreen = { game, input, renderer, hud: new Hud(hud), raf: 0 };
  s.play = play;
  play.hud.actionBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    sfx.unlock();
    input.pressInteract();
  });
  play.hud.emoteBar.addEventListener('pointerdown', (e) => {
    const id = Number((e.target as HTMLElement).closest('button')?.dataset.id);
    if (!Number.isInteger(id)) return;
    e.preventDefault();
    sfx.unlock();
    s.net.send({ t: 'emote', id });
  });
  play.hud.setMuted(sfx.muted);
  play.hud.muteBtn.addEventListener('click', () => {
    sfx.unlock();
    sfx.setMuted(!sfx.muted);
    play.hud.setMuted(sfx.muted);
  });
  // Audio may only start after a gesture: the thumbstick or a key counts too.
  wrap.addEventListener('pointerdown', () => sfx.unlock());
  window.addEventListener('keydown', () => sfx.unlock(), { once: true });
  if (s.snap) {
    game.onSnapshot(s.snap);
    play.hud.update(s.snap, s.roster, s.myId);
  }
  game.start();
  music.preload();
  if (import.meta.env.DEV) {
    // Test hook for automated browser checks (dev builds only).
    (window as unknown as Record<string, unknown>).__dbg = (id?: number) => {
      const now = performance.now();
      if (id === undefined) {
        const me = game.me();
        return { pred: game.myRenderPos(now, 0), server: me && { x: me.x, y: me.y, f: me.f, c: me.c }, phase: game.latest?.phase, timeLeft: (game.latest?.timeLeft ?? 0) / TICK_HZ };
      }
      if (id === -1) return music.debug();
      return game.interpolated(now).find((p) => p.id === id);
    };
  }
  const frame = () => {
    if (s.play !== play) return;
    renderer.draw(game, s.roster);
    const myBase = s.roster.find((r) => r.id === s.myId)?.base ?? -1;
    play.hud.setAction(game.action(myBase), game.me()?.s ?? 0);
    play.raf = requestAnimationFrame(frame);
  };
  play.raf = requestAnimationFrame(frame);
}

function closePlay(s: Session): void {
  const p = s.play;
  if (!p) return;
  s.play = null;
  cancelAnimationFrame(p.raf);
  music.reset();
  p.game.stop();
  p.input.dispose();
  p.renderer.dispose();
}

// Audio may only start inside a user gesture. Any tap, click or key on the page counts
// (pointerup/touchend/click are what mobile browsers accept; pointerdown is not enough on touch).
for (const ev of ['pointerup', 'touchend', 'click', 'keydown']) {
  document.addEventListener(ev, () => sfx.unlock(), { capture: true, passive: true });
}

showMenu();
