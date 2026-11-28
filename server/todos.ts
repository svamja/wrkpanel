import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { TODOS_FILE } from './config.js';
import { HttpError, createSession, type Session } from './tmux.js';

/**
 * A todo is a parked session: a title and a note kept under a project. Starting it (▶) opens a new
 * session in the project's folder, named after the title, with title + text as Claude's first prompt;
 * the todo leaves the list and is kept on the session instead (ⓘ on its card). Kept in ~/.config/wrkpanel/todos.json, next to projects.json. Removing a
 * project leaves its todos in the file; they show again if the project is added back.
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
}

const TODO_ID_RE = /^t-[0-9a-f]{12}$/;
/**
 * The prompt travels as an argument of `tmux new-session`, and tmux refuses a command over ~16 KB
 * ("command too long"). Leave room for the rest of that command.
 */
const MAX_PROMPT_BYTES = 12_000;
const MAX_TITLE = 120;

function load(): Todo[] {
  try {
    const data = JSON.parse(readFileSync(TODOS_FILE, 'utf8')) as { todos?: unknown };
    if (!Array.isArray(data.todos)) return [];
    return data.todos.filter(
      (t): t is Todo =>
        typeof t?.id === 'string' &&
        typeof t?.project === 'string' &&
        typeof t?.title === 'string' &&
        typeof t?.text === 'string' &&
        typeof t?.created === 'number',
    );
  } catch {
    return []; // no file yet, or unreadable
  }
}

function save(todos: Todo[]): void {
  mkdirSync(dirname(TODOS_FILE), { recursive: true });
  const tmp = `${TODOS_FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ todos }, null, 2) + '\n');
  renameSync(tmp, TODOS_FILE); // atomic: a crash never leaves half a file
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

/** Todos, oldest first (the order they were parked in). */
export function listTodos(): Todo[] {
  return load().sort((a, b) => a.created - b.created);
}

/** `project` must be a project path from the list; the caller checks that. */
export function addTodo(project: string, input: { title?: unknown; text?: unknown }): Todo {
  const todo: Todo = { id: `t-${randomBytes(6).toString('hex')}`, project, ...clean(input), created: Date.now() };
  save([...load(), todo]);
  return todo;
}

export function updateTodo(id: string, input: { title?: unknown; text?: unknown }): Todo {
  assertTodoId(id);
  const todos = load();
  const i = todos.findIndex((t) => t.id === id);
  if (i < 0) throw new HttpError(404, 'todo not found');
  todos[i] = { ...todos[i], ...clean(input) };
  save(todos);
  return todos[i];
}

export function removeTodo(id: string): void {
  assertTodoId(id);
  const todos = load();
  const rest = todos.filter((t) => t.id !== id);
  if (rest.length === todos.length) throw new HttpError(404, 'todo not found');
  save(rest);
}

/**
 * Start a todo: a new session in its project folder with the todo as the first prompt. The todo is
 * taken out of the file before the (slow) tmux calls, so a double click or a second tab can't start it
 * twice, and put back if the session fails to start.
 */
export async function startTodo(id: string): Promise<Session> {
  assertTodoId(id);
  const todos = load();
  const todo = todos.find((t) => t.id === id);
  if (!todo) throw new HttpError(404, 'todo not found');
  save(todos.filter((t) => t.id !== id));
  try {
    return await createSession({ name: todo.title, cwd: todo.project, prompt: promptOf(todo) });
  } catch (err) {
    save([...load(), todo]);
    throw err;
  }
}
