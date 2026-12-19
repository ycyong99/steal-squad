import { DurableObject } from 'cloudflare:workers';
import type { Env } from './index';

export class GameRoom extends DurableObject<Env> {
  async fetch(): Promise<Response> {
    return new Response('not implemented', { status: 501 });
  }
}
