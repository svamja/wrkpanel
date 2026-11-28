export interface Session {
  id: string;
  name: string;
  cwd: string;
  created: number;
  attached: number;
  /** null: no hook has reported (session started before status badges). */
  status: Status | null;
  /** Started from a todo; api.sessionTodo() fetches it. */
  todo: boolean;
}

export interface Project {
  /** Absolute folder path; also the project's identity. */
  path: string;
  name: string;
  added: number;
}

/** A parked session: ▶ starts a session in the project with title + text as the first prompt. */
export interface Todo {
  id: string;
  /** The project's folder (Project.path). */
  project: string;
  title: string;
  text: string;
  created: number;
}

export interface Status {
  state: 'working' | 'waiting' | 'needs';
  /** For "needs": "question", or the tool waiting for approval. */
  detail: string;
  /** Unix ms when this state began. */
  since: number;
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      msg = ((await res.json()) as { error?: string }).error ?? msg;
    } catch {
      /* not JSON */
    }
    throw new Error(msg);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const api = {
  sessions: () => call<{ home: string; projects: Project[]; sessions: Session[]; todos: Todo[] }>('GET', '/api/sessions'),
  create: (name: string, cwd: string, cont: boolean) =>
    call<Session>('POST', '/api/sessions', { name, cwd, continue: cont }),
  rename: (id: string, name: string) =>
    call<{ id: string; name: string }>('PATCH', `/api/sessions/${encodeURIComponent(id)}`, { name }),
  addProject: (path: string) => call<Project>('POST', '/api/projects', { path }),
  removeProject: (path: string) => call<void>('DELETE', `/api/projects?path=${encodeURIComponent(path)}`),
  addTodo: (project: string, title: string, text: string) => call<Todo>('POST', '/api/todos', { project, title, text }),
  updateTodo: (id: string, title: string, text: string) =>
    call<Todo>('PATCH', `/api/todos/${encodeURIComponent(id)}`, { title, text }),
  removeTodo: (id: string) => call<void>('DELETE', `/api/todos/${encodeURIComponent(id)}`),
  startTodo: (id: string) => call<Session>('POST', `/api/todos/${encodeURIComponent(id)}/start`),
  sessionTodo: (id: string) => call<{ title: string; text: string }>('GET', `/api/sessions/${encodeURIComponent(id)}/todo`),
  kill: (id: string) => call<void>('DELETE', `/api/sessions/${encodeURIComponent(id)}`),
  folders: () => call<{ home: string; folders: string[] }>('GET', '/api/folders'),
};

export function tildify(path: string, home: string): string {
  return home && (path === home || path.startsWith(home + '/')) ? '~' + path.slice(home.length) : path;
}

/** Tiny element helper: h('div', {class: 'x'}, child, 'text'). */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean | ((e: Event) => void)> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false) el.setAttribute(k, v);
  }
  for (const c of children) if (c) el.append(c);
  return el;
}
