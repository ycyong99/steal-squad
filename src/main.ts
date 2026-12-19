// Entry point and screen routing: menu -> lobby -> game -> scoreboard.

import './style.css';
import { CODE_RE, type RosterEntry, type ServerMsg, type Snapshot } from '../worker/protocol';
import { Net, createRoom } from './net';
import { renderLobby, renderMenu, renderMessage } from './ui';

const root = document.getElementById('app')!;

interface Session {
  code: string;
  net: Net;
  myId: number;
  roster: RosterEntry[];
  snap: Snapshot | null;
  notice: string;
}

let session: Session | null = null;

function presetCode(): string | null {
  const q = new URLSearchParams(location.search).get('r')?.toUpperCase() ?? '';
  return CODE_RE.test(q) ? q : null;
}

function showMenu(notice = ''): void {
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
  const s: Session = { code, myId: -1, roster: [], snap: null, notice: '', net: null as unknown as Net };
  s.net = new Net(code, name, (m) => onMessage(s, m), (st) => {
    if (session !== s) return;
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
      s.myId = m.playerId;
      s.roster = m.roster;
      s.snap = m.snapshot;
      s.notice = '';
      render();
      break;
    case 'roster':
      s.roster = m.roster;
      render();
      break;
    case 'snapshot':
      s.snap = m;
      break;
    case 'event':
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
  renderLobby(root, s.code, s.roster, s.myId, {
    onStart: () => s.net.send({ t: 'startRound' }),
    onLeave: () => {
      history.replaceState(null, '', '/');
      showMenu();
    },
  }, s.notice);
}

showMenu();
