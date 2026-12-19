import { CODE_ALPHABET, CODE_LENGTH, CODE_RE } from './protocol';
import type { GameRoom } from './GameRoom';
export { GameRoom } from './GameRoom';

export interface Env {
  ASSETS: Fetcher;
  ROOMS: DurableObjectNamespace<GameRoom>;
  /** Optional override of the round length, for local testing only. */
  ROUND_SECONDS?: string;
}

function randomCode(): string {
  const bytes = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return s;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Create a room: the server picks the code, never the client.
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      for (let attempt = 0; attempt < 12; attempt++) {
        const code = randomCode();
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        if (await stub.claim(code)) return Response.json({ code });
      }
      return Response.json({ error: 'busy' }, { status: 503 });
    }

    // Join a room: WebSocket upgrade, forwarded to that room's Durable Object.
    const m = url.pathname.match(/^\/room\/([A-Z]{4})$/);
    if (m) {
      const code = m[1];
      if (!CODE_RE.test(code)) return new Response('bad room code', { status: 400 });
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('expected websocket', { status: 426 });
      }
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      return stub.fetch(request);
    }

    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/room/')) {
      return new Response('not found', { status: 404 });
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
