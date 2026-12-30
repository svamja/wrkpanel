import { api, duration, GLOBAL, h, tildify, uptime, type Artifact, type EndedSession, type Project, type Session, type Status, type Todo } from './api';
import {
  addProjectDialog, appearanceDialog, artifactList, artifactsDialog, renameDialog, startInDialog, todoDialog, todoInfoDialog, todoTypesDialog,
} from './dialogs';
import { endedPath, navigate, openSession, projectPath, sessionPath, type Cleanup } from './main';
import { usageMeter } from './usage';

/** How often a visible list refreshes. A hidden tab doesn't poll; it refreshes when shown again. */
const REFRESH_MS = 5000;
/** The project page lists this many ended sessions at most (latest first). */
const ENDED_MAX = 100;

function statusLabel(st: Status): string {
  if (st.state === 'working') return 'working';
  if (st.state === 'waiting') return 'waiting for you';
  return st.detail === 'question' ? 'has a question' : 'needs approval';
}

/** The word under a card's title: none while working, so the cards that need you are the ones with words. */
function statusWord(st: Status): string | null {
  if (st.state === 'working') return null;
  if (st.state === 'waiting') return 'waiting';
  return st.detail === 'question' ? 'question' : 'approval';
}

const NO_STATUS = 'Started before status badges. New sessions report status.';

function statusTip(st: Status): string {
  const what = st.state === 'needs' && st.detail && st.detail !== 'question' ? `${st.detail} is waiting for approval` : statusLabel(st);
  return `${what}, for ${uptime(st.since)}`;
}

/**
 * The dot before a card's name: green while Claude works, red when a prompt needs you (approval or a
 * question), orange when it's done and waiting at the input box (no status: an empty ring).
 */
function statusDot(st: Status | null): HTMLElement {
  if (!st) return h('span', { class: 'status-dot status-unknown', title: NO_STATUS, role: 'img', 'aria-label': 'no status' });
  return h('span', { class: `status-dot status-${st.state}`, title: statusTip(st), role: 'img', 'aria-label': statusLabel(st) });
}

/** The status word in a card's bottom row (see statusWord); null while working. */
function statusText(st: Status | null): HTMLElement | null {
  if (!st) return h('span', { class: 'status-word status-unknown', title: NO_STATUS }, 'no status');
  const word = statusWord(st);
  return word ? h('span', { class: `status-word status-${st.state}`, title: statusTip(st) }, word) : null;
}

const SVG = 'http://www.w3.org/2000/svg';

/** A stroked line icon (Lucide-style, 24×24 grid) drawn in the text colour: one path per entry. */
function svgIcon(paths: string[], size = 16, viewBox = '0 0 24 24'): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ viewBox, width: String(size), height: String(size), fill: 'none', stroke: 'currentColor', 'stroke-width': viewBox === '0 0 24 24' ? '2' : '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
    svg.setAttribute(k, v);
  }
  for (const d of paths) {
    const el = document.createElementNS(SVG, 'path');
    el.setAttribute('d', d);
    svg.append(el);
  }
  return svg;
}

/** The icons of a project's heading actions. */
const ICON = {
  /** Details off: show full cards. A window's maximize button (a square), on a 16×16 grid. */
  maximize: ['M3.5 3.5h9v9h-9z'],
  /** Details on: back to one-line cards. A window's minimize button (a flat line), on a 16×16 grid. */
  minimize: ['M3 8h10'],
  trash: ['M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2', 'M10 11v6', 'M14 11v6'],
  /** A terminal window, drawn on a 16×16 grid (see svgIcon's viewBox). */
  terminal: ['M3.5 2.5h9a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z', 'M4.5 6.5 6.5 8l-2 1.5M8.5 10h3'],
};

/** The Details toggle in a section's heading: full cards (pressed) or one-line cards; the icon shows what a click does. */
function detailsToggle(compact: boolean, fullTip: string, onclick: () => void): HTMLElement {
  return h(
    'button',
    {
      class: 'quiet action-icon details-toggle',
      'aria-pressed': compact ? 'false' : 'true',
      'aria-label': 'Details',
      title: compact ? `Show full cards: ${fullTip}` : 'Show one-line cards (the rest is in each card\'s tooltip)',
      onclick,
    },
    svgIcon(compact ? ICON.maximize : ICON.minimize, 16, '0 0 16 16'),
  );
}

/** How many terminals have the session open (wrkpanel tabs and real terminals alike): a terminal icon and ×n. */
function attachedBadge(n: number): HTMLElement {
  const label = `Open in ${n} terminal${n === 1 ? '' : 's'} (wrkpanel tabs count)`;
  return h('span', { class: 'attached', title: label, 'aria-label': label }, svgIcon(ICON.terminal, 13, '0 0 16 16'), `×${n}`);
}

/** One card in a project's grid. Sessions and todos share one order (pos): new cards go last, started todos first, drag and drop moves any within its row. */
type Card = { kind: 'session'; key: string; s: Session } | { kind: 'todo'; key: string; t: Todo };

/**
 * The fixed row a card shows in, top to bottom: running sessions, draft tasks, recurring tasks. A card
 * moves to another row only when it starts, ends or turns recurring.
 */
const ROWS = 3;
function rowOf(c: Card): number {
  if (c.kind === 'session') return 0;
  return c.t.recurring ? 2 : 1;
}

/**
 * Where a session sits in its row, what needs you first: a prompt (red), done at the input box (orange),
 * no status (empty ring), working (green). Equal ranks keep the cards' own order.
 */
function statusRank(c: Card): number {
  if (c.kind !== 'session') return 0;
  const st = c.s.status;
  if (!st) return 2;
  return st.state === 'needs' ? 0 : st.state === 'waiting' ? 1 : 3;
}

/** Projects showing full cards (Details on), by path ('' for "Other folders", GLOBAL_KEY for global tasks); the rest show one-line cards. Kept in this browser. */
const FULL_CARDS_KEY = 'wrkpanel.fullCards';
/** The Global section's key in FULL_CARDS_KEY: not a path, so no project can have it. */
const GLOBAL_KEY = 'global';

function loadFullCards(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(FULL_CARDS_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveFullCards(paths: Set<string>): void {
  try {
    localStorage.setItem(FULL_CARDS_KEY, JSON.stringify([...paths]));
  } catch {
    // private mode or storage full: the choice lasts until the page reloads
  }
}

interface Group {
  project: Project | null; // null: "Other folders", sessions outside every project
  /** Sessions and todos (never todos for "Other folders"), in card order. */
  cards: Card[];
  todos: number;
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
  const groups: Group[] = projects.map((p) => {
    const ts = todos.filter((t) => t.project === p.path);
    return { project: p, cards: cardsOf(byPath.get(p.path)!, ts), todos: ts.length, artifacts: arts.get(p.path)! };
  });
  if (other.length) groups.push({ project: null, cards: cardsOf(other, []), todos: 0, artifacts: [] });
  return groups;
}

/** Sessions and todos merged by pos; equal pos (never set apart) by creation, oldest first. */
function cardsOf(sessions: Session[], todos: Todo[]): Card[] {
  const created = (c: Card) => (c.kind === 'session' ? c.s.created : c.t.created);
  const pos = (c: Card) => (c.kind === 'session' ? c.s.pos : c.t.pos);
  return [
    ...sessions.map((s): Card => ({ kind: 'session', key: s.uid, s })),
    ...todos.map((t): Card => ({ kind: 'todo', key: t.id, t })),
  ].sort((a, b) => pos(a) - pos(b) || created(a) - created(b));
}

interface Actions {
  removeProject: (p: Project, todos: number) => void;
  rename: (s: Session) => void;
  todoInfo: (s: Session) => void;
  /** null: a new global task (from the Global section). */
  newTodo: (p: Project | null) => void;
  /** Start a session in the project with no first message, and open it. */
  emptySession: (p: Project, button: HTMLButtonElement) => void;
  /** `p`: the project the card shows under; null for a global task. */
  editTodo: (p: Project | null, t: Todo) => void;
  removeTodo: (t: Todo) => void;
  startTodo: (t: Todo, button: HTMLButtonElement) => void;
  artifacts: (s: { name: string; artifacts: Artifact[] }) => void;
  /** An ended session's first message (its task). */
  prompt: (s: EndedSession) => void;
  /** Start an ended session again (claude --resume on its last conversation). */
  resume: (s: EndedSession, button: HTMLButtonElement) => void;
  /** Whether a project's artifact list is expanded (kept across re-renders). */
  artifactsOpen: (p: Project) => boolean;
  setArtifactsOpen: (p: Project, open: boolean) => void;
  /** Makes a grid's cards draggable into a new order. */
  sortable: (grid: HTMLElement) => void;
  /** Whether a section shows full cards (Details on) rather than one-line cards; see FULL_CARDS_KEY for the keys. */
  fullCards: (key: string) => boolean;
  setFullCards: (key: string, on: boolean) => void;
}

/** A one-line card's tooltip: what its full card would show under the title. */
function sessionTip(s: Session, showCwd: boolean, home: string): string {
  return [
    s.name,
    s.status ? statusTip(s.status) : NO_STATUS,
    `up ${uptime(s.created)}`,
    showCwd ? tildify(s.cwd, home) : '',
    s.todoType ? `Task type: ${s.todoType}` : '',
    s.attached > 0 ? `Open in ${s.attached} terminal${s.attached === 1 ? '' : 's'}` : '',
    s.artifacts.length ? `${s.artifacts.length} artifact${s.artifacts.length === 1 ? '' : 's'}` : '',
    s.note,
  ].filter(Boolean).join('\n');
}

/** A session's card; `compact`: one line (dot, title, ⓘ, ✎), the rest in its tooltip. */
function card(s: Session, home: string, project: Project | null, act: Actions, compact = false): HTMLElement {
  // The folder line only says something when it differs from the project's own folder.
  const showCwd = !project || s.cwd !== project.path;
  return h(
    'div',
    { class: compact ? 'card compact' : 'card', draggable: 'true', 'data-key': s.uid },
    // A stretched link (see .card-link) so the rename button can sit inside the card without nesting in <a>.
    // Not draggable itself: a drag moves the whole card (see sortable).
    h('a', {
      class: 'card-link', href: sessionPath(s.id), target: '_blank', draggable: 'false', 'aria-label': `Open ${s.name}`,
      title: compact ? sessionTip(s, showCwd, home) : false,
    }),
    h(
      'div',
      { class: 'card-top' },
      statusDot(s.status),
      h('div', { class: 'card-name' }, s.name),
      s.todo
        ? h('button', { class: 'icon info', title: 'Show its task', 'aria-label': `Show the task ${s.name} was started from`, onclick: () => act.todoInfo(s) }, 'ⓘ')
        : null,
      h('button', { class: 'icon', title: 'Rename', 'aria-label': `Rename ${s.name}`, onclick: () => act.rename(s) }, '✎'),
    ),
    ...(compact ? [] : sessionDetails(s, showCwd, home, act)),
  );
}

/** A full session card's lines under the title: folder, note, and the bottom row. */
function sessionDetails(s: Session, showCwd: boolean, home: string, act: Actions): (HTMLElement | null)[] {
  return [
    showCwd ? h('div', { class: 'card-cwd', title: s.cwd }, tildify(s.cwd, home)) : null,
    // The task's note, kept from its card (the whole note: ⓘ)
    s.note ? h('div', { class: 'todo-text' }, s.note) : null,
    h(
      'div',
      { class: 'card-meta' },
      statusText(s.status),
      h('span', {}, `up ${uptime(s.created)}`),
      s.todoType ? h('span', { class: 'type-tag', title: `Task type: ${s.todoType}` }, s.todoType) : null,
      s.attached > 0 ? attachedBadge(s.attached) : null,
      s.artifacts.length
        ? h(
            'button',
            { class: 'artifacts-chip', title: s.artifacts.map((a) => a.title || a.url).join('\n'), onclick: () => act.artifacts(s) },
            s.artifacts.length === 1 ? '1 artifact' : `${s.artifacts.length} artifacts`,
          )
        : null,
    ),
  ];
}

/**
 * A draft task: click to edit, ▶ to start it as a new session with the title and note as the first prompt.
 * `compact`: one line (ring or ↻, title, ✕, ▶), the note and type in its tooltip.
 */
function todoCard(t: Todo, p: Project | null, act: Actions, compact = false): HTMLElement {
  const global = t.project === GLOBAL;
  const start = h(
    'button',
    {
      class: 'todo-start',
      title: global
        ? 'Pick a project and start a session there with this task as the first prompt (the task stays)'
        : `Start a session with this task as the first prompt${t.recurring ? ' (the task stays: it is recurring)' : ''}`,
      'aria-label': `Start ${t.title}`,
    },
    '▶',
  );
  start.addEventListener('click', () => act.startTodo(t, start));
  const tip = [t.title, t.typeName ? `Task type: ${t.typeName}` : '', t.text].filter(Boolean).join('\n');
  return h(
    'div',
    { class: compact ? 'card todo compact' : 'card todo', draggable: 'true', 'data-key': t.id },
    // Stretched like .card-link on session cards: the card opens the editor; the buttons sit above it.
    h('button', { class: 'card-link todo-edit', 'aria-label': `Edit task ${t.title}`, title: compact ? tip : false, onclick: () => act.editTodo(p, t) }),
    h(
      'div',
      { class: 'card-top' },
      // Where a session card has its status dot, so the titles line up: ↻ if recurring, else a dashed ring (not started yet).
      t.recurring
        ? h('span', {
            class: 'recurring', role: 'img',
            title: global ? 'Global: starts in any project and stays here' : 'Recurring: stays here after you start it',
            'aria-label': global ? 'Global task' : 'Recurring task',
          }, '↻')
        : h('span', { class: 'status-dot status-draft', 'aria-hidden': 'true' }),
      h('div', { class: 'card-name' }, t.title),
      h('button', { class: 'icon', title: global ? 'Delete global task' : 'Delete draft', 'aria-label': `Delete task ${t.title}`, onclick: () => act.removeTodo(t) }, '✕'),
      compact ? start : null,
    ),
    compact || !t.text ? null : h('div', { class: 'todo-text' }, t.text),
    compact
      ? null
      : h(
          'div',
          { class: 'card-meta' },
          h('span', { class: 'todo-tag' }, global ? 'global' : 'draft'),
          t.typeName ? h('span', { class: 'type-tag', title: `Task type: ${t.typeName}` }, t.typeName) : null,
          start,
        ),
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

const END_LABEL: Record<EndedSession['endReason'], string> = { terminated: 'terminated', exited: 'exited', gone: 'gone' };

function endTitle(s: EndedSession): string {
  if (s.endReason === 'terminated') return 'Terminated in wrkpanel';
  if (s.endReason === 'exited') return `Claude quit${s.endDetail ? ` (${s.endDetail})` : ''}`;
  return 'Ended outside wrkpanel: its tmux session was killed or crashed';
}

/** One ended session: name, folder, how and when it ended, how long it ran, its artifacts. */
function endedRow(s: EndedSession, home: string, project: Project, act: Actions): HTMLElement {
  const showCwd = s.cwd !== project.path;
  const convs = s.conversations.length;
  const resume = h('button', { class: 'quiet resume', title: 'Start this session again with claude --resume' }, 'Resume');
  resume.addEventListener('click', () => act.resume(s, resume));
  return h(
    'li',
    {},
    h(
      'div',
      { class: 'ended-main' },
      // Opens its conversation, read-only, in a new tab like a session card; Resume is there too.
      h('a', { class: 'ended-name', href: endedPath(s.uid), target: '_blank', title: `${s.name}: show what was said` }, s.name),
      s.prompt
        ? h('button', { class: 'icon info', title: 'Show its task', 'aria-label': `Show the task ${s.name} was started from`, onclick: () => act.prompt(s) }, 'ⓘ')
        : null,
      showCwd ? h('span', { class: 'ended-cwd', title: s.cwd }, tildify(s.cwd, home)) : null,
    ),
    h(
      'div',
      { class: 'ended-meta' },
      s.artifacts.length
        ? h(
            'button',
            { class: 'artifacts-chip', title: s.artifacts.map((a) => a.title || a.url).join('\n'), onclick: () => act.artifacts(s) },
            s.artifacts.length === 1 ? '1 artifact' : `${s.artifacts.length} artifacts`,
          )
        : null,
      s.typeName ? h('span', { class: 'type-tag', title: `Task type: ${s.typeName}` }, s.typeName) : null,
      convs > 1 ? h('span', { title: 'Claude conversations it ran (a new one after each /clear)' }, `${convs} conversations`) : null,
      h('span', { class: `end end-${s.endReason}`, title: endTitle(s) }, END_LABEL[s.endReason]),
      h(
        'span',
        { class: 'ended-when', title: `Started ${new Date(s.created).toLocaleString()}\nEnded ${new Date(s.ended).toLocaleString()}` },
        `${uptime(s.ended)} ago · ran ${duration(s.ended - s.created)}`,
      ),
      convs ? resume : null, // nothing to resume: it reported no conversation (started before badges)
    ),
  );
}

/** The project page's list of ended sessions, latest first. */
function endedSection(ended: { sessions: EndedSession[]; total: number }, home: string, p: Project, act: Actions): HTMLElement {
  const { sessions, total } = ended;
  return h(
    'section',
    { class: 'ended' },
    h('h3', { class: 'section-head' }, `Ended · ${total}`),
    sessions.length
      ? h('ul', { class: 'ended-list' }, ...sessions.map((s) => endedRow(s, home, p, act)))
      : h('div', { class: 'empty' }, 'No ended sessions yet. Sessions that are terminated or exit show here.'),
    total > sessions.length ? h('div', { class: 'ended-more' }, `Showing the latest ${sessions.length} of ${total}.`) : null,
  );
}

/**
 * A project and what runs in it. On the list page (`ended` undefined) the name links to the project
 * page; on the project page (`ended` given) the ended sessions follow the cards.
 */
function group(g: Group, home: string, act: Actions, ended?: { sessions: EndedSession[]; total: number }): HTMLElement {
  const p = g.project;
  const page = ended !== undefined;
  const running = g.cards.filter((c) => c.kind === 'session').length;
  // One grid per non-empty row (see rowOf), each sortable on its own.
  const compact = !act.fullCards(p?.path ?? '');
  const rows: Card[][] = Array.from({ length: ROWS }, () => []);
  for (const c of g.cards) rows[rowOf(c)].push(c);
  rows[0].sort((a, b) => statusRank(a) - statusRank(b)); // stable: each status keeps the drag order
  const grids = rows.flatMap((cards) => {
    if (!cards.length) return [];
    const grid = h(
      'div',
      { class: 'grid' },
      ...cards.map((c) => (c.kind === 'session' ? card(c.s, home, p, act, compact) : todoCard(c.t, p, act, compact))),
    );
    act.sortable(grid);
    return [grid];
  });
  const cards = h('div', { class: 'rows' }, ...(grids.length ? grids : [h('div', { class: 'empty' }, 'No tasks. + Task starts one.')]));
  // On the list page a project moves by dragging its heading (see makeProjectsSortable); "Other folders" stays last.
  const movable = !page && !!p;
  return h(
    'section',
    { class: page ? 'project project-page' : 'project', 'data-path': movable && p ? p.path : false },
    h(
      'header',
      { class: 'project-head', draggable: movable ? 'true' : false },
      movable
        ? h('span', { class: 'project-grip', title: 'Drag to move the project (or Alt+↑/↓ with its name focused)', 'aria-hidden': 'true' }, '⠿')
        : null,
      h(
        'div',
        { class: 'project-title' },
        page || !p
          ? h(page ? 'h1' : 'h2', {}, p ? p.name : 'Other folders')
          : h(
              'h2',
              {},
              h(
                'a',
                // Not draggable itself: a drag moves the whole project (see makeProjectsSortable).
                { class: 'project-link', href: projectPath(p.path), 'data-nav': true, draggable: 'false', title: 'Open the project: running and ended sessions' },
                p.name,
                h('span', { class: 'project-arrow', 'aria-hidden': 'true' }, '›'),
              ),
            ),
        p ? h('span', { class: 'project-path', title: p.path }, tildify(p.path, home)) : null,
      ),
      h(
        'div',
        { class: 'project-actions' },
        detailsToggle(compact, 'folder, note, status, uptime, type, artifacts', () => act.setFullCards(p?.path ?? '', compact)),
        p
          ? h(
              'button',
              {
                class: 'quiet action-icon',
                'aria-label': `Remove ${p.name}`,
                title: 'Remove from wrkpanel (folder and sessions are not touched)',
                onclick: () => act.removeProject(p, g.todos),
              },
              svgIcon(ICON.trash),
            )
          : null,
        p
          ? h(
              'button',
              {
                class: 'action-icon',
                'aria-label': 'New session',
                title: 'New session: start Claude here with no message, named "untitled <date>", and open it',
                onclick: (e: Event) => act.emptySession(p, e.currentTarget as HTMLButtonElement),
              },
              svgIcon(ICON.terminal, 16, '0 0 16 16'),
            )
          : null,
        p
          ? h('button', { class: 'primary', title: 'A title and a note for Claude: start it now, or save it as a draft', onclick: () => act.newTodo(p) }, '+ Task')
          : null,
      ),
    ),
    // Sessions and drafts share one order, shown in fixed rows (drag to rearrange within a row); the heading counts both.
    page ? h('h3', { class: 'section-head' }, `Running · ${running}${g.todos ? ` · Drafts · ${g.todos}` : ''}`) : null,
    cards,
    p && ended ? endedSection(ended, home, p, act) : null,
    p && g.artifacts.length ? projectArtifacts(p, g.artifacts, act) : null,
  );
}

/**
 * Global tasks: recurring tasks that belong to no project, kept for reuse. Last on the list page, after
 * every project; ▶ asks which project to start in. Not a project: it doesn't move, and has no data-path.
 */
function globalSection(todos: Todo[], act: Actions): HTMLElement {
  const compact = !act.fullCards(GLOBAL_KEY);
  const grid = h('div', { class: 'grid' }, ...todos.map((t) => todoCard(t, null, act, compact)));
  act.sortable(grid);
  return h(
    'section',
    { class: 'project global-tasks' },
    h(
      'header',
      { class: 'project-head' },
      h(
        'div',
        { class: 'project-title' },
        h('h2', {}, 'Global tasks'),
        h('span', { class: 'global-note' }, 'Start in any project'),
      ),
      h(
        'div',
        { class: 'project-actions' },
        detailsToggle(compact, 'note, type', () => act.setFullCards(GLOBAL_KEY, compact)),
        h('button', { class: 'primary', title: 'A recurring task that starts in any project', onclick: () => act.newTodo(null) }, '+ Global task'),
      ),
    ),
    h('div', { class: 'rows' }, grid),
  );
}

/** The keys of a grid's cards, in page order. */
function keysOf(grid: HTMLElement): string[] {
  return [...grid.children].map((el) => (el as HTMLElement).dataset.key).filter((k): k is string => !!k);
}

/** The keys of a project's cards, row after row: a grid's order, saved with its neighbours' in place. */
function projectKeys(grid: HTMLElement): string[] {
  const rows = grid.parentElement;
  return rows ? [...rows.children].flatMap((el) => keysOf(el as HTMLElement)) : keysOf(grid);
}

/** The card or project being dragged; the list holds off re-rendering while either is set. */
interface Drag {
  card: HTMLElement | null;
  /** A project's section on the list page. */
  project: HTMLElement | null;
}

/**
 * Reorder a grid's cards by drag and drop: the card moves in the page as it is dragged over the others
 * (before a card when over its left half, after it when over its right half); on drop `commit` gets the
 * new order. Esc or a drop outside the grid puts it back. Alt+arrow keys move a focused card one place.
 * Cards stay in their own row of their project: a drag over another grid does nothing.
 */
function makeSortable(grid: HTMLElement, drag: Drag, commit: (keys: string[] | null, focus?: string) => void): void {
  let before: string[] = [];
  let dropped = false;
  const cardAt = (t: EventTarget | null) => {
    const c = t instanceof Element ? t.closest<HTMLElement>('.card[data-key]') : null;
    return c && c.parentElement === grid ? c : null;
  };

  grid.addEventListener('dragstart', (e) => {
    const card = cardAt(e.target);
    if (!card || !e.dataTransfer) return;
    drag.card = card;
    before = keysOf(grid);
    dropped = false;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-wrkpanel-card', card.dataset.key!); // Firefox drags nothing without data
    requestAnimationFrame(() => drag.card === card && card.classList.add('dragging')); // after the browser took the drag image
  });

  grid.addEventListener('dragover', (e) => {
    const card = drag.card;
    if (!card || card.parentElement !== grid) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const over = cardAt(e.target);
    let ref: Element | null | undefined; // insert the card before this (null: at the end)
    if (over && over !== card) {
      const r = over.getBoundingClientRect();
      ref = e.clientX > r.left + r.width / 2 ? over.nextElementSibling : over;
    } else if (!over && e.target === grid) {
      const last = grid.lastElementChild;
      const r = last?.getBoundingClientRect();
      if (last !== card && r && (e.clientY > r.bottom || (e.clientY >= r.top && e.clientX > r.right))) ref = null;
    }
    if (ref !== undefined && ref !== card && ref !== card.nextElementSibling) grid.insertBefore(card, ref);
  });

  grid.addEventListener('drop', (e) => {
    if (!drag.card || drag.card.parentElement !== grid) return;
    e.preventDefault();
    dropped = true;
  });

  grid.addEventListener('dragend', () => {
    const card = drag.card;
    if (!card) return;
    drag.card = null;
    card.classList.remove('dragging');
    const after = keysOf(grid);
    if (dropped && after.join() !== before.join()) return commit(after);
    if (!dropped) {
      const byKey = new Map([...grid.children].map((el) => [(el as HTMLElement).dataset.key, el]));
      for (const k of before) grid.append(byKey.get(k)!);
    }
    commit(null);
  });

  grid.addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const dir = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : 0;
    const card = cardAt(e.target);
    if (!dir || !card) return;
    e.preventDefault();
    const sibling = dir < 0 ? card.previousElementSibling : card.nextElementSibling;
    if (!sibling) return;
    grid.insertBefore(card, dir < 0 ? sibling : sibling.nextElementSibling);
    (e.target as HTMLElement).focus(); // moving it in the page dropped the focus
    commit(keysOf(grid), card.dataset.key);
  });
}

/** The paths of the list page's projects, in page order ("Other folders" has none). */
function pathsOf(groups: HTMLElement): string[] {
  return [...groups.children].map((el) => (el as HTMLElement).dataset.path).filter((p): p is string => !!p);
}

/**
 * Reorder the list page's projects by dragging their headings: the project moves in the page as it is
 * dragged over the others (before one when over its top half, after it when over its bottom half); on
 * drop `commit` gets the new order. Esc or a drop outside the list puts it back. Alt+↑/↓ with a
 * project's name focused moves it one place. "Other folders" is not a project and stays last.
 */
function makeProjectsSortable(groups: HTMLElement, drag: Drag, commit: (paths: string[] | null, focus?: string) => void): void {
  let before: string[] = [];
  let dropped = false;
  const projectAt = (t: EventTarget | null) => {
    const sec = t instanceof Element ? t.closest<HTMLElement>('.project[data-path]') : null;
    return sec && sec.parentElement === groups ? sec : null;
  };
  /** The project before or after `sec`, skipping "Other folders". */
  const neighbour = (sec: HTMLElement, dir: number) => {
    const el = dir < 0 ? sec.previousElementSibling : sec.nextElementSibling;
    return el instanceof HTMLElement && el.dataset.path ? el : null;
  };

  groups.addEventListener('dragstart', (e) => {
    const head = e.target instanceof Element ? e.target.closest('.project-head') : null;
    const sec = head && projectAt(head);
    if (!sec || !e.dataTransfer) return;
    drag.project = sec;
    before = pathsOf(groups);
    dropped = false;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-wrkpanel-project', sec.dataset.path!); // Firefox drags nothing without data
    requestAnimationFrame(() => drag.project === sec && sec.classList.add('dragging')); // after the browser took the drag image
  });

  groups.addEventListener('dragover', (e) => {
    const sec = drag.project;
    if (!sec) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const over = projectAt(e.target);
    if (!over || over === sec) return;
    const r = over.getBoundingClientRect();
    const ref = e.clientY > r.top + r.height / 2 ? over.nextElementSibling : over; // insert before this (null: at the end)
    if (ref !== sec && ref !== sec.nextElementSibling) groups.insertBefore(sec, ref);
  });

  groups.addEventListener('drop', (e) => {
    if (!drag.project) return;
    e.preventDefault();
    dropped = true;
  });

  groups.addEventListener('dragend', () => {
    const sec = drag.project;
    if (!sec) return;
    drag.project = null;
    sec.classList.remove('dragging');
    const after = pathsOf(groups);
    if (dropped && after.join('\0') !== before.join('\0')) return commit(after);
    if (!dropped) {
      const byPath = new Map([...groups.children].map((el) => [(el as HTMLElement).dataset.path, el]));
      const other = [...groups.children].filter((el) => !(el as HTMLElement).dataset.path); // "Other folders"
      for (const p of before) groups.append(byPath.get(p)!);
      groups.append(...other);
    }
    commit(null);
  });

  groups.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const dir = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    const head = e.target instanceof Element ? e.target.closest('.project-head') : null;
    const sec = head && projectAt(head);
    if (!dir || !sec) return;
    e.preventDefault();
    const other = neighbour(sec, dir);
    if (!other) return;
    groups.insertBefore(sec, dir < 0 ? other : other.nextElementSibling);
    (e.target as HTMLElement).focus(); // moving it in the page dropped the focus
    commit(pathsOf(groups), sec.dataset.path);
  });
}

/**
 * The list page (every project and its running sessions), or with `only` the project page: one
 * project's running sessions and draft tasks, and its last ENDED_MAX ended sessions.
 */
export function listView(root: HTMLElement, only?: string): Cleanup {
  document.title = 'wrkpanel';
  const groups = h('div', { class: 'groups' });
  const status = h('div', { class: 'status' });

  const addProject = addProjectDialog(() => refreshNow());
  const rename = renameDialog(() => refreshNow());
  // Started or saved from the dialog: the session's card goes first; clicking it opens the session.
  const todo = todoDialog(() => refreshNow());
  const startIn = startInDialog(() => refreshNow()); // ▶ on a global task
  /** The projects from the last refresh, for the task dialog's and the start dialog's project lists. */
  let projectList: Project[] = [];
  const todoInfo = todoInfoDialog();
  const todoTypes = todoTypesDialog(() => refreshNow());
  const artifacts = artifactsDialog();
  const appearance = appearanceDialog({ sample: true }); // no terminal here: the dialog shows a sample
  const openArtifacts = new Set<string>(); // project paths
  const fullCards = loadFullCards();
  const drag: Drag = { card: null, project: null };
  /** A card moved with the keyboard: focus it again once the list re-renders. */
  let refocus: string | null = null;
  /** A project moved with the keyboard (its path): focus its name again once the list re-renders. */
  let refocusProject: string | null = null;

  /** A grid's new card order (null: the drag was undone): save it, then show what the server has. */
  async function commitOrder(keys: string[] | null, focus?: string): Promise<void> {
    if (keys) {
      refocus = focus ?? null;
      try {
        await api.reorder(keys);
      } catch (err) {
        alert(`Reorder failed: ${(err as Error).message}`);
        lastKey = ''; // the page shows the new order: draw the saved one again
      }
    }
    refreshNow();
  }

  /** The projects' new order (null: the drag was undone): save it, then show what the server has. */
  async function commitProjectOrder(paths: string[] | null, focus?: string): Promise<void> {
    if (paths) {
      refocusProject = focus ?? null;
      try {
        await api.reorderProjects(paths);
      } catch (err) {
        alert(`Reorder failed: ${(err as Error).message}`);
        lastKey = ''; // the page shows the new order: draw the saved one again
      }
    }
    refreshNow();
  }
  if (!only) makeProjectsSortable(groups, drag, (paths, focus) => void commitProjectOrder(paths, focus));

  const act: Actions = {
    artifacts: (s) => artifacts.open(`Artifacts in ${s.name}`, s.artifacts),
    prompt: (s) => todoInfo.show(s),
    async resume(s, button) {
      button.disabled = true;
      try {
        const session = await api.resume(s.uid);
        openSession(session.id);
      } catch (err) {
        button.disabled = false;
        alert(`Resume failed: ${(err as Error).message}`);
      }
      refreshNow(); // its row turns back into a card
    },
    artifactsOpen: (p) => openArtifacts.has(p.path),
    setArtifactsOpen: (p, open) => void (open ? openArtifacts.add(p.path) : openArtifacts.delete(p.path)),
    fullCards: (key) => fullCards.has(key),
    setFullCards(key, on) {
      if (on) fullCards.add(key);
      else fullCards.delete(key);
      saveFullCards(fullCards);
      lastKey = ''; // nothing the server sends changed: draw again anyway
      refreshNow();
    },
    sortable: (grid) => makeSortable(grid, drag, (keys, focus) => void commitOrder(keys && projectKeys(grid), focus)),
    rename: (s) => rename.open(s.id, s.name),
    todoInfo: (s) => todoInfo.open(s.id),
    newTodo: (p) => todo.open(projectList, p),
    async emptySession(p, button) {
      button.disabled = true;
      try {
        const session = await api.emptySession(p.path);
        openSession(session.id);
      } catch (err) {
        button.disabled = false;
        alert(`Start failed: ${(err as Error).message}`);
        refreshNow();
      }
    },
    editTodo: (p, t) => todo.open(projectList, p, t),
    async removeTodo(t) {
      const what = t.project === GLOBAL ? `the global task "${t.title}"? Every project loses it` : `the draft "${t.title}"`;
      if (!confirm(`Delete ${what}?`)) return;
      try {
        await api.removeTodo(t.id);
      } catch (err) {
        alert(`Delete failed: ${(err as Error).message}`);
      }
      refreshNow();
    },
    async startTodo(t, button) {
      if (t.project === GLOBAL) return startIn.open(t, projectList); // the card stays: no need to disable ▶
      button.disabled = true;
      try {
        await api.startTodo(t.id);
        if (t.recurring) button.disabled = false; // the card stays, for the next start
        refreshNow(); // the session's card goes first; clicking it opens the session
      } catch (err) {
        button.disabled = false;
        alert(`Start failed: ${(err as Error).message}`);
        refreshNow();
      }
    },
    async removeProject(p, todos) {
      const kept = todos ? ` Its ${todos === 1 ? 'draft is' : `${todos} drafts are`} kept and show again if you add the folder back.` : '';
      if (!confirm(`Remove "${p.name}" from wrkpanel?\n\nThe folder is not touched, and running sessions keep running under "Other folders".${kept}`)) return;
      try {
        await api.removeProject(p.path);
      } catch (err) {
        alert(`Remove failed: ${(err as Error).message}`);
        return refreshNow();
      }
      if (only) navigate('/'); // its page has nothing left to show
      else refreshNow();
    },
  };

  function appearanceButton(): HTMLElement {
    return h('button', { class: 'icon appearance-btn', title: 'Appearance: terminal colors, font and cursor', 'aria-label': 'Appearance', onclick: () => appearance.open() }, '◐');
  }

  function typesButton(): HTMLElement {
    return h('button', { title: 'Prebuilt instructions that go with a task, and the type new tasks get', onclick: () => todoTypes.open() }, 'Task types');
  }

  root.append(
    h(
      'main',
      { class: 'list' },
      only
        ? h(
            'nav',
            { class: 'list-head crumbs' },
            h('a', { class: 'button quiet back', href: '/', 'data-nav': true }, '← All projects'),
            usageMeter(),
            h('div', { class: 'head-actions' }, appearanceButton(), typesButton()),
          )
        : h(
            'header',
            { class: 'list-head' },
            h('h1', {}, 'wrkpanel'),
            usageMeter(),
            h('div', { class: 'head-actions' }, appearanceButton(), typesButton(), h('button', { onclick: () => addProject.open() }, 'Add project')),
          ),
      status,
      groups,
    ),
    addProject.el,
    rename.el,
    todo.el,
    startIn.el,
    todoInfo.el,
    todoTypes.el,
    artifacts.el,
    appearance.el,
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
      const [{ home, projects, sessions, todos, artifacts: links }, ended] = await Promise.all([
        api.sessions(),
        only ? api.history(only, ENDED_MAX) : Promise.resolve(undefined),
      ]);
      if (!alive) return;
      projectList = projects;
      status.textContent = '';
      status.className = 'status';
      // Re-render only when something visible changed (keeps hover/focus stable), but uptime ticks.
      const key = JSON.stringify([
        projects.map((p) => p.path),
        todos.map((t) => [t.id, t.project, t.title, t.text, t.pos, t.typeName, t.recurring]),
        sessions.map((s) => [s.id, s.uid, s.pos, s.name, s.cwd, s.todo, s.todoType, s.attached, uptime(s.created), s.status?.state, s.status?.detail, s.status && uptime(s.status.since), s.artifacts.map((a) => [a.url, a.title])]),
        links.map((a) => [a.url, a.title, a.cwds, uptime(a.last)]),
        ended && [ended.total, ended.sessions.map((s) => [s.uid, s.name, s.endReason, uptime(s.ended), s.artifacts.map((a) => [a.url, a.title]), s.conversations.length])],
      ]);
      // Not mid-drag: that would drop the card or project being dragged. The drop refreshes again.
      if (key !== lastKey && !drag.card && !drag.project) {
        lastKey = key;
        const list = groupSessions(projects, sessions, todos, links);
        if (only) {
          const g = list.find((x) => x.project?.path === only);
          document.title = g ? `${g.project!.name} · wrkpanel` : 'wrkpanel';
          groups.replaceChildren(
            g ? group(g, home, act, ended) : h('div', { class: 'empty' }, `${tildify(only, home)} is not a wrkpanel project.`),
          );
        } else {
          const global = todos.filter((t) => t.project === GLOBAL);
          groups.replaceChildren(
            ...(list.length
              ? list.map((g) => group(g, home, act))
              : [h('div', { class: 'empty' }, 'No projects yet. Add a project folder, then start sessions in it.')]),
            ...(global.length ? [globalSection(global, act)] : []),
          );
        }
        if (refocus) {
          const moved = [...groups.querySelectorAll<HTMLElement>('.card[data-key]')].find((c) => c.dataset.key === refocus);
          if (document.activeElement === document.body) moved?.querySelector<HTMLElement>('.card-link')?.focus();
          refocus = null;
        }
        if (refocusProject) {
          const moved = [...groups.querySelectorAll<HTMLElement>('.project[data-path]')].find((p) => p.dataset.path === refocusProject);
          if (document.activeElement === document.body) moved?.querySelector<HTMLElement>('.project-link')?.focus();
          refocusProject = null;
        }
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
    } else if (!document.hidden) {
      timer = window.setTimeout(refresh, REFRESH_MS);
    }
  }

  function refreshNow(): void {
    clearTimeout(timer);
    refresh();
  }
  function onVisibility(): void {
    if (!document.hidden) refreshNow();
  }
  document.addEventListener('visibilitychange', onVisibility);
  refresh();

  return () => {
    alive = false;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisibility);
    addProject.el.remove();
    rename.el.remove();
    todo.el.remove();
    startIn.el.remove();
    todoInfo.el.remove();
    todoTypes.el.remove();
    artifacts.el.remove();
    appearance.el.remove();
  };
}
