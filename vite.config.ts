import { defineConfig } from 'vite';

// In development the Vite server serves the client with hot reload and
// forwards API calls and WebSocket upgrades to `wrangler dev` on port 8787.
export default defineConfig({
  // Files in assets/ are copied as-is to the site root (assets/audio/calm.ogg -> /audio/calm.ogg).
  publicDir: 'assets',
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022' },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:8787', changeOrigin: true },
      '/room': { target: 'ws://localhost:8787', ws: true, changeOrigin: true },
    },
  },
});
