import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { db, transaction } from './db.js';

/**
 * Artifact links: the claude.ai artifacts (pages, docs) a session published, updated, read or opened.
 * Claude's transcript holds every tool call and its result, so the links are read from there:
 *
 *   assistant entry: tool_use {id, name: "Artifact" | "ArtifactData" | "ArtifactComments" | mcp__…Claude_Docs__…, input}
 *   user entry:      tool_result {tool_use_id, is_error}, plus the entry's `toolUseResult` (structured result)
 *
 * The URL comes from the call's `input.url` (the artifact it acts on) or from its result (a new publish
 * returns `url`, `title`, `artifact_id`; a doc returns `frame.artifactUrl`). Quickstart, type listings
 * and `type_url` / `from_url` are templates or sources, not the session's own artifacts, so they're skipped.
 *
 * Every link found is kept in wrkpanel's database (db.ts), one row per artifact, with the folders and
 * session records that touched it. A session shows its own; a project shows every artifact any
 * session in its folder ever touched, so that list keeps growing after the sessions end.
 *
 * One artifact can show up under two URLs (claude.ai/artifact/<short id> and
 * claude.ai/code/artifact/<uuid>); results that name its uuid merge them into one record.
 */

export interface ArtifactLink {
  /** Canonical claude.ai URL; the record's identity. */
  url: string;
  /** claude.ai's internal id, when a result named it. Merges the two URL forms. */
  uuid?: string;
  /** Last title seen; '' until a result names it. */
  title: string;
  /** Unix ms of the first and the latest tool call that touched it. */
  first: number;
  last: number;
  /** Folders (session cwds) it was touched from. Projects are matched against these. */
  cwds: string[];
  /**
   * Session records that touched it, by uid. Links kept before session records existed hold
   * `<tmux id>@<created>` keys instead; rekey() turns a live one into its uid.
   */
  sessions: string[];
  /** Deleted with the Artifact tool: kept so a rescan doesn't bring it back, never shown. */
  deleted?: boolean;
}

/** What the list page gets: no uuid / session keys. */
export interface ArtifactView {
  url: string;
  title: string;
  first: number;
  last: number;
  cwds: string[];
}

/** One link found in a transcript. */
interface Found {
  url?: string;
  uuid?: string;
  title?: string;
  at: number;
  deleted?: boolean;
}

interface ToolUse {
  name: string;
  input: Record<string, unknown>;
}

const MAX_SESSIONS_PER_LINK = 50;
const MAX_TITLE = 200;
const CHUNK = 1024 * 1024;

const TOOL_RE = /^Artifact(Data|Comments)?$|^mcp__.*(artifact|claude_docs)/i;
const DOCS_RE = /claude_docs/i;
const URL_RE = /^https?:\/\/claude\.ai\/(code\/)?artifact\/([A-Za-z0-9_-]{6,64})(?=$|[/?#])/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** claude.ai/artifact/X or claude.ai/code/artifact/X, without query, hash or trailing path. */
export function canonicalUrl(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  const m = input.match(URL_RE);
  return m ? `https://claude.ai/${m[1] ?? ''}artifact/${m[2]}` : undefined;
}

function uuidOf(input: unknown): string | undefined {
  return typeof input === 'string' && UUID_RE.test(input) ? input.toLowerCase() : undefined;
}

/** A code/artifact/<uuid> URL names the uuid itself. */
function uuidOfUrl(url: string | undefined): string | undefined {
  const m = url?.match(/\/code\/artifact\/([^/]+)$/);
  return m ? uuidOf(m[1]) : undefined;
}

function cleanTitle(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  const t = input.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
  return t || undefined;
}

function obj(v: unknown): Record<string, unknown> | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((c) => (typeof obj(c)?.text === 'string' ? (obj(c)!.text as string) : '')).join('\n');
}

/** A JSON string literal's body (`a\"b`) back to text. */
function unescapeJson(s: string): string | undefined {
  try {
    return JSON.parse(`"${s}"`) as string;
  } catch {
    return undefined;
  }
}

/**
 * The link one finished tool call points at, or null. `result` is the entry's `toolUseResult`,
 * `text` the tool_result's text.
 */
export function linkOf(use: ToolUse, result: unknown, text: string, at: number): Found | null {
  const input = use.input;
  if (use.name === 'Artifact' && (input.action === 'quickstart' || (input.action === 'list' && !input.url))) return null;

  const r = obj(result);
  const read = obj(r?.read);
  const fileRead = obj(r?.file_read);
  let url = canonicalUrl(input.url) ?? canonicalUrl(r?.url) ?? canonicalUrl(read?.url) ?? canonicalUrl(fileRead?.url) ?? canonicalUrl(obj(r?.written)?.url);
  let uuid = uuidOf(r?.artifact_id) ?? uuidOf(obj(r?.artifactRead)?.slug);
  let title = cleanTitle(r?.title) ?? cleanTitle(read?.title) ?? cleanTitle(fileRead?.title);

  if (DOCS_RE.test(use.name)) {
    // Docs results are JSON text; the doc's link is in `frame`, its name in `value.name` (a read) or
    // in the create call's input.
    const container = obj(input.container);
    const ref = obj(input.ref);
    const docId = container?.id ?? (ref?.object === 'project' ? ref.id : undefined); // short id or uuid
    url ??= canonicalUrl(text.match(/"artifactUrl":"(https:\/\/claude\.ai\/[^"]+)"/)?.[1]);
    uuid ??= uuidOf(text.match(/"frame":\{"slug":"([0-9a-f-]{36})"/)?.[1]) ?? uuidOf(docId);
    title ??= cleanTitle(obj(container?.create)?.name);
    const name = text.match(/"value":\{"name":"((?:[^"\\]|\\.)*)"/)?.[1];
    title ??= name === undefined ? undefined : cleanTitle(unescapeJson(name));
    if (!url && !uuid && typeof docId === 'string') url = canonicalUrl(`https://claude.ai/artifact/${docId}`); // by its short id
  }

  uuid ??= uuidOfUrl(url);
  if (!url && !uuid) return null;
  const deleted = use.name === 'Artifact' && input.action === 'delete' && input.path === undefined;
  return { url, uuid, title, at, ...(deleted ? { deleted } : {}) };
}

// ---------- reading transcripts ----------

/** How far each transcript has been read, so a refresh reads only what Claude appended since. */
interface FileScan {
  offset: number;
  decoder: StringDecoder;
  /** The last, unfinished line. */
  carry: string;
  /** Artifact tool calls waiting for their result, by tool_use id. */
  pending: Map<string, ToolUse>;
}

const scans = new Map<string, FileScan>();

function newScan(): FileScan {
  return { offset: 0, decoder: new StringDecoder('utf8'), carry: '', pending: new Map() };
}

function handleLine(line: string, scan: FileScan, out: Found[]): void {
  // Most lines are other tools' output: only parse the ones that can matter.
  if (!/rtifact|Claude_Docs/.test(line) && ![...scan.pending.keys()].some((id) => line.includes(id))) return;
  let entry: { type?: unknown; timestamp?: unknown; message?: { content?: unknown }; toolUseResult?: unknown };
  try {
    entry = JSON.parse(line);
  } catch {
    return;
  }
  const content = entry.message?.content;
  if (!Array.isArray(content)) return;
  if (entry.type === 'assistant') {
    for (const b of content) {
      const block = obj(b);
      if (block?.type !== 'tool_use' || typeof block.id !== 'string' || typeof block.name !== 'string') continue;
      if (TOOL_RE.test(block.name)) scan.pending.set(block.id, { name: block.name, input: obj(block.input) ?? {} });
    }
  } else if (entry.type === 'user') {
    for (const b of content) {
      const block = obj(b);
      if (block?.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      const use = scan.pending.get(block.tool_use_id);
      if (!use) continue;
      scan.pending.delete(block.tool_use_id);
      if (block.is_error === true) continue;
      const t = Date.parse(typeof entry.timestamp === 'string' ? entry.timestamp : '');
      const found = linkOf(use, entry.toolUseResult, resultText(block.content), Number.isFinite(t) ? t : Date.now());
      if (found) out.push(found);
    }
  }
}

/** Links in the part of `path` not read yet. A missing file gives nothing; a shrunk one is read again. */
async function scanFile(path: string): Promise<Found[]> {
  let scan = scans.get(path) ?? newScan();
  scans.set(path, scan);
  const out: Found[] = [];
  let fh;
  try {
    fh = await open(path, 'r');
  } catch {
    return out;
  }
  try {
    const size = (await fh.stat()).size;
    if (size < scan.offset) {
      scan = newScan(); // replaced or truncated
      scans.set(path, scan);
    }
    const buf = Buffer.alloc(Math.min(CHUNK, Math.max(1, size - scan.offset)));
    while (scan.offset < size) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, size - scan.offset), scan.offset);
      if (!bytesRead) break;
      scan.offset += bytesRead;
      const lines = (scan.carry + scan.decoder.write(buf.subarray(0, bytesRead))).split('\n');
      scan.carry = lines.pop() ?? '';
      for (const line of lines) handleLine(line, scan, out);
    }
  } finally {
    await fh.close();
  }
  return out;
}

/** A transcript and its subagents' transcripts (`<transcript>/subagents/*.jsonl`). */
async function transcriptFiles(transcript: string): Promise<string[]> {
  const files = [transcript];
  const dir = join(transcript.replace(/\.jsonl$/, ''), 'subagents');
  try {
    for (const f of await readdir(dir)) if (f.endsWith('.jsonl')) files.push(join(dir, f));
  } catch {
    /* no subagents */
  }
  return files;
}

// ---------- the store ----------

/** Every row, loaded once; record() changes it in place and save() writes it back. */
let cache: ArtifactLink[] | null = null;

interface Row {
  url: string;
  uuid: string | null;
  title: string;
  first: number;
  last: number;
  cwds: string;
  sessions: string;
  deleted: number;
}

function strings(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function load(): ArtifactLink[] {
  if (cache) return cache;
  const rows = db().prepare('SELECT url, uuid, title, first, last, cwds, sessions, deleted FROM artifacts').all() as unknown as Row[];
  cache = rows.map((r) => ({
    url: r.url,
    ...(r.uuid ? { uuid: r.uuid } : {}),
    title: r.title,
    first: r.first,
    last: r.last,
    cwds: strings(r.cwds),
    sessions: strings(r.sessions),
    ...(r.deleted ? { deleted: true } : {}),
  }));
  return cache;
}

/** Write the whole list: rows for links merged away are deleted. One transaction. */
function save(links: ArtifactLink[]): void {
  transaction(() => {
    const d = db();
    const upsert = d.prepare(
      `INSERT INTO artifacts (url, uuid, title, first, last, cwds, sessions, deleted) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(url) DO UPDATE SET uuid = excluded.uuid, title = excluded.title, first = excluded.first,
         last = excluded.last, cwds = excluded.cwds, sessions = excluded.sessions, deleted = excluded.deleted`,
    );
    const keep = new Set<string>();
    for (const a of links) {
      keep.add(a.url);
      upsert.run(a.url, a.uuid ?? null, a.title, a.first, a.last, JSON.stringify(a.cwds), JSON.stringify(a.sessions), a.deleted ? 1 : 0);
    }
    const del = d.prepare('DELETE FROM artifacts WHERE url = ?');
    for (const { url } of d.prepare('SELECT url FROM artifacts').all() as { url: string }[]) if (!keep.has(url)) del.run(url);
  });
}

function addUnique(list: string[], value: string, max = Infinity): boolean {
  if (list.includes(value)) return false;
  list.push(value);
  if (list.length > max) list.splice(0, list.length - max);
  return true;
}

/** Fold `b` into `a` (the same artifact under two URLs). */
function merge(a: ArtifactLink, b: ArtifactLink): void {
  a.uuid ??= b.uuid;
  if (b.title && (!a.title || b.last > a.last)) a.title = b.title;
  a.first = Math.min(a.first, b.first);
  a.last = Math.max(a.last, b.last);
  for (const c of b.cwds) addUnique(a.cwds, c);
  for (const s of b.sessions) addUnique(a.sessions, s, MAX_SESSIONS_PER_LINK);
  if (b.deleted) a.deleted = true;
}

/** Add links found in a session's transcript. Returns whether anything changed. */
export function record(links: ArtifactLink[], found: Found[], sessionKey: string, cwd: string): boolean {
  let changed = false;
  for (const f of found) {
    let a = (f.url && links.find((x) => x.url === f.url)) || (f.uuid && links.find((x) => x.uuid === f.uuid)) || undefined;
    if (!a) {
      if (!f.url) continue; // a uuid we have no link for yet (a doc edit before any result named its URL)
      a = { url: f.url, ...(f.uuid ? { uuid: f.uuid } : {}), title: '', first: f.at, last: f.at, cwds: [], sessions: [] };
      links.push(a);
      changed = true;
    }
    if (f.uuid && !a.uuid) {
      a.uuid = f.uuid;
      changed = true;
    }
    // This result ties a URL to a uuid that another record holds: they are one artifact.
    const twin = f.uuid ? links.find((x) => x !== a && (x.uuid === f.uuid || (f.url && x.url === f.url))) : undefined;
    if (twin) {
      merge(a, twin);
      links.splice(links.indexOf(twin), 1);
      changed = true;
    }
    // Show the short claude.ai/artifact/<id> form once a result names it.
    if (f.url && a.url !== f.url && !f.url.includes('/code/') && !links.some((x) => x.url === f.url)) {
      a.url = f.url;
      changed = true;
    }
    if (f.title && f.title !== a.title && (!a.title || f.at >= a.last)) {
      a.title = f.title;
      changed = true;
    }
    if (f.at < a.first) {
      a.first = f.at;
      changed = true;
    }
    if (f.at > a.last) {
      a.last = f.at;
      changed = true;
    }
    if (f.deleted && !a.deleted) {
      a.deleted = true;
      changed = true;
    }
    if (cwd && addUnique(a.cwds, cwd)) changed = true;
    if (addUnique(a.sessions, sessionKey, MAX_SESSIONS_PER_LINK)) changed = true;
  }
  return changed;
}

// ---------- sessions ----------

/** One session record to read: its uid, its folder, and every transcript it has used. */
export interface SyncTarget {
  uid: string;
  cwd: string;
  /** Main transcripts (one per conversation: a new one after /clear). Subagent files are found from these. */
  transcripts: string[];
}

/** One sync at a time: scans and store writes never interleave. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

async function syncLocked(targets: SyncTarget[]): Promise<void> {
  const links = load();
  let changed = false;
  for (const t of targets) {
    for (const transcript of t.transcripts) {
      for (const file of await transcriptFiles(transcript)) {
        if (record(links, await scanFile(file), t.uid, t.cwd)) changed = true;
      }
    }
  }
  if (changed) save(links);
}

/** Read new transcript lines of these sessions and keep the links found. */
export function syncSessions(targets: SyncTarget[]): Promise<void> {
  return serial(() => syncLocked(targets));
}

/**
 * Like syncSessions for every live session, then forget the read positions of transcripts no live
 * session uses any more (an ended session got its final sync when it ended).
 */
export function syncAll(targets: SyncTarget[]): Promise<void> {
  return serial(async () => {
    await syncLocked(targets);
    const used = new Set(targets.flatMap((t) => t.transcripts));
    for (const path of scans.keys()) {
      const main = path.replace(/\/subagents\/[^/]+\.jsonl$/, '.jsonl');
      if (!used.has(main)) scans.delete(path);
    }
  });
}

/**
 * A live session from before session records got its uid: its links, kept under the old
 * `<tmux id>@<created>` key, now point at the record instead.
 */
export function rekey(oldKey: string, uid: string): Promise<void> {
  return serial(async () => {
    const links = load();
    let changed = false;
    for (const a of links) {
      const i = a.sessions.indexOf(oldKey);
      if (i < 0) continue;
      if (a.sessions.includes(uid)) a.sessions.splice(i, 1);
      else a.sessions[i] = uid;
      changed = true;
    }
    if (changed) save(links);
  });
}

function view(a: ArtifactLink): ArtifactView {
  return { url: a.url, title: a.title, first: a.first, last: a.last, cwds: a.cwds };
}

/** All artifacts, latest first. The page groups them under projects by `cwds`. */
export function listArtifacts(): ArtifactView[] {
  return load()
    .filter((a) => !a.deleted)
    .sort((a, b) => b.last - a.last)
    .map(view);
}

/** The artifacts one session record touched, latest first. */
export function artifactsOf(uid: string): ArtifactView[] {
  if (!uid) return [];
  return load()
    .filter((a) => !a.deleted && a.sessions.includes(uid))
    .sort((a, b) => b.last - a.last)
    .map(view);
}
