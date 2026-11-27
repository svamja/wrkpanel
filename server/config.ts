import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Project root, whether running from server/*.ts (tsx) or dist/server/*.js (built). */
function findRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    dir = resolve(dir, '..');
  }
  throw new Error('wrkpanel: could not find project root (package.json)');
}

export const ROOT = findRoot();
export const PORT = Number(process.env.WRKPANEL_PORT ?? 7777);
export const HOST = '127.0.0.1';
export const SOCKET = 'wrkpanel';
export const TMUX_CONF = join(ROOT, 'tmux.conf');
export const WEB_DIR = join(ROOT, 'dist', 'web');
/** `--dev`: Vite serves the page on :5173 (allowed as an origin); the server serves no static files. */
export const DEV = process.argv.includes('--dev');
export const DEV_PORT = 5173;

/** Session ids are always `wp-` + slug. Anything else from the browser is rejected. */
export const ID_RE = /^wp-[a-z0-9-]{1,40}$/;
export const ENV_ID = 'WRKPANEL_ID';
