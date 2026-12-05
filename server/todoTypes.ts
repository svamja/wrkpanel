import { randomBytes } from 'node:crypto';
import { db, transaction } from './db.js';
import { HttpError } from './tmux.js';

/**
 * Todo types: prebuilt instructions that go with a todo. A type has a name, instructions (added to the
 * todo's prompt when it starts, after the title and note) and a start mode (`claude --permission-mode`;
 * '' starts Claude as usual). At most one type is the default for new todos; none means new todos
 * start with no type ("None"). A todo keeps only the type's id, so editing a type changes the todos
 * not started yet; the session record keeps what was sent. Deleting a type moves its todos to None.
 */
export type StartMode = '' | 'plan' | 'auto' | 'acceptEdits';
export const START_MODES: readonly StartMode[] = ['', 'plan', 'auto', 'acceptEdits'];

export interface TodoType {
  /** `y-` + 12 hex chars. */
  id: string;
  name: string;
  instructions: string;
  mode: StartMode;
  isDefault: boolean;
  /** List order, lowest first. */
  pos: number;
}

const TYPE_ID_RE = /^y-[0-9a-f]{12}$/;
const MAX_NAME = 40;
/** Bytes. The todo's own text and these share the 12 KB prompt limit (todos.ts). */
export const MAX_INSTRUCTIONS = 8_000;

const SELECT = 'SELECT id, name, instructions, mode, is_default AS isDefault, pos FROM todo_types';

type Row = Omit<TodoType, 'isDefault'> & { isDefault: number };
const fromRow = (r: Row): TodoType => ({ ...r, isDefault: r.isDefault === 1 });

export function listTypes(): TodoType[] {
  return (db().prepare(`${SELECT} ORDER BY pos, id`).all() as unknown as Row[]).map(fromRow);
}

function get(id: string): TodoType | undefined {
  const r = db().prepare(`${SELECT} WHERE id = ?`).get(id) as Row | undefined;
  return r && fromRow(r);
}

/** The type with this id, or null for none (or one deleted since). */
export function typeOf(id: string | null): TodoType | null {
  return (id && get(id)) || null;
}

/** The default type's id, or null when new todos start with no type. */
export function defaultTypeId(): string | null {
  const r = db().prepare('SELECT id FROM todo_types WHERE is_default = 1').get() as { id: string } | undefined;
  return r?.id ?? null;
}

/**
 * A todo's `type` from the browser: an existing type's id, or '' / null for none. Throws 400 for
 * anything else (a type deleted meanwhile, too: better to say so than to quietly drop it).
 */
export function resolveTypeId(input: unknown): string | null {
  if (input === null || input === '') return null;
  if (typeof input !== 'string' || !TYPE_ID_RE.test(input) || !get(input)) throw new HttpError(400, 'that task type does not exist (any more)');
  return input;
}

function assertTypeId(id: string): void {
  if (!TYPE_ID_RE.test(id)) throw new HttpError(400, 'invalid task type id');
}

interface TypeInput {
  name?: unknown;
  instructions?: unknown;
  mode?: unknown;
  isDefault?: unknown;
}

function clean(input: TypeInput, self?: string): { name: string; instructions: string; mode: StartMode } {
  if (typeof input.name !== 'string') throw new HttpError(400, 'name is required');
  const name = input.name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) throw new HttpError(400, 'name is required');
  if (name.length > MAX_NAME) throw new HttpError(400, `name is longer than ${MAX_NAME} characters`);
  if (/^none$/i.test(name)) throw new HttpError(400, '"None" is taken: it means a task with no type');
  const dupe = db().prepare('SELECT id FROM todo_types WHERE lower(name) = lower(?) AND id != ?').get(name, self ?? '');
  if (dupe) throw new HttpError(400, `there is already a type named "${name}"`);
  if (input.instructions !== undefined && typeof input.instructions !== 'string') throw new HttpError(400, 'instructions must be a string');
  const instructions = (input.instructions ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .trim();
  if (Buffer.byteLength(instructions) > MAX_INSTRUCTIONS) {
    throw new HttpError(400, `instructions are too long (max ${MAX_INSTRUCTIONS / 1000} KB)`);
  }
  const mode = input.mode ?? '';
  if (!START_MODES.includes(mode as StartMode)) throw new HttpError(400, `mode must be one of: ${START_MODES.filter(Boolean).join(', ')}, or empty`);
  return { name, instructions, mode: mode as StartMode };
}

function markDefault(id: string | null): void {
  db().prepare('UPDATE todo_types SET is_default = 0 WHERE is_default = 1').run();
  if (id) db().prepare('UPDATE todo_types SET is_default = 1 WHERE id = ?').run(id);
}

export function addType(input: TypeInput): TodoType {
  const t = clean(input);
  const id = `y-${randomBytes(6).toString('hex')}`;
  transaction(() => {
    db().prepare('INSERT INTO todo_types (id, name, instructions, mode, is_default, pos) VALUES (?, ?, ?, ?, 0, ?)').run(id, t.name, t.instructions, t.mode, Date.now()); // last
    if (input.isDefault === true) markDefault(id);
  });
  return get(id)!;
}

/** `isDefault`: true makes it the default, false stops it being one (new todos then get None); absent leaves it. */
export function updateType(id: string, input: TypeInput): TodoType {
  assertTypeId(id);
  if (!get(id)) throw new HttpError(404, 'task type not found');
  const t = clean(input, id);
  transaction(() => {
    db().prepare('UPDATE todo_types SET name = ?, instructions = ?, mode = ? WHERE id = ?').run(t.name, t.instructions, t.mode, id);
    if (input.isDefault === true) markDefault(id);
    else if (input.isDefault === false) db().prepare('UPDATE todo_types SET is_default = 0 WHERE id = ?').run(id);
  });
  return get(id)!;
}

/** Delete a type; its todos move to None. */
export function removeType(id: string): void {
  assertTypeId(id);
  transaction(() => {
    if (!db().prepare('DELETE FROM todo_types WHERE id = ?').run(id).changes) throw new HttpError(404, 'task type not found');
    db().prepare('UPDATE todos SET type = NULL WHERE type = ?').run(id);
  });
}

/** The type new todos get: an id, or null / '' for none. */
export function setDefaultType(input: unknown): void {
  const id = resolveTypeId(input);
  transaction(() => markDefault(id));
}
