import { api, h, tildify, uptime, type Artifact, type Project, type Session, type Status, type Todo } from './api';
import { addProjectDialog, artifactList, artifactsDialog, newSessionDialog, renameDialog, todoDialog, todoInfoDialog } from './dialogs';
import { navigate, type Cleanup } from './main';

const REFRESH_MS = 2000;

function statusLabel(st: Status): string {
  if (st.state === 'working') return 'working';
  if (st.state === 'waiting') return 'waiting for you';
  return st.detail === 'question' ? 'has a question' : 'needs approval';
}

function statusBadge(st: Status | null): HTMLElement {
  if (!st) {
    return h('span', { class: 'state state-unknown', title: 'Started before status badges. New sessions report status.' }, 'no status');
  }
  const tip =
    st.state === 'needs' && st.detail && st.detail !== 'question' ? `${st.detail} is waiting for approval` : statusLabel(st);
  return h(
    'span',
    { class: `state state-${st.state}`, title: `${tip}, for ${uptime(st.since)}`, 'aria-label': statusLabel(st) },
    h('span', { class: 'dot' }),
    // "working" and "waiting" read from the dot alone (the label stays in the tooltip)
    st.state === 'needs' ? statusLabel(st) : null,
    st.state === 'working' ? null : h('span', { class: 'state-for' }, uptime(st.since)),
  );
}

interface Group {
  project: Project | null; // null: "Other folders", sessions outside every project
  sessions: Session[];
  todos: Todo[]; // always empty for "Other folders"
  /** Every artifact a session in the project's folder ever touched (empty for "Other folders"). */
  artifacts: Artifact[];
}

/** The project whose folder holds `cwd`; the deepest one wins when projects are nested. */
function projectOf(cwd: string, projects: Project[]): Project | null {
  let best: Project | null = null;
  for (const p of projects) {
    const inside = cwd === p.path || cwd.startsWith(p.path.endsWith('/') ? p.path : p.path + '/');
    if (inside && (!best || p.path.length > best.path.length)) best = p;
  }
  return best;
}

/**
 * The projects an artifact belongs to: the one holding each folder it was touched from. A link used
 * from two projects shows in both, but only once in each.
 */
function artifactsByProject(projects: Project[], artifacts: Artifact[]): Map<string, Artifact[]> {
  const by = new Map<string, Artifact[]>(projects.map((p) => [p.path, []]));
  for (const a of artifacts) {
    const paths = new Set(a.cwds.map((c) => projectOf(c, projects)?.path).filter((p): p is string => !!p));
    for (const p of paths) by.get(p)!.push(a); // artifacts arrive latest first
  }
  return by;
}

function groupSessions(projects: Project[], sessions: Session[], todos: Todo[], artifacts: Artifact[]): Group[] {
  const byPath = new Map<string, Session[]>(projects.map((p) => [p.path, []]));
  const other: Session[] = [];
  for (const s of sessions) {
    const p = projectOf(s.cwd, projects);
    (p ? byPath.get(p.path)! : other).push(s);
  }
  const arts = artifactsByProject(projects, artifacts);
  const groups: Group[] = projects.map((p) => ({
    project: p,
    sessions: byPath.get(p.path)!,
    todos: todos.filter((t) => t.project === p.path),
    artifacts: arts.get(p.path)!,
  }));
  if (other.length) groups.push({ project: null, sessions: other, todos: [], artifacts: [] });
  return groups;
}

interface Actions {
  newSession: (p: Project) => void;
  removeProject: (p: Project, todos: number) => void;
  rename: (s: Session) => void;
  todoInfo: (s: Session) => void;
  newTodo: (p: Project) => void;
  editTodo: (p: Project, t: Todo) => void;
  removeTodo: (t: Todo) => void;
  startTodo: (t: Todo, button: HTMLButtonElement) => void;
  artifacts: (s: Session) => void;
  /** Whether a project's artifact list is expanded (kept across re-renders). */
  artifactsOpen: (p: Project) => boolean;
  setArtifactsOpen: (p: Project, open: boolean) => void;
}

function card(s: Session, home: string, project: Project | null, act: Actions): HTMLElement {
  // The folder line only says something when it differs from the project's own folder.
  const showCwd = !project || s.cwd !== project.path;
  return h(
    'div',
    { class: 'card' },
    // A stretched link (see .card-link) so the rename button can sit inside the card without nesting in <a>.
    h('a', { class: 'card-link', href: `/s/${encodeURIComponent(s.id)}`, 'data-nav': true, 'aria-label': `Open ${s.name}` }),
    h(
      'div',
      { class: 'card-top' },
      h('div', { class: 'card-name' }, s.name),
      s.todo
        ? h('button', { class: 'icon info', title: 'Started from a todo: show it', 'aria-label': `Show the todo ${s.name} was started from`, onclick: () => act.todoInfo(s) }, 'ⓘ')
        : null,
      h('button', { class: 'icon', title: 'Rename', 'aria-label': `Rename ${s.name}`, onclick: () => act.rename(s) }, '✎'),
    ),
    showCwd ? h('div', { class: 'card-cwd', title: s.cwd }, tildify(s.cwd, home)) : null,
    h(
      'div',
      { class: 'card-meta' },
      statusBadge(s.status),
      h('span', {}, `up ${uptime(s.created)}`),
      s.attached > 0 ? h('span', { class: 'badge' }, 'open elsewhere') : null,
      s.artifacts.length
        ? h(
            'button',
            { class: 'artifacts-chip', title: s.artifacts.map((a) => a.title || a.url).join('\n'), onclick: () => act.artifacts(s) },
            s.artifacts.length === 1 ? '1 artifact' : `${s.artifacts.length} artifacts`,
          )
        : null,
    ),
  );
}

/** A parked session: click to edit, ▶ to start it as a new session with the note as the first prompt. */
function todoCard(t: Todo, p: Project, act: Actions): HTMLElement {
  const start = h('button', { class: 'todo-start', title: 'Start a session with this todo as the first prompt' }, '▶ Start');
  start.addEventListener('click', () => act.startTodo(t, start));
  return h(
    'div',
    { class: 'card todo' },
    // Stretched like .card-link on session cards: the card opens the editor; the buttons sit above it.
    h('button', { class: 'card-link todo-edit', 'aria-label': `Edit todo ${t.title}`, onclick: () => act.editTodo(p, t) }),
    h(
      'div',
      { class: 'card-top' },
      h('div', { class: 'card-name' }, t.title),
      h('button', { class: 'icon', title: 'Delete todo', 'aria-label': `Delete todo ${t.title}`, onclick: () => act.removeTodo(t) }, '✕'),
    ),
    t.text ? h('div', { class: 'todo-text' }, t.text) : null,
    h('div', { class: 'card-meta' }, h('span', { class: 'todo-tag' }, 'todo'), start),
  );
}

/** A project's artifacts: collapsed to one line, since the list only grows. */
function projectArtifacts(p: Project, artifacts: Artifact[], act: Actions): HTMLElement {
  const details = h(
    'details',
    { class: 'project-artifacts', open: act.artifactsOpen(p) },
    h('summary', {}, `Artifacts · ${artifacts.length}`),
    artifactList(artifacts),
  );
  details.addEventListener('toggle', () => act.setArtifactsOpen(p, details.open));
  return details;
}

function group(g: Group, home: string, act: Actions): HTMLElement {
  const p = g.project;
  return h(
    'section',
    { class: 'project' },
    h(
      'header',
      { class: 'project-head' },
      h(
        'div',
        { class: 'project-title' },
        h('h2', {}, p ? p.name : 'Other folders'),
        p ? h('span', { class: 'project-path', title: p.path }, tildify(p.path, home)) : null,
      ),
      p
        ? h(
            'div',
            { class: 'project-actions' },
            h('button', { class: 'quiet', title: 'Remove from wrkpanel (folder and sessions are not touched)', onclick: () => act.removeProject(p, g.todos.length) }, 'Remove'),
            h('button', { title: 'Park a session for later: a title and a note', onclick: () => act.newTodo(p) }, '+ Todo'),
            h('button', { onclick: () => act.newSession(p) }, '+ New session'),
          )
        : null,
    ),
    h(
      'div',
      { class: 'grid' },
      ...(g.sessions.length || g.todos.length
        ? [...g.sessions.map((s) => card(s, home, p, act)), ...(p ? g.todos.map((t) => todoCard(t, p, act)) : [])]
        : [h('div', { class: 'empty' }, 'No sessions running.')]),
    ),
    p && g.artifacts.length ? projectArtifacts(p, g.artifacts, act) : null,
  );
}

export function listView(root: HTMLElement): Cleanup {
  document.title = 'wrkpanel';
  const groups = h('div', { class: 'groups' });
  const status = h('div', { class: 'status' });

  const addProject = addProjectDialog(() => refreshNow());
  const newSession = newSessionDialog((id) => navigate(`/s/${encodeURIComponent(id)}`));
  const rename = renameDialog(() => refreshNow());
  const todo = todoDialog(() => refreshNow());
  const todoInfo = todoInfoDialog();
  const artifacts = artifactsDialog();
  const openArtifacts = new Set<string>(); // project paths

  const act: Actions = {
    artifacts: (s) => artifacts.open(`Artifacts in ${s.name}`, s.artifacts),
    artifactsOpen: (p) => openArtifacts.has(p.path),
    setArtifactsOpen: (p, open) => void (open ? openArtifacts.add(p.path) : openArtifacts.delete(p.path)),
    newSession: (p) => newSession.open(p),
    rename: (s) => rename.open(s.id, s.name),
    todoInfo: (s) => todoInfo.open(s.id),
    newTodo: (p) => todo.open(p),
    editTodo: (p, t) => todo.open(p, t),
    async removeTodo(t) {
      if (!confirm(`Delete todo "${t.title}"?`)) return;
      try {
        await api.removeTodo(t.id);
      } catch (err) {
        alert(`Delete failed: ${(err as Error).message}`);
      }
      refreshNow();
    },
    async startTodo(t, button) {
      button.disabled = true;
      try {
        const s = await api.startTodo(t.id);
        navigate(`/s/${encodeURIComponent(s.id)}`);
      } catch (err) {
        button.disabled = false;
        alert(`Start failed: ${(err as Error).message}`);
        refreshNow();
      }
    },
    async removeProject(p, todos) {
      const kept = todos ? ` Its ${todos === 1 ? 'todo is' : `${todos} todos are`} kept and show again if you add the folder back.` : '';
      if (!confirm(`Remove "${p.name}" from wrkpanel?\n\nThe folder is not touched, and running sessions keep running under "Other folders".${kept}`)) return;
      try {
        await api.removeProject(p.path);
      } catch (err) {
        alert(`Remove failed: ${(err as Error).message}`);
      }
      refreshNow();
    },
  };

  root.append(
    h(
      'main',
      { class: 'list' },
      h(
        'header',
        { class: 'list-head' },
        h('h1', {}, 'wrkpanel'),
        h('button', { class: 'primary', onclick: () => addProject.open() }, 'Add project'),
      ),
      status,
      groups,
    ),
    addProject.el,
    newSession.el,
    rename.el,
    todo.el,
    todoInfo.el,
    artifacts.el,
  );

  let alive = true;
  let timer = 0;
  let lastKey = '';
  let inflight = false;
  let again = false; // refreshNow() came in while a request was running

  async function refresh(): Promise<void> {
    if (inflight) {
      again = true;
      return;
    }
    inflight = true;
    try {
      const { home, projects, sessions, todos, artifacts: links } = await api.sessions();
      if (!alive) return;
      status.textContent = '';
      status.className = 'status';
      // Re-render only when something visible changed (keeps hover/focus stable), but uptime ticks.
      const key = JSON.stringify([
        projects.map((p) => p.path),
        todos.map((t) => [t.id, t.project, t.title, t.text]),
        sessions.map((s) => [s.id, s.name, s.cwd, s.todo, s.attached > 0, uptime(s.created), s.status?.state, s.status?.detail, s.status && uptime(s.status.since), s.artifacts.map((a) => [a.url, a.title])]),
        links.map((a) => [a.url, a.title, a.cwds, uptime(a.last)]),
      ]);
      if (key !== lastKey) {
        lastKey = key;
        const list = groupSessions(projects, sessions, todos, links);
        groups.replaceChildren(
          ...(list.length
            ? list.map((g) => group(g, home, act))
            : [h('div', { class: 'empty' }, 'No projects yet. Add a project folder, then start sessions in it.')]),
        );
      }
    } catch (err) {
      if (!alive) return;
      status.textContent = `Can't reach the wrkpanel server: ${(err as Error).message}`;
      status.className = 'status error';
    } finally {
      inflight = false;
    }
    if (!alive) return;
    if (again) {
      again = false;
      refresh();
    } else {
      timer = window.setTimeout(refresh, REFRESH_MS);
    }
  }

  function refreshNow(): void {
    clearTimeout(timer);
    refresh();
  }
  refresh();

  return () => {
    alive = false;
    clearTimeout(timer);
    addProject.el.remove();
    newSession.el.remove();
    rename.el.remove();
    todo.el.remove();
    todoInfo.el.remove();
    artifacts.el.remove();
  };
}
