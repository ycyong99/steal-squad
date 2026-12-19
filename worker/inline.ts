// Alternative Worker entry for `npm run deploy:inline`: serves the page from
// the Worker script (dist/inline.html, a Text module) instead of Workers
// Static Assets. Needed only where the asset-upload step cannot authenticate,
// such as behind a proxy that rewrites the Authorization header.
import page from '../dist/inline.html';
import worker, { type Env } from './index';

export { GameRoom } from './GameRoom';

const assets = {
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/' || pathname === '/index.html') {
      return new Response(page, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' },
      });
    }
    return new Response('not found', { status: 404 });
  },
} as unknown as Fetcher;

export default {
  fetch(request: Request, env: Omit<Env, 'ASSETS'>): Promise<Response> {
    return worker.fetch(request, { ...env, ASSETS: assets } as Env);
  },
} satisfies ExportedHandler<Omit<Env, 'ASSETS'>>;
