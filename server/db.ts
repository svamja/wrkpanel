import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { DatabaseSync } from 'node:sqlite';
import { ARTIFACTS_FILE, DATA_DIR, DB_FILE, PROJECTS_FILE, TODOS_FILE } from './config.js';
import { SEED_TYPES } from './todo-seeds.js';

/**
 * wrkpanel's own data, in one SQLite file (~/.config/wrkpanel/wrkpanel.db): projects, todos, session
 * records, artifact links, todo types and settings. node:sqlite is built into Node 22; it is synchronous, so a write never
 * interleaves with another one. Schema changes go in MIGRATIONS, tracked with PRAGMA user_version;
 * a new column on an existing table can go in COLUMNS instead.
 *
 * The first start after the move to SQLite imports projects.json, todos.json and artifacts.json once.
 * Those files are left where they are and never read again.
 */

/** node:sqlite prints an ExperimentalWarning on load in Node 22; it is stable enough for this use. */
function loadSqlite(): typeof import('node:sqlite') {
  const emit = process.emitWarning;
  process.emitWarning = function (warning: string | Error, ...rest: unknown[]) {
    const msg = typeof warning === 'string' ? warning : warning?.message;
    if (/SQLite/.test(msg ?? '')) return;
    return (emit as (...a: unknown[]) => void).call(process, warning, ...rest);
  } as typeof process.emitWarning;
  try {
    return createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  } finally {
    process.emitWarning = emit;
  }
}

const MIGRATIONS: ((db: DatabaseSync) => void)[] = [
  // 1: the first schema, plus the import of the JSON files.
  (db) => {
    db.exec(`
      CREATE TABLE projects (
        path  TEXT PRIMARY KEY,
        name  TEXT NOT NULL,
        added INTEGER NOT NULL
      );
      CREATE TABLE todos (
        id      TEXT PRIMARY KEY,
        project TEXT NOT NULL,
        title   TEXT NOT NULL,
        text    TEXT NOT NULL,
        created INTEGER NOT NULL
      );
      -- One row per wrkpanel session, kept after its tmux session is gone.
      CREATE TABLE sessions (
        uid        TEXT PRIMARY KEY,           -- s-<12 hex>, also the tmux option @wp_uid
        tmux_id    TEXT NOT NULL,              -- wp-<slug>; reused once the session ends
        name       TEXT NOT NULL,
        cwd        TEXT NOT NULL,
        origin     TEXT NOT NULL,              -- manual | todo
        origin_ref TEXT,                       -- the todo's id
        prompt     TEXT,                       -- first message (a started todo)
        state      TEXT NOT NULL,              -- running | ended
        created    INTEGER NOT NULL,           -- Unix ms
        ended      INTEGER,
        end_reason TEXT,                       -- terminated | exited | gone
        end_detail TEXT                        -- Claude's SessionEnd reason, when it sent one
      );
      CREATE UNIQUE INDEX sessions_running ON sessions(tmux_id) WHERE state = 'running';
      CREATE INDEX sessions_ended ON sessions(ended) WHERE state = 'ended';
      -- Claude conversations a session ran: a new one after /clear, the same one again after --resume.
      CREATE TABLE conversations (
        session_uid       TEXT NOT NULL REFERENCES sessions(uid) ON DELETE CASCADE,
        claude_session_id TEXT NOT NULL,
        transcript        TEXT NOT NULL,
        source            TEXT,                -- SessionStart source: startup | resume | clear | compact
        started           INTEGER NOT NULL,
        PRIMARY KEY (session_uid, claude_session_id)
      );
      -- One row per artifact (see artifacts.ts). cwds and sessions are JSON arrays of strings.
      CREATE TABLE artifacts (
        url      TEXT PRIMARY KEY,
        uuid     TEXT,
        title    TEXT NOT NULL,
        first    INTEGER NOT NULL,
        last     INTEGER NOT NULL,
        cwds     TEXT NOT NULL,
        sessions TEXT NOT NULL,
        deleted  INTEGER NOT NULL DEFAULT 0
      );
    `);
    importJson(db);
  },
  // 2: the latest plan usage a session reported (usage.ts). One row; data is JSON.
  (db) => {
    db.exec(`
      CREATE TABLE usage (
        id      INTEGER PRIMARY KEY CHECK (id = 1),
        data    TEXT NOT NULL,
        updated INTEGER NOT NULL
      );
    `);
  },
  // 3: todo types (todoTypes.ts), seeded with the built-in ones. At most one is the default.
  (db) => {
    db.exec(`
      CREATE TABLE todo_types (
        id           TEXT PRIMARY KEY,         -- y-<12 hex>
        name         TEXT NOT NULL,
        instructions TEXT NOT NULL,
        mode         TEXT NOT NULL,            -- claude --permission-mode; '' = as usual
        is_default   INTEGER NOT NULL DEFAULT 0,
        pos          REAL NOT NULL
      );
      CREATE UNIQUE INDEX todo_types_default ON todo_types(is_default) WHERE is_default = 1;
    `);
    const add = db.prepare('INSERT INTO todo_types (id, name, instructions, mode, is_default, pos) VALUES (?, ?, ?, ?, ?, ?)');
    SEED_TYPES.forEach((t, i) => add.run(`y-${randomBytes(6).toString('hex')}`, t.name, t.instructions, t.mode, t.isDefault ? 1 : 0, i + 1));
  },
  // 4: wrkpanel's own settings (settings.ts), one JSON value per key.
  (db) => {
    db.exec(`
      CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  },
];

/**
 * Columns added to existing tables, checked by name on every start instead of counted in
 * user_version: work on another branch can take the same migration number, and a database migrated
 * by that branch must still get these. `fill` sets the column on the rows already there.
 */
const COLUMNS: { table: string; column: string; def: string; fill?: string | ((db: DatabaseSync) => void) }[] = [
  // Card order: sessions and todos share one order within a project (the list page sorts the cards
  // by pos, see order.ts). Existing cards keep their creation order; a new card goes last.
  { table: 'sessions', column: 'pos', def: 'REAL NOT NULL DEFAULT 0', fill: 'UPDATE sessions SET pos = created' },
  { table: 'todos', column: 'pos', def: 'REAL NOT NULL DEFAULT 0', fill: 'UPDATE todos SET pos = created' },
  // A todo's type (todo_types.id); NULL = none. Todos from before types have none.
  { table: 'todos', column: 'type', def: 'TEXT' },
  // A recurring todo stays after ▶ Start, so it can start more sessions. Todos from before stay one-shot.
  { table: 'todos', column: 'recurring', def: 'INTEGER NOT NULL DEFAULT 0' },
  // The type a started todo had, as sent: its name, instructions and start mode. NULL = none.
  { table: 'sessions', column: 'type_name', def: 'TEXT' },
  { table: 'sessions', column: 'type_text', def: 'TEXT' },
  { table: 'sessions', column: 'type_mode', def: 'TEXT' },
  // The model a todo starts Claude with (claude --model), and the one a session was started with. NULL = Claude's default.
  { table: 'todos', column: 'model', def: 'TEXT' },
  { table: 'sessions', column: 'model', def: 'TEXT' },
  // Project order on the list page, lowest first (projects.ts). Existing projects keep the order they
  // had, by name; a new project goes last.
  { table: 'projects', column: 'pos', def: 'REAL NOT NULL DEFAULT 0', fill: fillProjectPos },
];

/** Number the projects 1, 2, 3… in the order the list page used to show them: by name, then path. */
function fillProjectPos(db: DatabaseSync): void {
  const rows = db.prepare('SELECT path, name FROM projects').all() as { path: string; name: string }[];
  rows.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  const set = db.prepare('UPDATE projects SET pos = ? WHERE path = ?');
  rows.forEach((r, i) => set.run(i + 1, r.path));
}

function addColumns(db: DatabaseSync): void {
  for (const c of COLUMNS) {
    const cols = db.prepare(`SELECT name FROM pragma_table_info(?)`).all(c.table) as { name: string }[];
    if (cols.some((r) => r.name === c.column)) continue;
    tx(db, () => {
      db.exec(`ALTER TABLE ${c.table} ADD COLUMN ${c.column} ${c.def}`);
      if (typeof c.fill === 'string') db.exec(c.fill);
      else c.fill?.(db);
    });
  }
}

function readJson(file: string, key: string): unknown[] {
  if (!existsSync(file)) return [];
  try {
    const list = (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>)[key];
    return Array.isArray(list) ? list : [];
  } catch {
    return []; // unreadable: same as the old code, which treated it as empty
  }
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function importJson(db: DatabaseSync): void {
  const project = db.prepare('INSERT OR IGNORE INTO projects (path, name, added) VALUES (?, ?, ?)');
  for (const p of readJson(PROJECTS_FILE, 'projects') as Record<string, unknown>[]) {
    if (isStr(p?.path) && isStr(p.name) && isNum(p.added)) project.run(p.path, p.name, p.added);
  }
  const todo = db.prepare('INSERT OR IGNORE INTO todos (id, project, title, text, created) VALUES (?, ?, ?, ?, ?)');
  for (const t of readJson(TODOS_FILE, 'todos') as Record<string, unknown>[]) {
    if (isStr(t?.id) && isStr(t.project) && isStr(t.title) && isStr(t.text) && isNum(t.created)) {
      todo.run(t.id, t.project, t.title, t.text, t.created);
    }
  }
  // Session keys stay `<tmux id>@<created>` for now; reconcile() turns live ones into uids.
  const artifact = db.prepare(
    'INSERT OR IGNORE INTO artifacts (url, uuid, title, first, last, cwds, sessions, deleted) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (const a of readJson(ARTIFACTS_FILE, 'artifacts') as Record<string, unknown>[]) {
    if (!isStr(a?.url) || !isStr(a.title) || !isNum(a.first) || !isNum(a.last)) continue;
    if (!Array.isArray(a.cwds) || !Array.isArray(a.sessions)) continue;
    artifact.run(
      a.url,
      isStr(a.uuid) ? a.uuid : null,
      a.title,
      a.first,
      a.last,
      JSON.stringify(a.cwds.filter(isStr)),
      JSON.stringify(a.sessions.filter(isStr)),
      a.deleted === true ? 1 : 0,
    );
  }
}

function migrate(db: DatabaseSync): void {
  let version = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  while (version < MIGRATIONS.length) {
    tx(db, () => {
      MIGRATIONS[version](db);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    });
    version++;
  }
}

function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

let handle: DatabaseSync | null = null;

/** The open database; the first call creates it and runs any pending migrations. */
export function db(): DatabaseSync {
  if (handle) return handle;
  mkdirSync(DATA_DIR, { recursive: true });
  const { DatabaseSync } = loadSqlite();
  const d = new DatabaseSync(DB_FILE);
  d.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000;');
  migrate(d);
  addColumns(d);
  handle = d;
  return d;
}

/** Run `fn` in one transaction: all of its writes land, or none. Not reentrant. */
export function transaction<T>(fn: () => T): T {
  return tx(db(), fn);
}

export function closeDb(): void {
  handle?.close();
  handle = null;
}
