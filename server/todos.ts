import { randomBytes } from 'node:crypto';
import { db } from './db.js';
import { startSession } from './sessions.js';
import type { ClaudeTheme } from './settings.js';
import { defaultTypeId, resolveTypeId, typeOf, type TodoType } from './todoTypes.js';
import { HttpError, type Session } from './tmux.js';

/**
 * A todo is a parked session: a title and a note kept under a project. Starting it (▶) opens a new
 * session in the project's folder, named after the title, with title + text as Claude's first prompt;
 * the todo leaves the list and its prompt is kept on the session record instead (ⓘ on its card). A
 * recurring todo stays on the list after a start, so it can start more sessions. Kept
 * in wrkpanel's database (db.ts). Removing a project leaves its todos there; they show again if the
 * project is added back.
 *
 * A todo can have a type (todoTypes.ts): its instructions go after the title and note in the first
 * prompt, and its start mode picks Claude's permission mode. The type is read when the todo starts.
 */
export interface Todo {
  /** `t-` + 12 hex chars. */
  id: string;
  /** The project's folder (Project.path). */
  project: string;
  title: string;
  text: string;
  /** Unix ms */
  created: number;
  /** Place among the project's cards (sessions and todos), lowest first; see order.ts. */
  pos: number;
  /** Its todo type's id, or null for none. */
  type: string | null;
  /** That type's name (null for none), for the card. */
  typeName: string | null;
  /** Stays on the list after ▶ Start, so it can start more sessions. */
  recurring: boolean;
}

const TODO_ID_RE = /^t-[0-9a-f]{12}$/;
/**
 * The prompt travels as an argument of `tmux new-session`, and tmux refuses a command over ~16 KB
 * ("command too long"). Leave room for the rest of that command.
 */
const MAX_PROMPT_BYTES = 12_000;
const MAX_TITLE = 120;

const COLS = 'id, project, title, text, created, pos, type, recurring';
const SELECT = `SELECT t.id, t.project, t.title, t.text, t.created, t.pos, y.id AS type, y.name AS typeName, t.recurring
  FROM todos t LEFT JOIN todo_types y ON y.id = t.type`;

type Row = Omit<Todo, 'recurring'> & { recurring: number };
const fromRow = (r: Row): Todo => ({ ...r, recurring: r.recurring === 1 });

function get(id: string): Todo | undefined {
  const r = db().prepare(`${SELECT} WHERE t.id = ?`).get(id) as Row | undefined;
  return r && fromRow(r);
}

function insert(t: Todo): void {
  db()
    .prepare(`INSERT INTO todos (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(t.id, t.project, t.title, t.text, t.created, t.pos, t.type, t.recurring ? 1 : 0);
}

/** The todo itself, as kept on the session record: "title" or "title\n\ntext". */
function promptOf(t: Pick<Todo, 'title' | 'text'>): string {
  return t.text ? `${t.title}\n\n${t.text}` : t.title;
}

/** What Claude receives as its first message: the todo, then its type's instructions. */
function messageOf(t: Pick<Todo, 'title' | 'text'>, type: TodoType | null): string {
  const prompt = promptOf(t);
  return type?.instructions ? `${prompt}\n\n---\nHow to work on this:\n\n${type.instructions}` : prompt;
}

function assertFits(t: Pick<Todo, 'title' | 'text'>, type: TodoType | null): void {
  if (Buffer.byteLength(messageOf(t, type)) <= MAX_PROMPT_BYTES) return;
  throw new HttpError(400, `task is too long (max ${MAX_PROMPT_BYTES / 1000} KB${type?.instructions ? `, with the "${type.name}" instructions` : ''})`);
}

type TodoInput = { title?: unknown; text?: unknown; type?: unknown; recurring?: unknown };

/** `recurring` from the browser: a boolean, or left out (`fallback`). */
function recurringOf(input: TodoInput, fallback: boolean): boolean {
  if (input.recurring === undefined) return fallback;
  if (typeof input.recurring !== 'boolean') throw new HttpError(400, 'recurring must be true or false');
  return input.recurring;
}

/** Title and text from the browser: control characters stripped (newlines and tabs kept in the text). */
function clean(input: TodoInput): { title: string; text: string } {
  if (typeof input.title !== 'string') throw new HttpError(400, 'title is required');
  const title = input.title.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!title) throw new HttpError(400, 'title is required');
  if (title.length > MAX_TITLE) throw new HttpError(400, `title is longer than ${MAX_TITLE} characters`);
  if (input.text !== undefined && typeof input.text !== 'string') throw new HttpError(400, 'text must be a string');
  const text = (input.text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .trim();
  return { title, text };
}

function assertTodoId(id: string): void {
  if (!TODO_ID_RE.test(id)) throw new HttpError(400, 'invalid task id');
}

/** Todos in card order (pos); the page merges them with the sessions by pos. */
export function listTodos(): Todo[] {
  return (db().prepare(`${SELECT} ORDER BY t.pos, t.created, t.id`).all() as unknown as Row[]).map(fromRow);
}

/**
 * `project` must be a project path from the list; the caller checks that. `type`: a type id, or
 * null / '' for none; left out, the todo gets the default type. `recurring` left out: not recurring.
 */
export function addTodo(project: string, input: TodoInput): Todo {
  const now = Date.now();
  const fields = clean(input);
  const type = input.type === undefined ? defaultTypeId() : resolveTypeId(input.type);
  const recurring = recurringOf(input, false);
  assertFits(fields, typeOf(type));
  const id = `t-${randomBytes(6).toString('hex')}`;
  insert({ id, project, ...fields, created: now, pos: now, type, typeName: null, recurring }); // last
  return get(id)!;
}

/** `type` or `recurring` left out keeps the todo's own. */
export function updateTodo(id: string, input: TodoInput): Todo {
  assertTodoId(id);
  const old = get(id);
  if (!old) throw new HttpError(404, 'task not found');
  const { title, text } = clean(input);
  const type = input.type === undefined ? old.type : resolveTypeId(input.type);
  const recurring = recurringOf(input, old.recurring);
  assertFits({ title, text }, typeOf(type));
  const { changes } = db()
    .prepare('UPDATE todos SET title = ?, text = ?, type = ?, recurring = ? WHERE id = ?')
    .run(title, text, type, recurring ? 1 : 0, id);
  if (!changes) throw new HttpError(404, 'task not found');
  return get(id)!;
}

export function removeTodo(id: string): void {
  assertTodoId(id);
  const { changes } = db().prepare('DELETE FROM todos WHERE id = ?').run(id);
  if (!changes) throw new HttpError(404, 'task not found');
}

/**
 * Start a todo: a new session in its project folder with the todo (and its type's instructions) as
 * the first prompt, in its type's start mode. The type is read now, so an edit to it since the todo
 * was saved counts; one that makes the prompt too long stops the start with a 400. The todo is
 * deleted before the (slow) tmux calls, so a double click or a second tab can't start it twice, and
 * put back if the session fails to start. A recurring todo is left as it is (each start is a new
 * session; the page disables ▶ while one starts). The session's card goes first in the project.
 * `cont`: start in the folder's last conversation (`claude --continue`), with the todo as the next message.
 */
export async function startTodo(id: string, theme?: ClaudeTheme, cont = false): Promise<Session> {
  assertTodoId(id);
  const todo = get(id);
  if (!todo) throw new HttpError(404, 'task not found');
  const type = typeOf(todo.type);
  assertFits(todo, type);
  const start = () =>
    startSession({
      name: todo.title, cwd: todo.project, prompt: promptOf(todo), message: messageOf(todo, type), todoId: todo.id, front: true, theme, continue: cont,
      type: type && { name: type.name, instructions: type.instructions, mode: type.mode },
    });
  if (todo.recurring) return start();
  if (!db().prepare('DELETE FROM todos WHERE id = ?').run(id).changes) throw new HttpError(404, 'task not found');
  try {
    return await start();
  } catch (err) {
    insert(todo);
    throw err;
  }
}
