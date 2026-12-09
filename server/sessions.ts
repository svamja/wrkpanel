import { randomBytes } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { rekey, syncAll, syncSessions, type SyncTarget } from './artifacts.js';
import { db } from './db.js';
import { frontPos } from './order.js';
import { settingsFileFor, type ClaudeTheme } from './settings.js';
import { transcriptOf } from './status.js';
import type { StartMode } from './todoTypes.js';
import * as tmux from './tmux.js';
import { CLAUDE_ID_RE, HttpError, type Session } from './tmux.js';
import { readConversation, type ConversationText } from './transcript.js';

/**
 * Session records: what wrkpanel keeps about a session after its tmux session is gone.
 *
 * tmux holds live state only (the process, the badge, the screen). Each session also gets a row in
 * the database with a stable uid (`s-<hex>`, mirrored in tmux as @wp_uid): its name, folder, how it
 * started, the Claude conversations it ran (transcripts) and how it ended. The tmux id (`wp-<slug>`)
 * is reused once a session ends; the uid never is.
 *
 *   start          startSession(): record inserted as running, then the tmux session is created
 *   adopt          reconcile(): a live session without a record (started before records existed)
 *   end            terminate()             -> terminated
 *                  SessionEnd hook, then the tmux session is gone   -> exited (Claude's reason kept)
 *                  reconcile() finds a running record with no live session -> gone (or exited, if a
 *                  SessionEnd hook came in just before)
 *   resume         resumeSession(): an ended record runs again (`claude --resume` on one of its
 *                  conversations) under the same uid, in a new tmux session; its end info is cleared
 *
 * SessionEnd alone doesn't end a record: /clear (and switching conversations with /resume) fires it
 * too, and the session keeps running. So the hook is only a hint, confirmed by the tmux session going away.
 *
 * Every end runs a last artifact sync from the record's transcripts, so links published in a
 * session's final turn are kept even when no page was open.
 */

export type RecordState = 'running' | 'ended';
export type EndReason = 'terminated' | 'exited' | 'gone';

export interface SessionRecord {
  uid: string;
  tmuxId: string;
  name: string;
  cwd: string;
  origin: 'manual' | 'todo';
  /** The todo's id, for a session started from one (null for one adopted from before records). */
  originRef: string | null;
  /** The first message, for a session started from a todo. */
  prompt: string | null;
  state: RecordState;
  /** Unix ms */
  created: number;
  ended: number | null;
  endReason: EndReason | null;
  /** Claude's SessionEnd reason (prompt_input_exit, logout, other…), when it sent one. */
  endDetail: string | null;
  /** Place among its project's cards on the list page, lowest first (see order.ts). */
  pos: number;
  /** A started todo's type, as sent: name, instructions, start mode ('' = as usual). Null: no type. */
  typeName: string | null;
  typeText: string | null;
  typeMode: string | null;
  /** `claude --model` it was started with (a todo's model); null: Claude's default. Resume uses it again. */
  model: string | null;
}

export interface Conversation {
  claudeSessionId: string;
  transcript: string;
  /** SessionStart source: startup, resume, clear, compact; null when it was only seen in a later hook. */
  source: string | null;
  started: number;
}

const SELECT = `SELECT uid, tmux_id AS tmuxId, name, cwd, origin, origin_ref AS originRef, prompt, state, created,
  ended, end_reason AS endReason, end_detail AS endDetail, pos, type_name AS typeName, type_text AS typeText,
  type_mode AS typeMode, model FROM sessions`;

/** How long after a SessionEnd hook to look whether the tmux session went away. */
const EXIT_CHECK_MS = 2000;
/** How long a SessionEnd hook still explains a session that disappeared. */
const EXIT_HINT_MS = 60_000;
const MAX_REASON = 40;
/** Characters of a todo's note sent with each session for its card (see notePreview). */
const NOTE_PREVIEW = 400;

function byUid(uid: string): SessionRecord | undefined {
  return db().prepare(`${SELECT} WHERE uid = ?`).get(uid) as SessionRecord | undefined;
}

function runningByTmux(id: string): SessionRecord | undefined {
  return db().prepare(`${SELECT} WHERE tmux_id = ? AND state = 'running'`).get(id) as SessionRecord | undefined;
}

function running(): SessionRecord[] {
  return db().prepare(`${SELECT} WHERE state = 'running'`).all() as unknown as SessionRecord[];
}

function newUid(): string {
  return `s-${randomBytes(6).toString('hex')}`;
}

function insert(r: SessionRecord): void {
  db()
    .prepare(
      `INSERT INTO sessions (uid, tmux_id, name, cwd, origin, origin_ref, prompt, state, created, ended, end_reason, end_detail, pos,
         type_name, type_text, type_mode, model)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      r.uid, r.tmuxId, r.name, r.cwd, r.origin, r.originRef, r.prompt, r.state, r.created, r.ended, r.endReason, r.endDetail, r.pos,
      r.typeName, r.typeText, r.typeMode, r.model,
    );
}

// ---------- conversations ----------

/** `<uid>\t<transcript>` pairs already stored, so the 2 s list poll writes nothing new. */
const stored = new Set<string>();

function addConversation(uid: string, claudeSessionId: string, transcript: string, source: string | null): void {
  const key = `${uid}\t${transcript}`;
  if (stored.has(key) && !source) return;
  db()
    .prepare(
      `INSERT INTO conversations (session_uid, claude_session_id, transcript, source, started) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(session_uid, claude_session_id) DO UPDATE SET
         transcript = excluded.transcript, source = COALESCE(conversations.source, excluded.source)`,
    )
    .run(uid, claudeSessionId, transcript, source, Date.now());
  stored.add(key);
}

/** A transcript is `<claude session id>.jsonl`. */
function claudeIdOf(transcript: string): string {
  return basename(transcript, '.jsonl');
}

export function conversationsOf(uid: string): Conversation[] {
  return db()
    .prepare(
      `SELECT claude_session_id AS claudeSessionId, transcript, source, started FROM conversations
       WHERE session_uid = ? ORDER BY started, rowid`,
    )
    .all(uid) as unknown as Conversation[];
}

function target(rec: Pick<SessionRecord, 'uid' | 'cwd'>, current?: string): SyncTarget {
  const transcripts = conversationsOf(rec.uid).map((c) => c.transcript);
  if (current && !transcripts.includes(current)) transcripts.push(current);
  return { uid: rec.uid, cwd: rec.cwd, transcripts };
}

// ---------- ending ----------

/** Records being started or terminated right now: tmux and the database disagree for a moment. */
const busy = new Set<string>();
/** A SessionEnd hook arrived: Claude's reason and when, per uid. */
const exiting = new Map<string, { reason: string; at: number }>();

/** Mark a running record ended and give it a last artifact sync. False if it was no longer running. */
async function end(rec: SessionRecord, reason: EndReason, detail: string | null = null): Promise<boolean> {
  const { changes } = db()
    .prepare(`UPDATE sessions SET state = 'ended', ended = ?, end_reason = ?, end_detail = ? WHERE uid = ? AND state = 'running'`)
    .run(Date.now(), reason, detail, rec.uid);
  exiting.delete(rec.uid);
  for (const key of stored) if (key.startsWith(`${rec.uid}\t`)) stored.delete(key);
  if (!changes) return false;
  try {
    await syncSessions([target(rec)]);
  } catch (err) {
    console.warn(`wrkpanel: last artifact sync of ${rec.uid} failed:`, err);
  }
  return true;
}

/** How a running record whose tmux session disappeared ended. */
function vanished(rec: SessionRecord): Promise<boolean> {
  const hint = exiting.get(rec.uid);
  return hint && Date.now() - hint.at < EXIT_HINT_MS ? end(rec, 'exited', hint.reason) : end(rec, 'gone');
}

/** Records still running under `id` although tmux has no such session (or has a different one). */
async function endStale(id: string, keepUid?: string): Promise<void> {
  const rec = runningByTmux(id);
  if (rec && rec.uid !== keepUid) await vanished(rec);
}

// ---------- lifecycle ----------

export interface StartInput {
  name: unknown;
  cwd: unknown;
  continue?: unknown;
  /** The todo ("title\n\nnote"), kept on the record. Never from the browser: todos.ts builds and checks it. */
  prompt?: string;
  /** What Claude receives as its first message, when it is more than `prompt` (a type's instructions). */
  message?: string;
  /** The todo's type, kept on the record; its mode starts Claude in that permission mode. */
  type?: { name: string; instructions: string; mode: StartMode } | null;
  /** `claude --model` (the todo's model); absent: Claude's default. */
  model?: string;
  /** The todo being started. */
  todoId?: string;
  /** Put the card first among its project's cards (a started todo). Default: last. */
  front?: boolean;
  /** Claude Code's theme (settings.ts claudeTheme()); absent: your own /theme. */
  theme?: ClaudeTheme;
}

/** Start a session: its record goes in first, so hooks from Claude's first second already find it. */
export async function startSession(input: StartInput): Promise<Session> {
  const name = tmux.cleanName(input.name);
  const cwd = tmux.folderPath(input.cwd);
  const id = await tmux.freeId(name);
  const uid = newUid();
  busy.add(uid);
  try {
    await endStale(id); // freeId picked an id no live session has: a record still running under it is stale
    const pos = input.front ? frontPos() : Date.now(); // no await from here to insert: no other card gets it
    const rec: SessionRecord = {
      uid, tmuxId: id, name, cwd,
      origin: input.prompt ? 'todo' : 'manual', originRef: input.todoId ?? null, prompt: input.prompt ?? null,
      state: 'running', created: Date.now(), ended: null, endReason: null, endDetail: null, pos,
      typeName: input.type?.name ?? null, typeText: input.type?.instructions ?? null, typeMode: input.type?.mode ?? null,
      model: input.model || null,
    };
    insert(rec);
    try {
      const session = await tmux.createSession({
        id, uid, name, cwd, continue: input.continue === true, prompt: input.message ?? input.prompt, mode: input.type?.mode,
        model: input.model || undefined, settings: settingsFileFor(input.theme),
      });
      return { ...session, note: notePreview(rec), todoType: rec.typeName ?? '', pos };
    } catch (err) {
      if (await tmux.sessionExists(id)) await tmux.killSession(id).catch(() => {}); // half set up
      db().prepare('DELETE FROM sessions WHERE uid = ?').run(uid);
      throw err;
    }
  } finally {
    busy.delete(uid);
  }
}

/** Terminate: keep the last artifact links, kill the tmux session, end the record. */
export async function terminate(id: string): Promise<void> {
  tmux.assertId(id);
  const rec = runningByTmux(id);
  if (rec) busy.add(rec.uid);
  try {
    if (rec) {
      const current = await tmux.getStatus(id).catch(() => null);
      await syncSessions([target(rec, current?.transcript)]).catch((err) => console.warn('wrkpanel: artifact sync failed:', err));
    }
    await tmux.killSession(id);
    if (rec) await end(rec, 'terminated');
  } finally {
    if (rec) busy.delete(rec.uid);
  }
}

/** Unix ms the transcript was last written, or null when it is gone. */
async function writtenAt(transcript: string): Promise<number | null> {
  try {
    return (await stat(transcript)).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * The conversation to resume: the one asked for (it must be one of the record's), else the one
 * written to last, the way `claude --continue` picks. Its transcript must still be on disk.
 */
async function resumable(uid: string, wanted: unknown): Promise<Conversation> {
  if (wanted !== undefined && wanted !== null && wanted !== '' && typeof wanted !== 'string') {
    throw new HttpError(400, 'conversation must be a string');
  }
  const convs = conversationsOf(uid);
  if (!convs.length) throw new HttpError(400, 'this session has no Claude conversation to resume');
  if (wanted) {
    const conv = convs.find((c) => c.claudeSessionId === wanted);
    if (!conv) throw new HttpError(404, 'no such conversation in this session');
    if ((await writtenAt(conv.transcript)) === null) throw new HttpError(400, 'its transcript is no longer on disk');
    return conv;
  }
  let best: { conv: Conversation; at: number } | null = null;
  for (const conv of convs) {
    const at = await writtenAt(conv.transcript);
    if (at !== null && (!best || at >= best.at)) best = { conv, at };
  }
  if (!best) throw new HttpError(400, 'its transcripts are no longer on disk');
  return best.conv;
}

/**
 * Resume an ended session: the same record runs again, in a new tmux session (its old id may be
 * taken), with `claude --resume` on one of its conversations. The card comes back last among its
 * project's cards, with its name, todo, type and artifacts; the end info is cleared.
 */
export async function resumeSession(uid: string, conversation?: unknown, theme?: ClaudeTheme): Promise<Session> {
  const rec = byUid(uid);
  if (!rec) throw new HttpError(404, 'session not found');
  if (rec.state !== 'ended' || busy.has(uid)) throw new HttpError(409, 'session is already running');
  busy.add(uid); // before any await: a second click can't resume it twice
  try {
    const conv = await resumable(uid, conversation);
    const cwd = tmux.folderPath(rec.cwd);
    const id = await tmux.freeId(rec.name);
    await endStale(id);
    const now = Date.now();
    const { changes } = db()
      .prepare(
        `UPDATE sessions SET state = 'running', tmux_id = ?, created = ?, ended = NULL, end_reason = NULL, end_detail = NULL, pos = ?
         WHERE uid = ? AND state = 'ended'`,
      )
      .run(id, now, now, uid);
    if (!changes) throw new HttpError(409, 'session is already running');
    try {
      const session = await tmux.createSession({
        id, uid, name: rec.name, cwd, continue: false, resume: conv.claudeSessionId, model: rec.model ?? undefined,
        settings: settingsFileFor(theme),
      });
      return { ...session, todo: rec.origin === 'todo', note: notePreview(rec), todoType: rec.typeName ?? '', pos: now };
    } catch (err) {
      if (await tmux.sessionExists(id)) await tmux.killSession(id).catch(() => {}); // half set up
      db()
        .prepare(`UPDATE sessions SET state = 'ended', tmux_id = ?, created = ?, ended = ?, end_reason = ?, end_detail = ?, pos = ? WHERE uid = ?`)
        .run(rec.tmuxId, rec.created, rec.ended, rec.endReason, rec.endDetail, rec.pos, uid);
      throw err;
    }
  } finally {
    busy.delete(uid);
  }
}

export async function rename(id: string, input: unknown): Promise<string> {
  const name = await tmux.renameSession(id, input);
  db().prepare(`UPDATE sessions SET name = ? WHERE tmux_id = ? AND state = 'running'`).run(name, id);
  return name;
}

/** A started todo's prompt back into title and note. A todo title has no newline, so the first blank line splits it. */
function splitPrompt(prompt: string): { title: string; text: string } {
  const cut = prompt.indexOf('\n\n');
  return cut < 0 ? { title: prompt, text: '' } : { title: prompt.slice(0, cut), text: prompt.slice(cut + 2) };
}

/**
 * The start of a record's todo note, for its card. The card shows three lines, so the 2 s list
 * refresh carries this much and not a note of up to 12 KB.
 */
function notePreview(rec: SessionRecord): string {
  if (rec.origin !== 'todo' || !rec.prompt) return '';
  const { text } = splitPrompt(rec.prompt);
  return text.length > NOTE_PREVIEW ? text.slice(0, NOTE_PREVIEW) + '…' : text;
}

export interface StartedTodo {
  title: string;
  text: string;
  /** The todo's type when it started, or null. */
  type: { name: string; instructions: string; mode: string } | null;
  /** The model it was started with, or null for Claude's default. */
  model: string | null;
}

/** The todo a live session was started from, or null. */
export async function sessionTodo(id: string): Promise<StartedTodo | null> {
  tmux.assertId(id);
  const rec = runningByTmux(id);
  if (!rec || !(await tmux.sessionExists(id))) throw new HttpError(404, 'session not found');
  if (rec.origin !== 'todo' || !rec.prompt) return null;
  const type = rec.typeName === null ? null : { name: rec.typeName, instructions: rec.typeText ?? '', mode: rec.typeMode ?? '' };
  return { ...splitPrompt(rec.prompt), type, model: rec.model };
}

// ---------- hooks ----------

interface HookInput {
  hook_event_name?: unknown;
  session_id?: unknown;
  transcript_path?: unknown;
  source?: unknown;
  reason?: unknown;
}

function short(v: unknown): string | null {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v) ? v.slice(0, MAX_REASON) : null;
}

/**
 * What the record keeps from a hook: the conversation (Claude's session_id and transcript), and a
 * SessionEnd as a hint that Claude is exiting. A session with no record yet (from before records
 * existed) is skipped; reconcile() adopts it.
 */
export function onHook(id: string, body: unknown): void {
  const rec = runningByTmux(id);
  if (!rec || typeof body !== 'object' || body === null) return;
  const input = body as HookInput;
  const transcript = transcriptOf(input);
  if (transcript) {
    const sid = typeof input.session_id === 'string' && CLAUDE_ID_RE.test(input.session_id) ? input.session_id : claudeIdOf(transcript);
    addConversation(rec.uid, sid, transcript, input.hook_event_name === 'SessionStart' ? short(input.source) : null);
  }
  if (input.hook_event_name === 'SessionEnd') {
    exiting.set(rec.uid, { reason: short(input.reason) ?? 'other', at: Date.now() });
    // The hook runs before Claude exits: look again once it has had time to go.
    setTimeout(() => {
      void (async () => {
        if (runningByTmux(id)?.uid !== rec.uid || busy.has(rec.uid)) return;
        if (!(await tmux.sessionExists(id))) await vanished(rec);
      })().catch((err) => console.warn('wrkpanel: exit check failed:', err));
    }, EXIT_CHECK_MS).unref();
  }
}

// ---------- reconcile ----------

/** One reconcile at a time, so two list requests can't adopt the same session twice. */
let queue: Promise<unknown> = Promise.resolve();

/** Give a live session from before records existed a record, and tag it with the uid. */
async function adopt(s: Session): Promise<SessionRecord> {
  const uid = s.uid || newUid(); // a uid with no row: the database was reset; keep the uid tmux has
  await endStale(s.id, uid);
  const prompt = (await tmux.legacyTodo(s.id)) || null;
  const rec: SessionRecord = {
    uid, tmuxId: s.id, name: s.name, cwd: s.cwd,
    origin: prompt ? 'todo' : 'manual', originRef: null, prompt,
    state: 'running', created: s.created, ended: null, endReason: null, endDetail: null, pos: s.created,
    typeName: null, typeText: null, typeMode: null, model: null,
  };
  insert(rec);
  if (!s.uid) await tmux.setUid(s.id, uid).catch(() => {}); // gone already: the next reconcile ends it
  await rekey(`${s.id}@${s.created}`, uid); // its artifact links, kept under the pre-record key
  return rec;
}

async function reconcileLocked(live: Session[]): Promise<Session[]> {
  const seen = new Set<string>();
  for (const s of live) {
    let rec = s.uid ? byUid(s.uid) : undefined;
    if (!rec) {
      rec = await adopt(s);
    } else if (rec.state === 'ended') {
      // Marked ended while still alive (a reconcile raced its start): it is running after all.
      await endStale(s.id, rec.uid);
      db().prepare(`UPDATE sessions SET state = 'running', ended = NULL, end_reason = NULL, end_detail = NULL WHERE uid = ?`).run(rec.uid);
      rec = { ...rec, state: 'running', ended: null, endReason: null, endDetail: null };
    }
    seen.add(rec.uid);
    s.uid = rec.uid;
    s.todo = rec.origin === 'todo';
    s.note = notePreview(rec);
    s.todoType = rec.typeName ?? '';
    s.pos = rec.pos;
    const t = s.status?.transcript;
    if (t) addConversation(rec.uid, claudeIdOf(t), t, null); // also covers sessions adopted mid-conversation
  }
  for (const rec of running()) {
    if (!seen.has(rec.uid) && !busy.has(rec.uid)) await vanished(rec);
  }
  const now = Date.now();
  for (const [uid, hint] of exiting) if (now - hint.at > EXIT_HINT_MS) exiting.delete(uid);
  return live;
}

/**
 * Bring the records in line with what tmux has: adopt live sessions without one, end running ones
 * whose session is gone. Fills `uid`, `todo`, `note`, `todoType` and `pos` on the sessions and returns them.
 */
export function reconcile(live: Session[]): Promise<Session[]> {
  const run = queue.then(() => reconcileLocked(live));
  queue = run.catch(() => {});
  return run;
}

// ---------- artifact sync ----------

/** Read new transcript lines of every live session (reconciled, so each has a uid). */
export function syncLive(sessions: Session[]): Promise<void> {
  return syncAll(sessions.filter((s) => s.uid).map((s) => target({ uid: s.uid, cwd: s.cwd }, s.status?.transcript)));
}

/** The same for one live session (after a turn, or for the terminal bar's poll). */
export function syncOne(s: Session): Promise<void> {
  const rec = s.uid ? byUid(s.uid) : runningByTmux(s.id);
  return rec ? syncSessions([target(rec, s.status?.transcript)]) : Promise.resolve();
}

// ---------- history ----------

export interface EndedSession extends SessionRecord {
  conversations: Conversation[];
}

/**
 * Holds `cwd` (the folder itself or anything inside it). `col` is a trusted column expression; the
 * folder is bound as `$p`.
 */
const INSIDE = (col: string) => `(cwd = ${col} OR substr(cwd, 1, length(${col}) + 1) = ${col} || '/')`;

/**
 * Ended sessions in one project, the way the list groups live ones: the folder or anything in it,
 * except what a deeper (nested) project holds.
 */
const IN_PROJECT = `state = 'ended' AND ${INSIDE('$p')}
  AND NOT EXISTS (SELECT 1 FROM projects q WHERE length(q.path) > length($p) AND ${INSIDE('q.path')})`;

/** Ended sessions, latest first; with `project`, only those that belong to it (see IN_PROJECT). */
export function listEnded(project?: string, limit = 100): { sessions: EndedSession[]; total: number } {
  const where = project ? IN_PROJECT : `state = 'ended'`;
  const params: Record<string, string> = project ? { p: project } : {};
  const rows = db().prepare(`${SELECT} WHERE ${where} ORDER BY ended DESC LIMIT $limit`).all({ ...params, limit }) as unknown as SessionRecord[];
  const { n } = db().prepare(`SELECT count(*) AS n FROM sessions WHERE ${where}`).get(params) as { n: number };
  return { sessions: rows.map((r) => ({ ...r, conversations: conversationsOf(r.uid) })), total: n };
}

export interface SessionView extends SessionRecord {
  conversations: (Conversation & ConversationText)[];
}

/**
 * One record and what its conversations said, read from their transcripts: the read-only view of an
 * ended session. A running record comes back without them (state 'running'): the page switches to its terminal.
 */
export async function sessionView(uid: string): Promise<SessionView> {
  const rec = byUid(uid);
  if (!rec) throw new HttpError(404, 'session not found');
  if (rec.state === 'running') return { ...rec, conversations: [] };
  const conversations = await Promise.all(conversationsOf(uid).map(async (c) => ({ ...c, ...(await readConversation(c.transcript)) })));
  return { ...rec, conversations };
}
