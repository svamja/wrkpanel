import { defineConfig } from 'vite';

// Dev: Vite serves the page on :5173 and proxies API + WebSocket to the wrkpanel server on :7777 (or $WRKPANEL_PORT).
// Host/Origin are passed through unchanged; the server allow-lists localhost:5173 outside production.
const server = `127.0.0.1:${process.env.WRKPANEL_PORT ?? 7777}`;

export default defineConfig({
  root: 'web',
  // es2022: with the default es2020 target, esbuild lowers xterm.js 6's `r ||= {}` into broken code
  // (`void 0 || (i = {})`, ReferenceError) and the terminal never draws. No lowering, no bug.
  build: { outDir: '../dist/web', emptyOutDir: true, target: 'es2022' },
  optimizeDeps: { esbuildOptions: { target: 'es2022' } },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: `http://${server}` },
      '/ws': { target: `ws://${server}`, ws: true },
    },
  },
});
