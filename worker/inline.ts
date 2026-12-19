// Alternative Worker entry for `npm run deploy:inline`: serves the page from
// the Worker script (dist/inline.html, a Text module) instead of Workers
// Static Assets. Needed only where the asset-upload step cannot authenticate,
// such as behind a proxy that rewrites the Authorization header.
import page from '../dist/inline.html';
// Music loops, bundled as binary Data modules (see "rules" in wrangler.inline.jsonc).
import calmOgg from '../assets/audio/calm.ogg';
import calmM4a from '../assets/audio/calm.m4a';
import tenseOgg from '../assets/audio/tense.ogg';
import tenseM4a from '../assets/audio/tense.m4a';
import franticOgg from '../assets/audio/frantic.ogg';
import franticM4a from '../assets/audio/frantic.m4a';
import worker, { type Env } from './index';

const AUDIO: Record<string, [ArrayBuffer, string]> = {
  '/audio/calm.ogg': [calmOgg, 'audio/ogg'],
  '/audio/calm.m4a': [calmM4a, 'audio/mp4'],
  '/audio/tense.ogg': [tenseOgg, 'audio/ogg'],
  '/audio/tense.m4a': [tenseM4a, 'audio/mp4'],
  '/audio/frantic.ogg': [franticOgg, 'audio/ogg'],
  '/audio/frantic.m4a': [franticM4a, 'audio/mp4'],
};

export { GameRoom } from './GameRoom';

const assets = {
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/' || pathname === '/index.html') {
      return new Response(page, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' },
      });
    }
    const audio = AUDIO[pathname];
    if (audio) {
      return new Response(audio[0], { headers: { 'content-type': audio[1], 'cache-control': 'public, max-age=86400' } });
    }
    return new Response('not found', { status: 404 });
  },
} as unknown as Fetcher;

export default {
  fetch(request: Request, env: Omit<Env, 'ASSETS'>): Promise<Response> {
    return worker.fetch(request, { ...env, ASSETS: assets } as Env);
  },
} satisfies ExportedHandler<Omit<Env, 'ASSETS'>>;
