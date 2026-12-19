// WebSocket client: connect, rejoin after drops, dispatch server messages.

import type { ClientMsg, ServerMsg } from '../worker/protocol';

type Handler = (msg: ServerMsg) => void;
type StatusHandler = (status: 'connecting' | 'open' | 'reconnecting' | 'closed') => void;

const TOKEN_KEY = (code: string) => `steal-squad:token:${code}`;

export class Net {
  private ws: WebSocket | null = null;
  private retries = 0;
  private pingTimer = 0;
  private lastPong = 0;
  private stopped = false;
  private fatal = false;

  constructor(
    private readonly code: string,
    private readonly name: string,
    private readonly onMsg: Handler,
    private readonly onStatus: StatusHandler,
  ) {}

  connect(): void {
    this.stopped = false;
    this.fatal = false;
    this.open();
  }

  send(msg: ClientMsg): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  close(): void {
    this.stopped = true;
    clearInterval(this.pingTimer);
    this.ws?.close(1000, 'leaving');
    this.ws = null;
    sessionStorage.removeItem(TOKEN_KEY(this.code));
  }

  private open(): void {
    this.onStatus(this.retries === 0 ? 'connecting' : 'reconnecting');
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/room/${this.code}`);
    this.ws = ws;

    ws.onopen = () => {
      this.retries = 0;
      this.lastPong = Date.now();
      const rejoinToken = sessionStorage.getItem(TOKEN_KEY(this.code)) ?? undefined;
      this.send({ t: 'join', roomCode: this.code, displayName: this.name, rejoinToken });
      clearInterval(this.pingTimer);
      // Keepalive: the server auto-answers "ping" without waking the room.
      this.pingTimer = window.setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (Date.now() - this.lastPong > 8000) {
          ws.close(4002, 'timeout');
          return;
        }
        ws.send('ping');
      }, 2000);
    };

    ws.onmessage = (e: MessageEvent<string>) => {
      this.lastPong = Date.now();
      if (e.data === 'pong') return;
      let msg: ServerMsg;
      try {
        msg = JSON.parse(e.data) as ServerMsg;
      } catch {
        return;
      }
      if (msg.t === 'joined') {
        sessionStorage.setItem(TOKEN_KEY(this.code), msg.rejoinToken);
        this.onStatus('open');
      }
      if (msg.t === 'error' && ['no_room', 'room_full', 'in_progress', 'bad_name'].includes(msg.code)) {
        this.fatal = true;
      }
      this.onMsg(msg);
    };

    ws.onclose = (e: CloseEvent) => {
      clearInterval(this.pingTimer);
      if (this.ws !== ws) return;
      this.ws = null;
      // 4000: the same player connected from another tab; don't fight over the slot.
      if (e.code === 4000) this.fatal = true;
      if (this.stopped || this.fatal) {
        this.onStatus('closed');
        return;
      }
      // Reconnect with backoff: 0.5s, 1s, 2s, 4s, then every 5s.
      const delay = Math.min(5000, 500 * 2 ** this.retries++);
      this.onStatus('reconnecting');
      setTimeout(() => !this.stopped && this.open(), delay);
    };
  }
}

export async function createRoom(): Promise<string> {
  const r = await fetch('/api/rooms', { method: 'POST' });
  if (!r.ok) throw new Error(`create failed: ${r.status}`);
  const j = (await r.json()) as { code: string };
  return j.code;
}
