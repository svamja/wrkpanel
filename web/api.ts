export interface Session {
  id: string;
  /** The session record's stable id (`s-<hex>`); a card's key for reordering. */
  uid: string;
  name: string;
  cwd: string;
  created: number;
  attached: number;
  /** null: no hook has reported (session started before status badges). */
  status: Status | null;
  /** Started from a todo; api.sessionTodo() fetches it. */
  todo: boolean;
  /** The start of the todo's note ('' if none), shown on the card as on the todo card. */
  note: string;
  /** claude.ai artifacts this session published, updated, read or opened; latest first. */
  artifacts: Artifact[];
  /** Place among its project's cards (sessions and todos together), lowest first. */
  pos: number;
}

/** A claude.ai artifact (page or doc) a session touched, read from its Claude transcript. */
export interface Artifact {
  url: string;
  /** '' when no tool result named it. */
  title: string;
  /** Unix ms of the first and the latest tool call that touched it. */
  first: number;
  last: number;
  /** Folders of the sessions that touched it: the page lists it under the project holding each. */
  cwds: string[];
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
  /** Place among its project's cards, like Session.pos. */
  pos: number;
}

/** A session whose tmux session is gone; its record is kept (the project page's "Ended" list). */
export interface EndedSession {
  uid: string;
  /** The tmux id it ran under; a new session may reuse it. */
  tmuxId: string;
  name: string;
  cwd: string;
  origin: 'manual' | 'todo';
  /** The first message, for a session started from a todo. */
  prompt: string | null;
  /** Unix ms */
  created: number;
  ended: number;
  /** terminated: Terminate in wrkpanel; exited: Claude quit; gone: killed outside wrkpanel. */
  endReason: 'terminated' | 'exited' | 'gone';
  /** Claude's SessionEnd reason, for "exited". */
  endDetail: string | null;
  /** Claude conversations it ran (one more per /clear). */
  conversations: { claudeSessionId: string; started: number }[];
  artifacts: Artifact[];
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
  sessions: () =>
    call<{ home: string; projects: Project[]; sessions: Session[]; todos: Todo[]; artifacts: Artifact[] }>('GET', '/api/sessions'),
  /** Ended sessions of one project, latest first; `total` counts past the limit. */
  history: (project: string, limit: number) =>
    call<{ sessions: EndedSession[]; total: number }>('GET', `/api/history?project=${encodeURIComponent(project)}&limit=${limit}`),
  sessionArtifacts: (id: string) =>
    call<{ artifacts: Artifact[] }>('GET', `/api/sessions/${encodeURIComponent(id)}/artifacts`),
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
  /** Drag and drop: one project's cards (session uids, todo ids) in their new order. */
  reorder: (keys: string[]) => call<void>('PUT', '/api/order', { keys }),
  kill: (id: string) => call<void>('DELETE', `/api/sessions/${encodeURIComponent(id)}`),
  folders: () => call<{ home: string; folders: string[] }>('GET', '/api/folders'),
};

/** "4s", "3m", "2h 5m", "1d 3h": time since a Unix-ms timestamp. */
export function uptime(created: number): string {
  return duration(Date.now() - created);
}

/** "4s", "3m", "2h 5m", "1d 3h": a length of time in ms. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const hr = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${hr}h`;
  if (hr) return `${hr}h ${m}m`;
  if (m) return `${m}m`;
  return `${s}s`;
}

/** Shown name of an artifact: its title, else its link. */
export function artifactName(a: Artifact): string {
  return a.title || a.url.replace(/^https:\/\//, '');
}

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
