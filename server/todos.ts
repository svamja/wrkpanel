import { randomBytes } from 'node:crypto';
import { db } from './db.js';
import { startSession } from './sessions.js';
import { HttpError, type Session } from './tmux.js';

/**
 * A todo is a parked session: a title and a note kept under a project. Starting it (▶) opens a new
 * session in the project's folder, named after the title, with title + text as Claude's first prompt;
 * the todo leaves the list and its prompt is kept on the session record instead (ⓘ on its card). Kept
 * in wrkpanel's database (db.ts). Removing a project leaves its todos there; they show again if the
 * project is added back.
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
}

const TODO_ID_RE = /^t-[0-9a-f]{12}$/;
/**
 * The prompt travels as an argument of `tmux new-session`, and tmux refuses a command over ~16 KB
 * ("command too long"). Leave room for the rest of that command.
 */
const MAX_PROMPT_BYTES = 12_000;
const MAX_TITLE = 120;

const COLS = 'id, project, title, text, created, pos';

function get(id: string): Todo | undefined {
  return db().prepare(`SELECT ${COLS} FROM todos WHERE id = ?`).get(id) as Todo | undefined;
}

function insert(t: Todo): void {
  db().prepare(`INSERT INTO todos (${COLS}) VALUES (?, ?, ?, ?, ?, ?)`).run(t.id, t.project, t.title, t.text, t.created, t.pos);
}

/** What Claude receives as its first message. */
function promptOf(t: Pick<Todo, 'title' | 'text'>): string {
  return t.text ? `${t.title}\n\n${t.text}` : t.title;
}

/** Title and text from the browser: control characters stripped (newlines and tabs kept in the text). */
function clean(input: { title?: unknown; text?: unknown }): { title: string; text: string } {
  if (typeof input.title !== 'string') throw new HttpError(400, 'title is required');
  const title = input.title.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!title) throw new HttpError(400, 'title is required');
  if (title.length > MAX_TITLE) throw new HttpError(400, `title is longer than ${MAX_TITLE} characters`);
  if (input.text !== undefined && typeof input.text !== 'string') throw new HttpError(400, 'text must be a string');
  const text = (input.text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .trim();
  if (Buffer.byteLength(promptOf({ title, text })) > MAX_PROMPT_BYTES) {
    throw new HttpError(400, `todo is too long (max ${MAX_PROMPT_BYTES / 1000} KB)`);
  }
  return { title, text };
}

function assertTodoId(id: string): void {
  if (!TODO_ID_RE.test(id)) throw new HttpError(400, 'invalid todo id');
}

/** Todos in card order (pos); the page merges them with the sessions by pos. */
export function listTodos(): Todo[] {
  return db().prepare(`SELECT ${COLS} FROM todos ORDER BY pos, created, id`).all() as unknown as Todo[];
}

/** `project` must be a project path from the list; the caller checks that. */
export function addTodo(project: string, input: { title?: unknown; text?: unknown }): Todo {
  const now = Date.now();
  const todo: Todo = { id: `t-${randomBytes(6).toString('hex')}`, project, ...clean(input), created: now, pos: now }; // last
  insert(todo);
  return todo;
}

export function updateTodo(id: string, input: { title?: unknown; text?: unknown }): Todo {
  assertTodoId(id);
  const { title, text } = clean(input);
  const { changes } = db().prepare('UPDATE todos SET title = ?, text = ? WHERE id = ?').run(title, text, id);
  if (!changes) throw new HttpError(404, 'todo not found');
  return get(id)!;
}

export function removeTodo(id: string): void {
  assertTodoId(id);
  const { changes } = db().prepare('DELETE FROM todos WHERE id = ?').run(id);
  if (!changes) throw new HttpError(404, 'todo not found');
}

/**
 * Start a todo: a new session in its project folder with the todo as the first prompt. The todo is
 * deleted before the (slow) tmux calls, so a double click or a second tab can't start it twice, and
 * put back if the session fails to start. The session takes the todo's place among the cards.
 */
export async function startTodo(id: string): Promise<Session> {
  assertTodoId(id);
  const todo = get(id);
  if (!todo) throw new HttpError(404, 'todo not found');
  if (!db().prepare('DELETE FROM todos WHERE id = ?').run(id).changes) throw new HttpError(404, 'todo not found');
  try {
    return await startSession({ name: todo.title, cwd: todo.project, prompt: promptOf(todo), todoId: todo.id, pos: todo.pos });
  } catch (err) {
    insert(todo);
    throw err;
  }
}
