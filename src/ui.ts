// Plain-DOM menus and HUD. The only free-text input anywhere is the display name.

import {
  CODE_ALPHABET,
  CODE_LENGTH,
  BOT_LEVELS,
  EMOTES,
  MAX_PLAYERS,
  MIN_PLAYERS,
  NAME_MAX,
  TICK_HZ,
  TIER_VALUE,
  stashValue,
  SERIES_WIN_POINTS,
  type BotLevel,
  type MatchInfo,
  type RosterEntry,
  type Score,
  type Snapshot,
} from '../worker/protocol';
import { GAME_TITLE, HOW_TO_PLAY, ITEM_NAMES, LAST_ITEMS_TEXT, LIGHTS_OUT_SUB, LIGHTS_OUT_TEXT, PLAYER_COLOURS } from './config';
import { settings } from './settings';

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else el.setAttribute(k, v);
  }
  for (const c of children) el.append(c);
  return el;
}

const NAME_KEY = 'steal-squad:name';
const HOWTO_KEY = 'steal-squad:howto-closed';

/**
 * Short rules card. On the menu it is open on a first visit and remembers if
 * the player closes it; in the lobby it is always open (players are waiting).
 */
function howToPlay(alwaysOpen: boolean): HTMLDetailsElement {
  const d = h(
    'details',
    { class: 'howto' },
    h('summary', {}, 'How to play'),
    h('ul', {}, ...HOW_TO_PLAY.map(([icon, text]) => h('li', {}, h('span', { class: 'ico' }, icon), h('span', {}, text)))),
  );
  d.open = alwaysOpen || localStorage.getItem(HOWTO_KEY) !== '1';
  if (!alwaysOpen) d.addEventListener('toggle', () => localStorage.setItem(HOWTO_KEY, d.open ? '0' : '1'));
  return d;
}

/** Device settings (stored in localStorage). Shown on the menu and in the lobby. */
function settingsCard(): HTMLDetailsElement {
  const box = h('input', { type: 'checkbox' });
  box.checked = settings.reducedDarkness;
  box.onchange = () => settings.setReducedDarkness(box.checked);
  return h(
    'details',
    { class: 'howto settings' },
    h('summary', {}, 'Settings'),
    h(
      'label',
      { class: 'toggle' },
      box,
      h('span', {}, h('b', {}, 'Softer lights-out'), h('br'), 'The last 30 s stay about 40% bright instead of nearly black.'),
    ),
  );
}

export interface MenuCallbacks {
  onCreate(name: string): void;
  onJoin(name: string, code: string): void;
}

/** Main menu: name entry, then Create or Join (code typed on an on-screen letter pad). */
export function renderMenu(root: HTMLElement, cb: MenuCallbacks, presetCode: string | null, notice = ''): void {
  root.replaceChildren();
  const nameInput = h('input', {
    class: 'name-input',
    type: 'text',
    maxlength: String(NAME_MAX),
    placeholder: 'Your name',
    autocomplete: 'off',
    autocapitalize: 'words',
    spellcheck: 'false',
    enterkeyhint: 'done',
  });
  nameInput.value = localStorage.getItem(NAME_KEY) ?? '';
  const err = h('div', { class: 'notice' }, notice);

  const getName = (): string | null => {
    const v = nameInput.value.trim();
    if (!v) {
      err.textContent = 'Type your name first.';
      nameInput.focus();
      return null;
    }
    localStorage.setItem(NAME_KEY, v);
    return v;
  };

  // ---- code pad (no keyboard, letters from the room-code alphabet only)
  let code = presetCode ?? '';
  const slots = h('div', { class: 'code-slots' });
  const drawSlots = () => {
    slots.replaceChildren(
      ...Array.from({ length: CODE_LENGTH }, (_, i) => h('span', { class: 'slot' }, code[i] ?? '')),
    );
    joinBtn.disabled = code.length !== CODE_LENGTH;
  };
  const pad = h('div', { class: 'pad' });
  for (const ch of CODE_ALPHABET) {
    const b = h('button', { class: 'key', type: 'button' }, ch);
    b.onclick = () => {
      if (code.length < CODE_LENGTH) code += ch;
      drawSlots();
    };
    pad.append(b);
  }
  const back = h('button', { class: 'key wide', type: 'button' }, '⌫');
  back.onclick = () => {
    code = code.slice(0, -1);
    drawSlots();
  };
  pad.append(back);

  const joinBtn = h('button', { class: 'btn primary', type: 'button' }, 'Join room');
  joinBtn.onclick = () => {
    const n = getName();
    if (n && code.length === CODE_LENGTH) cb.onJoin(n, code);
  };
  const createBtn = h('button', { class: 'btn', type: 'button' }, 'Create new room');
  createBtn.onclick = () => {
    const n = getName();
    if (n) cb.onCreate(n);
  };
  drawSlots();

  root.append(
    h(
      'div',
      { class: 'screen menu' },
      h('h1', { class: 'logo' }, ...logoLines(GAME_TITLE)),
      howToPlay(false),
      h('label', { class: 'label' }, 'Your name'),
      nameInput,
      err,
      h('div', { class: 'card' }, h('div', { class: 'label' }, 'Room code'), slots, pad, joinBtn),
      h('div', { class: 'or' }, 'or'),
      createBtn,
      settingsCard(),
    ),
  );
}

/** Split the title over two lines at the middle space, if any. */
function logoLines(title: string): (string | Node)[] {
  const words = title.toUpperCase().split(' ');
  if (words.length < 2) return [words[0]];
  const mid = Math.ceil(words.length / 2);
  return [words.slice(0, mid).join(' '), h('br'), words.slice(mid).join(' ')];
}

export interface LobbyCallbacks {
  onStart(): void;
  onLeave(): void;
  onAddBot(): void;
  onRemoveBot(): void;
  onBotLevel(level: BotLevel): void;
}

export function renderLobby(
  root: HTMLElement,
  code: string,
  roster: RosterEntry[],
  myId: number,
  botLevel: BotLevel,
  cb: LobbyCallbacks,
  notice = '',
): void {
  root.replaceChildren();
  const me = roster.find((p) => p.id === myId);
  const connected = roster.filter((p) => p.connected);
  const bots = roster.filter((p) => p.isBot);
  const list = h('ul', { class: 'roster' });
  for (const p of roster) {
    list.append(
      h(
        'li',
        { class: p.connected ? '' : 'away' },
        h('span', { class: 'dot', style: `background:${PLAYER_COLOURS[p.base % PLAYER_COLOURS.length]}` }),
        h('span', { class: 'pname' }, p.name + (p.id === myId ? ' (you)' : '')),
        p.isBot ? h('span', { class: 'bot-tag' }, 'BOT') : '',
        p.host ? h('span', { class: 'crown', title: 'Host' }, '👑') : '',
      ),
    );
  }
  const link = `${location.origin}/?r=${code}`;
  const share = h('button', { class: 'btn small', type: 'button' }, 'Share link');
  share.onclick = async () => {
    try {
      if (navigator.share) await navigator.share({ title: GAME_TITLE, text: `Join my ${GAME_TITLE} room: ${code}`, url: link });
      else {
        await navigator.clipboard.writeText(link);
        share.textContent = 'Link copied!';
      }
    } catch {
      /* user cancelled */
    }
  };
  const leave = h('button', { class: 'btn small ghost', type: 'button' }, 'Leave');
  leave.onclick = cb.onLeave;

  // Bots: the host adds or removes them and sets how good they are. Others just see the setting.
  const levelName = (l: BotLevel) => (l === 'easy' ? 'Easy' : 'Normal');
  let botRow: HTMLElement;
  if (me?.host) {
    const add = h('button', { class: 'btn small', type: 'button' }, '+ Add bot');
    add.disabled = roster.length >= MAX_PLAYERS;
    add.onclick = cb.onAddBot;
    const remove = h('button', { class: 'btn small ghost', type: 'button' }, '− Bot');
    remove.disabled = bots.length === 0;
    remove.onclick = cb.onRemoveBot;
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Bot skill' });
    for (const l of BOT_LEVELS) {
      const b = h('button', { class: l === botLevel ? 'on' : '', type: 'button', 'aria-pressed': String(l === botLevel) }, levelName(l));
      b.onclick = () => cb.onBotLevel(l);
      seg.append(b);
    }
    botRow = h('div', { class: 'bot-row' }, add, remove, seg);
  } else {
    botRow = bots.length ? h('div', { class: 'hint' }, `Bots: ${levelName(botLevel)}`) : h('span');
  }

  let action: HTMLElement;
  if (me?.host) {
    const start = h('button', { class: 'btn primary big', type: 'button' }, 'Start match');
    start.disabled = connected.length < MIN_PLAYERS;
    start.onclick = cb.onStart;
    action = h(
      'div',
      {},
      start,
      connected.length < MIN_PLAYERS ? h('div', { class: 'hint' }, `Need at least ${MIN_PLAYERS} players — add a bot`) : '',
    );
  } else {
    action = h('div', { class: 'hint' }, 'Waiting for the host to start…');
  }

  root.append(
    h(
      'div',
      { class: 'screen lobby' },
      h('div', { class: 'label' }, 'Room code'),
      h('div', { class: 'bigcode' }, code),
      h('div', { class: 'row' }, share, leave),
      h('div', { class: 'label' }, `Players (${roster.length}/${MAX_PLAYERS})`),
      list,
      botRow,
      h('div', { class: 'notice' }, notice),
      action,
      howToPlay(true),
      settingsCard(),
    ),
  );
}

export function renderMessage(root: HTMLElement, text: string): void {
  root.replaceChildren(h('div', { class: 'screen center' }, h('div', { class: 'hint' }, text)));
}

// ---------------------------------------------------------------- in-game HUD

/** Live scoreboard and other overlays drawn as DOM on top of the canvas. */
export class Hud {
  private board = h('div', { class: 'scoreboard' });
  private lastBoardKey = '';
  private hint = h('div', { class: 'hint-bar' });
  private lastAction: string | null = '';
  private timer = h('div', { class: 'timer hidden' });
  private countdown = h('div', { class: 'countdown' });
  private banner = h('div', { class: 'banner' });
  private bannerTimer = 0;
  private results = h('div', { class: 'results hidden' });
  private roundTag = h('div', { class: 'round-tag' });
  private spectate = h('div', { class: 'spectate hidden' }, 'You join at the start of the next round');
  private lastTimerText = '';

  private flashText = h('div', { class: 'flash-text' });
  private flashSub = h('div', { class: 'flash-sub' });
  private flash = h('div', { class: 'flash' }, this.flashText, this.flashSub);
  private flashUntil = 0;
  private flashTimer = 0;
  readonly emoteBar = h('div', { class: 'emotes' });
  readonly muteBtn = h('button', { class: 'mute', type: 'button', 'aria-label': 'Sound on/off' });

  constructor(readonly root: HTMLElement) {
    for (let i = 0; i < EMOTES.length; i++) {
      this.emoteBar.append(h('button', { class: 'emote', type: 'button', 'data-id': String(i) }, EMOTES[i]));
    }
    root.append(
      this.timer,
      this.roundTag,
      this.spectate,
      this.muteBtn,
      this.board,
      this.hint,
      this.emoteBar,
      this.actionBtn,
      this.countdown,
      this.banner,
      this.flash,
      this.results,
    );
  }

  setMuted(m: boolean): void {
    this.muteBtn.textContent = m ? '🔇' : '🔊';
  }

  /** The 3-second full-screen "LAST ITEMS!" flash at the 60-second mark. */
  showLastItems(): void {
    this.showFlash(LAST_ITEMS_TEXT, `${ITEM_NAMES[2]}s are out (${TIER_VALUE[2]} pts) — grab them!`, 3000, '');
  }

  /** The 2-second "LIGHTS OUT!" flash at the 30-second mark. */
  showLightsOut(): void {
    this.showFlash(LIGHTS_OUT_TEXT, LIGHTS_OUT_SUB, 2000, 'dark');
  }

  private showFlash(text: string, sub: string, ms: number, cls: string): void {
    this.flashText.textContent = text;
    this.flashSub.textContent = sub;
    this.flashUntil = performance.now() + ms;
    this.flash.className = 'flash';
    void this.flash.offsetWidth; // restart the CSS animation
    this.flash.className = `flash show ${cls}`;
    clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => (this.flash.className = 'flash'), ms);
  }

  get flashing(): boolean {
    return performance.now() < this.flashUntil;
  }

  /** Short announcement across the middle of the screen. */
  showBanner(text: string, cls = '', ms = 1800): void {
    this.banner.textContent = text;
    this.banner.className = `banner show ${cls}`;
    clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => (this.banner.className = 'banner'), ms);
  }

  private interTime = h('span', {});

  /**
   * Between rounds: who won the round, the running series tally, and READY.
   * Re-rendered whenever the match info changes (round end, someone ready).
   */
  showIntermission(
    match: MatchInfo,
    roster: RosterEntry[],
    myId: number,
    cb: { onReady(): void; onLeave(): void },
  ): void {
    const last = match.last ?? [];
    const roundWinners = topIds(last);
    const title =
      roundWinners.length > 1
        ? `Round ${match.round}: tie! ${roundWinners.map((id) => nameIn(roster, id)).join(' & ')}`
        : roundWinners.length === 1
          ? `Round ${match.round}: ${nameIn(roster, roundWinners[0])} wins!`
          : `Round ${match.round} over`;
    const top = Math.max(0, ...match.points.map((p) => p.score));
    const leaders = match.points.filter((p) => p.score === top).length;
    const sub =
      match.round + 1 >= match.of
        ? 'Last round decides it!'
        : top >= SERIES_WIN_POINTS - 1 && leaders === 1
          ? `${nameIn(roster, match.points.find((p) => p.score === top)!.id)} wins the series with one more round win.`
          : `Best of ${match.of}: first to ${SERIES_WIN_POINTS} round wins.`;
    const iAmReady = match.ready.includes(myId);
    const ready = h('button', { class: `btn primary big${iAmReady ? ' done' : ''}`, type: 'button' }, iAmReady ? 'READY ✓' : 'READY');
    ready.disabled = iAmReady;
    ready.onclick = cb.onReady;
    const leave = h('button', { class: 'btn small ghost', type: 'button' }, 'Leave');
    leave.onclick = cb.onLeave;
    const waiting = roster.filter((r) => r.spectating).map((r) => r.name);
    this.showCard(
      h('div', { class: 'label' }, `Round ${match.round} of ${match.of} · series`),
      h('h2', { class: 'winner' }, title),
      h('div', { class: 'hint' }, sub),
      seriesTable(match, roster, myId, true),
      waiting.length ? h('div', { class: 'hint' }, `Joining next round: ${waiting.join(', ')}`) : '',
      ready,
      h('div', { class: 'hint' }, 'Next round in ', this.interTime, ' s'),
      leave,
    );
  }

  /** Countdown on the intermission card (from the snapshot's timeLeft). */
  setIntermissionTime(secs: number): void {
    this.interTime.textContent = String(Math.max(0, secs));
  }

  /** Final screen of the series: the series winner, then NEW MATCH (host) back to the lobby. */
  showSeriesEnd(match: MatchInfo, roster: RosterEntry[], myId: number, cb: { onNewMatch(): void; onLeave(): void }): void {
    const w = match.winners.map((id) => nameIn(roster, id));
    const title = w.length > 1 ? `🏆 Shared win: ${w.join(' & ')}!` : w.length === 1 ? `🏆 ${w[0]} wins the series!` : 'Series over';
    const isHost = roster.find((r) => r.id === myId)?.host ?? false;
    const again = h('button', { class: 'btn primary big', type: 'button' }, 'NEW MATCH');
    again.onclick = cb.onNewMatch;
    const leave = h('button', { class: 'btn small ghost', type: 'button' }, 'Leave');
    leave.onclick = cb.onLeave;
    this.showCard(
      h('div', { class: 'label' }, `Series over after ${match.round} rounds`),
      h('h2', { class: 'winner' }, title),
      seriesTable(match, roster, myId, false),
      isHost ? again : h('div', { class: 'hint' }, 'Waiting for the host to start a new match…'),
      leave,
    );
  }

  private showCard(...children: (Node | string)[]): void {
    this.results.replaceChildren(h('div', { class: 'results-card' }, ...children));
    this.results.classList.remove('hidden');
  }

  /** "Round 2/3" under the timer. */
  setRound(round: number, of: number): void {
    const t = round > 0 ? `Round ${round}/${of}` : '';
    if (this.roundTag.textContent !== t) this.roundTag.textContent = t;
  }

  /** Shown to a player who joined mid-series. */
  setSpectating(on: boolean): void {
    this.spectate.classList.toggle('hidden', !on);
  }

  hideResults(): void {
    this.results.classList.add('hidden');
  }

  /** Big thumb button (touch) or keyboard hint: label follows what interact would do. */
  readonly actionBtn = h('button', { class: 'action-btn', type: 'button' }, 'STEAL');
  private actionKey = '';

  setAction(action: 'steal' | 'stealing' | 'frozen' | null, stealPct = 0): void {
    const key = `${action}:${action === 'stealing' ? Math.round(stealPct / 10) : 0}`;
    if (key === this.actionKey) return;
    this.actionKey = key;
    const btn = this.actionBtn;
    btn.className = `action-btn ${action ?? 'idle'}`;
    btn.textContent =
      action === 'steal' ? 'STEAL' : action === 'stealing' ? 'HOLD STILL' : action === 'frozen' ? 'FROZEN' : 'STEAL';
    btn.style.setProperty('--p', `${action === 'stealing' ? stealPct : 0}`);
    if (action === this.lastAction) return;
    this.lastAction = action;
    const text =
      action === 'steal'
        ? 'Press SPACE to steal — then stand still!'
        : action === 'stealing'
          ? 'Stealing… don\'t move!'
          : action === 'frozen'
            ? 'Tagged! Frozen…'
            : '';
    this.hint.textContent = text;
    this.hint.classList.toggle('show', text !== '');
  }


  /** Called on every snapshot; only touches the DOM when something changed. */
  update(snap: Snapshot, roster: RosterEntry[], myId: number): void {
    // Countdown and round timer.
    const secs = Math.ceil(snap.timeLeft / TICK_HZ);
    if (snap.phase === 'countdown') {
      this.countdown.textContent = String(Math.max(1, secs));
      this.countdown.classList.add('show');
    } else this.countdown.classList.remove('show');
    const t = snap.phase === 'playing' ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` : '';
    if (t !== this.lastTimerText) {
      this.lastTimerText = t;
      this.timer.textContent = t;
      this.timer.classList.toggle('urgent', snap.phase === 'playing' && secs <= 60);
      this.timer.classList.toggle('hidden', t === '');
    }

    const rows = snap.stashes
      .map((st) => {
        const r = roster.find((q) => q.id === st.o);
        return { id: st.o, base: st.b, name: r?.name ?? '?', score: stashValue(st.t), away: r ? !r.connected : true };
      })
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    const key = rows.map((r) => `${r.id}:${r.score}:${r.away}`).join('|');
    if (key === this.lastBoardKey) return;
    this.lastBoardKey = key;
    this.board.replaceChildren(
      ...rows.map((r) =>
        h(
          'div',
          { class: `sb-row${r.id === myId ? ' me' : ''}${r.away ? ' away' : ''}` },
          h('span', { class: 'dot', style: `background:${PLAYER_COLOURS[r.base % PLAYER_COLOURS.length]}` }),
          h('span', { class: 'sb-name' }, r.name),
          h('span', { class: 'sb-score' }, String(r.score)),
        ),
      ),
    );
  }
}

function nameIn(roster: RosterEntry[], id: number): string {
  return roster.find((r) => r.id === id)?.name ?? '?';
}

/** Ids with the top score (all of them on a tie). */
function topIds(scores: Score[]): number[] {
  if (scores.length === 0) return [];
  const top = Math.max(...scores.map((s) => s.score));
  return scores.filter((s) => s.score === top).map((s) => s.id);
}

/** Series tally: rank by series points, then this round's stash, then name. Stars = round wins. */
function seriesTable(match: MatchInfo, roster: RosterEntry[], myId: number, showReady: boolean): HTMLElement {
  const last = new Map((match.last ?? []).map((s) => [s.id, s.score]));
  const rows = match.points
    .map((p) => {
      const r = roster.find((q) => q.id === p.id);
      return { id: p.id, pts: p.score, stash: last.get(p.id), name: r?.name ?? '?', base: r?.base ?? 0, bot: r?.isBot ?? false };
    })
    .sort((a, b) => b.pts - a.pts || (b.stash ?? -1) - (a.stash ?? -1) || a.name.localeCompare(b.name));
  const medal = ['🥇', '🥈', '🥉'];
  const list = h('ol', { class: 'final' });
  for (const r of rows) {
    const rank = rows.filter((q) => q.pts > r.pts).length;
    const ready = showReady && (r.bot || match.ready.includes(r.id));
    list.append(
      h(
        'li',
        { class: r.id === myId ? 'me' : '' },
        h('span', { class: 'rank' }, medal[rank] ?? String(rank + 1)),
        h('span', { class: 'dot', style: `background:${PLAYER_COLOURS[r.base % PLAYER_COLOURS.length]}` }),
        h('span', { class: 'pname' }, r.name),
        showReady ? h('span', { class: `ready-mark${ready ? ' on' : ''}` }, ready ? '✓' : '…') : '',
        h('span', { class: 'round-pts' }, r.stash === undefined ? '' : `${r.stash} pts`),
        h('span', { class: 'stars', title: `${r.pts} round wins` }, '★'.repeat(r.pts) || '–'),
      ),
    );
  }
  return list;
}
