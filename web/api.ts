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
  /** The todo's type when it started ('' for none). */
  todoType: string;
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

/** A global task's `project`: it belongs to no project and starts in any (always recurring). */
export const GLOBAL = '';

/** A parked session: ▶ starts a session in the project with title + text as the first prompt. */
export interface Todo {
  id: string;
  /** The project's folder (Project.path), or GLOBAL. */
  project: string;
  title: string;
  text: string;
  created: number;
  /** Place among its project's cards, like Session.pos. */
  pos: number;
  /** Its todo type's id, or null for none. */
  type: string | null;
  typeName: string | null;
  /** Stays on the list after ▶ Start, so it can start more sessions. */
  recurring: boolean;
  /** `claude --model` for its sessions, or null for Claude's default. */
  model: string | null;
}

/** Models the Task dialog offers (`claude --model` aliases for the latest of each); '' = Claude's default. */
export const MODEL_LABEL: Record<string, string> = { '': 'Default', fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' };

/** `claude --permission-mode` a todo type starts Claude in; '' = as usual. */
export type StartMode = '' | 'plan' | 'auto' | 'acceptEdits';

export const MODE_LABEL: Record<StartMode, string> = { '': 'Normal', plan: 'Plan mode', auto: 'Auto mode', acceptEdits: 'Accept edits' };

/** Prebuilt instructions that go with a todo, added after its title and note when it starts. */
export interface TodoType {
  id: string;
  name: string;
  instructions: string;
  mode: StartMode;
  /** New todos get this type. At most one is; none means new todos start with no type. */
  isDefault: boolean;
  pos: number;
}

/** The todo a session was started from, with its type as it was then (null: none). */
export interface StartedTodo {
  title: string;
  text: string;
  type: { name: string; instructions: string; mode: string } | null;
  /** The model it was started with, or null for Claude's default. */
  model: string | null;
}

/** A session whose tmux session is gone; its record is kept (the project page's "Ended" list). */
export interface EndedSession {
  uid: string;
  /** The tmux id it ran under; a new session may reuse it. */
  tmuxId: string;
  name: string;
  cwd: string;
  origin: 'manual' | 'todo';
  /** The todo ("title\n\nnote"), for a session started from one. */
  prompt: string | null;
  /** The todo's type when it started (all null: none). */
  typeName: string | null;
  typeText: string | null;
  typeMode: string | null;
  /** The model it was started with, or null for Claude's default. */
  model: string | null;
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

/** One piece of a transcript message: text, a tool call (name and what it acted on), or a tool's output. */
export type Block =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; name: string; summary: string }
  | { kind: 'result'; text: string; error: boolean };

export interface TranscriptMsg {
  role: 'user' | 'assistant';
  /** Unix ms; 0 when unknown. */
  at: number;
  blocks: Block[];
}

/** One Claude conversation of a session, read back from its transcript. */
export interface ConversationView {
  claudeSessionId: string;
  started: number;
  /** false: the transcript is gone from disk (Claude prunes old ones); it can't be shown or resumed. */
  exists: boolean;
  messages: TranscriptMsg[];
  /** Only the latest part is included. */
  truncated: boolean;
}

/** A session record with what its conversations said: the read-only view of an ended session. */
export interface SessionView extends Omit<EndedSession, 'ended' | 'endReason' | 'conversations'> {
  /** running: it was resumed (or never ended); the page switches to its terminal at `tmuxId`. */
  state: 'running' | 'ended';
  ended: number | null;
  endReason: EndedSession['endReason'] | null;
  conversations: ConversationView[];
  /** The user's home folder, to show the folder with ~. */
  home: string;
}

export interface Status {
  state: 'working' | 'waiting' | 'needs';
  /** For "needs": "question", or the tool waiting for approval. */
  detail: string;
  /** Unix ms when this state began. */
  since: number;
}

export type Scheme = 'dark' | 'light';

/** How session tabs draw the terminal, and Claude's theme for new sessions (server/settings.ts). */
export interface Appearance {
  /** Which preset the terminal uses: the one matching the system, or always the dark or the light one. */
  mode: 'system' | Scheme;
  /** Preset ids (themes.ts). */
  dark: string;
  light: string;
  /** match: Claude's dark/light theme; palette: its dark-ansi/light-ansi theme; own: your own /theme. */
  claude: 'match' | 'palette' | 'own';
  fontSize: number;
  cursor: 'block' | 'bar' | 'underline';
  blink: boolean;
}

/** Whether the system is dark or light. Sent when starting a session, for Claude's theme. */
export function systemScheme(): Scheme {
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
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
  /** One session record and its conversations (the ended session's view). */
  sessionView: (uid: string) => call<SessionView>('GET', `/api/history/${encodeURIComponent(uid)}`),
  /** Resume an ended session with `claude --resume`; `conversation` defaults to the last one written to. */
  resume: (uid: string, conversation?: string) =>
    call<Session>('POST', `/api/history/${encodeURIComponent(uid)}/resume`, { conversation, scheme: systemScheme() }),
  sessionArtifacts: (id: string) =>
    call<{ artifacts: Artifact[] }>('GET', `/api/sessions/${encodeURIComponent(id)}/artifacts`),
  rename: (id: string, name: string) =>
    call<{ id: string; name: string }>('PATCH', `/api/sessions/${encodeURIComponent(id)}`, { name }),
  addProject: (path: string) => call<Project>('POST', '/api/projects', { path }),
  /** A session in a project with no first message, named "untitled <yyyy-mm-dd>". */
  emptySession: (path: string) => call<Session>('POST', '/api/projects/session', { path, scheme: systemScheme() }),
  removeProject: (path: string) => call<void>('DELETE', `/api/projects?path=${encodeURIComponent(path)}`),
  /** Drag and drop: every project's path, in the new order. */
  reorderProjects: (paths: string[]) => call<void>('PUT', '/api/projects/order', { paths }),
  /**
   * `type`: a todo type's id, '' for none; undefined: the default type (add) or the todo's own (update).
   * `model`: a `claude --model` name, '' for Claude's default; undefined: the default (add) or the todo's own (update).
   * `project`: a project path, or GLOBAL; on update a new one moves the task (undefined: it stays).
   */
  addTodo: (project: string, title: string, text: string, type?: string, recurring?: boolean, model?: string) =>
    call<Todo>('POST', '/api/todos', { project, title, text, type, recurring, model }),
  updateTodo: (id: string, title: string, text: string, type?: string, recurring?: boolean, model?: string, project?: string) =>
    call<Todo>('PATCH', `/api/todos/${encodeURIComponent(id)}`, { title, text, type, recurring, model, project }),
  removeTodo: (id: string) => call<void>('DELETE', `/api/todos/${encodeURIComponent(id)}`),
  /** Start a task (todo); `project`: where a global task starts. */
  startTodo: (id: string, project?: string) =>
    call<Session>('POST', `/api/todos/${encodeURIComponent(id)}/start`, { scheme: systemScheme(), project }),
  sessionTodo: (id: string) => call<StartedTodo>('GET', `/api/sessions/${encodeURIComponent(id)}/todo`),
  todoTypes: () => call<{ types: TodoType[] }>('GET', '/api/todo-types'),
  addTodoType: (t: Omit<TodoType, 'id' | 'pos'>) => call<TodoType>('POST', '/api/todo-types', t),
  updateTodoType: (id: string, t: Omit<TodoType, 'id' | 'pos'>) => call<TodoType>('PATCH', `/api/todo-types/${encodeURIComponent(id)}`, t),
  removeTodoType: (id: string) => call<void>('DELETE', `/api/todo-types/${encodeURIComponent(id)}`),
  /** '' : new todos start with no type. */
  setDefaultTodoType: (id: string) => call<void>('PUT', '/api/todo-types/default', { id }),
  /** Drag and drop: one project's cards (session uids, todo ids) in their new order. */
  reorder: (keys: string[]) => call<void>('PUT', '/api/order', { keys }),
  kill: (id: string) => call<void>('DELETE', `/api/sessions/${encodeURIComponent(id)}`),
  folders: () => call<{ home: string; folders: string[] }>('GET', '/api/folders'),
  appearance: () => call<Appearance>('GET', '/api/settings/appearance'),
  saveAppearance: (a: Appearance) => call<Appearance>('PUT', '/api/settings/appearance', a),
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
