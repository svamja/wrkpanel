import { execFile } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { ENV_ID, ENV_STATUSLINE, ENV_URL, HOOKS_FILE, ID_RE, SELF_URL, SOCKET, TMUX_CONF } from './config.js';
import { ownStatusLine } from './usage.js';

const pexec = promisify(execFile);

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface Session {
  /** tmux session name, `wp-<slug>`; in the page URL. Reused once the session ends. */
  id: string;
  /** The session record's stable id (`s-<hex>`, tmux option @wp_uid). '' until sessions.ts adopts it. */
  uid: string;
  name: string;
  cwd: string;
  /** Unix ms */
  created: number;
  /** Number of attached tmux clients (browser views or real terminals). */
  attached: number;
  /** null = no hook has reported yet (a session started before status badges existed). */
  status: Status | null;
  /** Started from a todo: its prompt is kept on the session record (GET /api/sessions/:id/todo). Set by sessions.ts. */
  todo: boolean;
  /** The start of the todo's note, shown on the card like a todo card's (the whole note: GET …/todo). Set by sessions.ts. */
  note: string;
  /** The started todo's type name ('' for none). Set by sessions.ts. */
  todoType: string;
  /** Place among its project's cards, from the session record (see order.ts). Set by sessions.ts. */
  pos: number;
}

export type StatusState = 'working' | 'waiting' | 'needs';

export interface Status {
  state: StatusState;
  /** For "needs": "question", or the tool waiting for approval ("Bash", "Write", …). */
  detail: string;
  /** Unix ms when this state began. */
  since: number;
  /** Claude's transcript (.jsonl), used to spot an Esc interrupt, which fires no hook. */
  transcript: string;
}

// ---------- binaries ----------

function isExecutable(p: string): boolean {
  try {
    accessSync(p, constants.X_OK);
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Find a binary on PATH, then in common install dirs, then via a login shell. */
async function resolveBin(name: string, extraDirs: string[]): Promise<string | null> {
  const dirs = [...(process.env.PATH ?? '').split(delimiter), ...extraDirs].filter(Boolean);
  for (const d of dirs) {
    const p = join(d, name);
    if (isExecutable(p)) return p;
  }
  try {
    const shell = process.env.SHELL || '/bin/zsh';
    const { stdout } = await pexec(shell, ['-lc', `command -v ${name}`], { timeout: 5000 });
    const p = stdout.trim().split('\n').pop() ?? '';
    if (p && isExecutable(p)) return p;
  } catch {
    /* not found */
  }
  return null;
}

let tmuxBin = 'tmux';
let claudeBin = 'claude';

export function tmuxPath(): string {
  return tmuxBin;
}

/** Environment for every tmux process we start: never inherit $TMUX (it blocks nested attach). */
export function tmuxEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
  delete env.TMUX;
  delete env.TMUX_PANE;
  if (!env.LANG && !env.LC_ALL) env.LANG = 'en_US.UTF-8';
  return env;
}

/** Base args: UTF-8, our socket, our config (config is only read when the tmux server starts). */
export function tmuxBaseArgs(): string[] {
  return ['-u', '-L', SOCKET, '-f', TMUX_CONF];
}

async function tmux(args: string[]): Promise<string> {
  const { stdout } = await pexec(tmuxBin, [...tmuxBaseArgs(), ...args], { env: tmuxEnv(), timeout: 10_000 });
  return stdout;
}

function isNoServer(err: unknown): boolean {
  const msg = String((err as { stderr?: string })?.stderr ?? err);
  return /no server running|error connecting to|no sessions/i.test(msg);
}

/**
 * Check tmux (>= 3.2) and claude exist; reload tmux.conf into an already-running wrkpanel tmux server.
 * Throws with a readable message on failure.
 */
export async function init(): Promise<{ tmux: string; tmuxVersion: string; claude: string }> {
  const brewDirs = ['/opt/homebrew/bin', '/usr/local/bin'];
  const mac = process.platform === 'darwin';
  const t = await resolveBin('tmux', brewDirs);
  if (!t) {
    throw new Error(
      `tmux is not installed. Install it with ${mac ? 'brew install tmux' : 'your package manager (e.g. sudo apt install tmux)'}`,
    );
  }
  tmuxBin = t;

  const { stdout } = await pexec(tmuxBin, ['-V']);
  const version = stdout.trim();
  const m = version.match(/(\d+)\.(\d+)/);
  if (!m || Number(m[1]) < 3 || (Number(m[1]) === 3 && Number(m[2]) < 2)) {
    throw new Error(`${version} is too old; wrkpanel needs tmux 3.2 or newer${mac ? ' (brew upgrade tmux)' : ''}`);
  }

  const c = await resolveBin('claude', [join(homedir(), '.local', 'bin'), join(homedir(), '.claude', 'local'), ...brewDirs]);
  if (!c) throw new Error('claude (Claude Code CLI) was not found on PATH');
  claudeBin = c;

  try {
    await tmux(['source-file', TMUX_CONF]);
  } catch (err) {
    if (!isNoServer(err)) throw err;
  }
  return { tmux: tmuxBin, tmuxVersion: version, claude: claudeBin };
}

// ---------- sessions ----------

export function assertId(id: string): void {
  if (!ID_RE.test(id)) throw new HttpError(400, 'invalid session id');
}

export async function listSessions(): Promise<Session[]> {
  let out: string;
  try {
    out = await tmux([
      'list-sessions',
      '-F',
      '#{session_name}\t#{@wp_name}\t#{@wp_cwd}\t#{session_created}\t#{session_attached}' +
        '\t#{@wp_state}\t#{@wp_detail}\t#{@wp_since}\t#{@wp_transcript}\t#{@wp_uid}',
    ]);
  } catch (err) {
    if (isNoServer(err)) return [];
    throw err;
  }
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [id, name, cwd, created, attached, state, detail, since, transcript, uid] = line.split('\t');
      return {
        id,
        uid: uid ?? '',
        name: name || id,
        cwd,
        created: Number(created) * 1000,
        attached: Number(attached) || 0,
        status: parseStatus(state, detail, since, transcript),
        todo: false,
        note: '',
        todoType: '',
        pos: 0,
      };
    })
    .filter((s) => ID_RE.test(s.id))
    .sort((a, b) => b.created - a.created);
}

function parseStatus(state = '', detail = '', since = '', transcript = ''): Status | null {
  if (state !== 'working' && state !== 'waiting' && state !== 'needs') return null;
  return { state, detail, since: Number(since) || 0, transcript };
}

export async function getStatus(id: string): Promise<Status | null> {
  assertId(id);
  const out = await tmux(['display-message', '-p', '-t', `=${id}:`, '#{@wp_state}\t#{@wp_detail}\t#{@wp_since}\t#{@wp_transcript}']);
  return parseStatus(...out.replace(/\n$/, '').split('\t'));
}

/** Store a status as tmux user options. Throws if the session is gone. */
export async function setStatus(id: string, st: Status): Promise<void> {
  assertId(id);
  const t = `=${id}:`;
  // Separate calls, like createSession: a value ending in ";" would split a chained tmux command.
  await Promise.all([
    tmux(['set-option', '-t', t, '--', '@wp_state', st.state]),
    tmux(['set-option', '-t', t, '--', '@wp_detail', st.detail]),
    tmux(['set-option', '-t', t, '--', '@wp_since', String(st.since)]),
    tmux(['set-option', '-t', t, '--', '@wp_transcript', st.transcript]),
  ]);
}

/** The last `lines` non-empty lines of the session's visible screen (Claude's input box and footer). */
export async function screenTail(id: string, lines: number): Promise<string> {
  assertId(id);
  const out = await tmux(['capture-pane', '-p', '-t', `=${id}:`]);
  return out.split('\n').filter((l) => l.trim()).slice(-lines).join('\n');
}

export async function sessionExists(id: string): Promise<boolean> {
  if (!ID_RE.test(id)) return false;
  try {
    await tmux(['has-session', '-t', `=${id}`]);
    return true;
  } catch {
    return false;
  }
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 34)
    .replace(/-+$/, '');
}

export function expandHome(p: string): string {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return join(homedir(), p.slice(2));
  return p;
}

/** What sessions.ts has checked and decided before tmux is asked to start a session. */
export interface CreateSpec {
  /** From freeId(). */
  id: string;
  uid: string;
  /** From cleanName(). */
  name: string;
  /** From folderPath(). */
  cwd: string;
  continue: boolean;
  /** A Claude conversation to resume (`claude --resume <session id>`): an ended session coming back. */
  resume?: string;
  /** First message for Claude (a started todo): "title" or "title\n\ntext", plus its type's instructions. */
  prompt?: string;
  /** `claude --permission-mode` (a todo type's start mode); empty or absent: as usual. */
  mode?: string;
  /** `claude --model` (a task's model: an alias like sonnet, or a full model name); absent: Claude's default. */
  model?: string;
  /** The file for `claude --settings`: claude-hooks.json plus a theme (settings.ts). Absent: claude-hooks.json. */
  settings?: string;
}

/** Permission modes a todo type may start Claude in (see todoTypes.ts). */
const MODES = new Set(['plan', 'auto', 'acceptEdits']);
/** A model as `claude --model` takes it: an alias (opus, sonnet[1m]) or a full name (claude-opus-5-5). */
export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\[\]-]{0,99}$/;
/** A Claude session id, as `claude --resume` takes it. */
export const CLAUDE_ID_RE = /^[A-Za-z0-9-]{1,100}$/;

/** Resolve "~/x", relative bits and trailing slashes; throw 400 unless it is an existing folder. */
export function folderPath(input: unknown): string {
  if (typeof input !== 'string' || !input.trim()) throw new HttpError(400, 'folder is required');
  const path = resolve(expandHome(input.trim()));
  let isDir = false;
  try {
    isDir = statSync(path).isDirectory();
  } catch {
    /* missing */
  }
  if (!isDir) throw new HttpError(400, `folder does not exist: ${path}`);
  return path;
}

/** A session name from the browser: control characters stripped (tmux option values and card text stay clean). */
export function cleanName(input: unknown): string {
  if (typeof input !== 'string') throw new HttpError(400, 'name is required');
  const name = input.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60);
  if (!name) throw new HttpError(400, 'name is required');
  return name;
}

/** A session id for this name that no live session has: `wp-<slug>`, then `-2`, `-3`… */
export async function freeId(name: string): Promise<string> {
  const slug = slugify(name) || 'session';
  const taken = new Set((await listSessions()).map((s) => s.id));
  let id = `wp-${slug}`;
  for (let n = 2; taken.has(id); n++) id = `wp-${slug}-${n}`;
  assertId(id);
  return id;
}

export async function createSession(spec: CreateSpec): Promise<Session> {
  const { id, uid, name, cwd } = spec;
  assertId(id);
  if (spec.resume !== undefined && !CLAUDE_ID_RE.test(spec.resume)) throw new HttpError(400, 'invalid conversation id');
  if (spec.model && !MODEL_RE.test(spec.model)) throw new HttpError(400, 'invalid model');
  // --settings adds the status hooks and status line, and the theme if one is set, to this session only;
  // ~/.claude/settings.json is never touched. A prompt goes after `--`, so one starting with "-" is never read as a flag.
  const cmd = [
    claudeBin, '--settings', spec.settings ?? HOOKS_FILE,
    ...(spec.resume ? ['--resume', spec.resume] : spec.continue ? ['--continue'] : []),
    ...(spec.mode && MODES.has(spec.mode) ? ['--permission-mode', spec.mode] : []),
    ...(spec.model ? ['--model', spec.model] : []),
    ...(spec.prompt ? ['--', spec.prompt] : []),
  ];
  // Multiple command args => tmux execs claude directly, no shell in between.
  await tmux([
    'new-session', '-d', '-s', id, '-c', cwd, '-x', '200', '-y', '50',
    '-e', `${ENV_ID}=${id}`, '-e', `${ENV_URL}=${SELF_URL}`,
    // wrkpanel's status line (claude-hooks.json) reports plan usage, then runs your own one from here.
    '-e', `${ENV_STATUSLINE}=${ownStatusLine(cwd)}`,
    '--', ...cmd,
  ]);
  // set-option takes a pane target: `=id:` = exact session match. `--` so a name starting with "-" is not a flag.
  await tmux(['set-option', '-t', `=${id}:`, '--', '@wp_uid', uid]);
  await tmux(['set-option', '-t', `=${id}:`, '--', '@wp_name', name]);
  await tmux(['set-option', '-t', `=${id}:`, '--', '@wp_cwd', cwd]);
  // Claude starts at a prompt (or the folder-trust question): it's your turn until a hook says otherwise.
  const status: Status = { state: 'waiting', detail: '', since: Date.now(), transcript: '' };
  await setStatus(id, status);

  return { id, uid, name, cwd, created: Date.now(), attached: 0, status, todo: Boolean(spec.prompt), note: '', todoType: '', pos: 0 }; // note, todoType, pos: sessions.ts
}

/** Tag a live session with its record's uid (sessions started before records existed). */
export async function setUid(id: string, uid: string): Promise<void> {
  assertId(id);
  await tmux(['set-option', '-t', `=${id}:`, '--', '@wp_uid', uid]);
}

/**
 * The prompt a session started before records existed was started with (the old @wp_todo option),
 * or ''. Read once, when sessions.ts adopts the session.
 */
export async function legacyTodo(id: string): Promise<string> {
  assertId(id);
  try {
    // -v: the raw value (newlines kept); -q: empty instead of an error when unset.
    return (await tmux(['show-options', '-qv', '-t', `=${id}:`, '@wp_todo'])).replace(/\n$/, '');
  } catch {
    return '';
  }
}

/** Change the shown name. The id (and so the page URL) stays the same. */
export async function renameSession(id: string, input: unknown): Promise<string> {
  assertId(id);
  const name = cleanName(input);
  if (!(await sessionExists(id))) throw new HttpError(404, 'session not found');
  await tmux(['set-option', '-t', `=${id}:`, '--', '@wp_name', name]);
  return name;
}

export async function killSession(id: string): Promise<void> {
  assertId(id);
  if (!(await sessionExists(id))) throw new HttpError(404, 'session not found');
  await tmux(['kill-session', '-t', `=${id}`]);
}

// ---------- folder suggestions ----------

/**
 * Recent project folders: the keys of `projects` in ~/.claude.json (absolute paths), ordered by the
 * mtime of their transcript dir in ~/.claude/projects (path with every non-alphanumeric char -> "-").
 */
export function recentFolders(limit = 25): string[] {
  const home = homedir();
  let keys: string[] = [];
  try {
    const json = JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')) as { projects?: Record<string, unknown> };
    keys = Object.keys(json.projects ?? {});
  } catch {
    return [];
  }
  const scored: { path: string; t: number }[] = [];
  for (const p of keys) {
    try {
      if (!statSync(p).isDirectory()) continue;
    } catch {
      continue;
    }
    let t = 0;
    try {
      t = statSync(join(home, '.claude', 'projects', p.replace(/[^a-zA-Z0-9]/g, '-'))).mtimeMs;
    } catch {
      /* no transcripts */
    }
    scored.push({ path: p, t });
  }
  return scored
    .sort((a, b) => b.t - a.t)
    .slice(0, limit)
    .map((s) => s.path);
}
