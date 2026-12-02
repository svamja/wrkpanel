import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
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
export const PORT = Number(process.env.WRKPANEL_PORT ?? 8855);
export const HOST = '127.0.0.1';
/** tmux socket name. Override only for testing, so a test server never touches your real sessions. */
export const SOCKET = process.env.WRKPANEL_SOCKET || 'wrkpanel';
export const TMUX_CONF = join(ROOT, 'tmux.conf');
/** Claude Code hooks passed to every session with `claude --settings`; they report status to /api/hooks. Its status line reports plan usage to /api/usage. */
export const HOOKS_FILE = join(ROOT, 'claude-hooks.json');
/** Where wrkpanel keeps its own data (projects, todos, session records, artifact links). Override for testing, like WRKPANEL_SOCKET. */
export const DATA_DIR = process.env.WRKPANEL_DATA || join(homedir(), '.config', 'wrkpanel');
export const DB_FILE = join(DATA_DIR, 'wrkpanel.db');
/** The JSON files used before SQLite: imported into DB_FILE once (db.ts), then never read. */
export const PROJECTS_FILE = join(DATA_DIR, 'projects.json');
export const TODOS_FILE = join(DATA_DIR, 'todos.json');
export const ARTIFACTS_FILE = join(DATA_DIR, 'artifacts.json');
export const WEB_DIR = join(ROOT, 'dist', 'web');
/** `--dev`: Vite serves the page on :5173 (allowed as an origin); the server serves no static files. */
export const DEV = process.argv.includes('--dev');
export const DEV_PORT = 5173;

/** Session ids are always `wp-` + slug. Anything else from the browser is rejected. */
export const ID_RE = /^wp-[a-z0-9-]{1,40}$/;
/** A session record's uid (`s-<hex>`, see sessions.ts). */
export const UID_RE = /^s-[A-Za-z0-9-]{1,40}$/;
export const ENV_ID = 'WRKPANEL_ID';
/** Base URL the hooks post to, set in each session's environment. */
export const ENV_URL = 'WRKPANEL_URL';
/** Your own status-line command, run by wrkpanel's status line after it reports plan usage (usage.ts). */
export const ENV_STATUSLINE = 'WRKPANEL_STATUSLINE';
export const SELF_URL = `http://${HOST}:${PORT}`;
