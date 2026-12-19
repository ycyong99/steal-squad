// Inline the built client (dist/) into one HTML file: dist/inline.html.
// Used by `npm run deploy:inline`, which serves the page from the Worker
// script itself instead of Workers Static Assets.
import { readFileSync, writeFileSync } from 'node:fs';

let html = readFileSync('dist/index.html', 'utf8');
const read = (p) => readFileSync('dist' + p, 'utf8');
html = html.replace(/<script type="module" crossorigin src="([^"]+)"><\/script>/g, (_, src) => {
  // Keep "</script" sequences inside the bundle from closing the tag early.
  return `<script type="module">${read(src).replace(/<\/script/gi, '<\\/script')}</script>`;
});
html = html.replace(/<link rel="stylesheet" crossorigin href="([^"]+)">/g, (_, href) => `<style>${read(href)}</style>`);
if (/src="\/assets\/|href="\/assets\//.test(html)) {
  throw new Error('dist/index.html still references /assets/ files; update scripts/inline-client.mjs');
}
writeFileSync('dist/inline.html', html);
console.log(`dist/inline.html: ${html.length} bytes`);
