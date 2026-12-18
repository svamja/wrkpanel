import {
  api, artifactName, GLOBAL, h, MODE_LABEL, MODEL_LABEL, tildify, uptime,
  type Appearance, type Artifact, type EndedSession, type Project, type Scheme, type Session, type StartedTodo, type StartMode, type Todo, type TodoType,
} from './api';
import {
  activePreset, ansiColors, cachedAppearance, DEFAULT_APPEARANCE, loadAppearance, PRESETS, presetOf, saveAppearance, schemeOf, type Preset,
} from './themes';

export interface FormDialog {
  el: HTMLDialogElement;
  /** Reset the form, show the dialog, focus the first input. */
  open: (title: string) => void;
  close: () => void;
}

/**
 * A modal form: title, fields, an error line, Cancel / submit. `onSubmit` throws to show its message
 * in the error line; the buttons are disabled while it runs. `alt` adds a second submit button on the
 * left (`alt` is true when it was the one pressed); Enter still presses the main one, which comes
 * first in the form.
 */
export function formDialog(opts: {
  submit: string;
  alt?: string;
  fields: Node[];
  onSubmit: (close: () => void, alt: boolean) => Promise<void>;
  onOpen?: () => void;
}): FormDialog {
  const title = h('h2', {});
  const error = h('div', { class: 'form-error' });
  const submit = h('button', { type: 'submit', class: 'primary' }, opts.submit);
  const alt = opts.alt ? h('button', { type: 'submit', class: 'form-alt' }, opts.alt) : null;
  const form = h(
    'form',
    { method: 'dialog', class: 'form' },
    title,
    ...opts.fields,
    error,
    h('div', { class: 'form-actions' }, h('button', { type: 'button', onclick: () => el.close() }, 'Cancel'), submit, alt),
  );
  const el = h('dialog', { class: 'dialog' }, form);
  const close = () => el.close();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    submit.disabled = true;
    if (alt) alt.disabled = true;
    try {
      await opts.onSubmit(close, alt !== null && e.submitter === alt);
    } catch (err) {
      error.textContent = (err as Error).message;
    } finally {
      submit.disabled = false;
      if (alt) alt.disabled = false;
    }
  });

  return {
    el,
    close,
    open(text: string) {
      form.reset();
      title.textContent = text;
      error.textContent = '';
      opts.onOpen?.();
      el.showModal();
      form.querySelector('input')?.focus();
    },
  };
}

/** Add a project folder (suggestions come from your recent Claude projects). */
export function addProjectDialog(onAdded: (p: Project) => void): { el: HTMLDialogElement; open: () => void } {
  const path = h('input', { name: 'path', required: true, list: 'wp-folders', placeholder: '~/Projects/my-app', autocomplete: 'off' });
  const datalist = h('datalist', { id: 'wp-folders' });
  const d = formDialog({
    submit: 'Add project',
    fields: [h('label', {}, 'Project folder', path), datalist],
    async onSubmit(close) {
      const p = await api.addProject(path.value);
      close();
      onAdded(p);
    },
    onOpen() {
      api
        .folders()
        .then((r) => datalist.replaceChildren(...r.folders.map((f) => h('option', { value: tildify(f, r.home) }))))
        .catch(() => {}); // suggestions are optional
    },
  });
  return { el: d.el, open: () => d.open('Add project') };
}

/** Rename a session. The id and URL stay the same; only the shown name changes. */
export function renameDialog(onRenamed: (id: string, name: string) => void): {
  el: HTMLDialogElement;
  open: (id: string, current: string) => void;
} {
  const name = h('input', { name: 'name', required: true, maxlength: '60', autocomplete: 'off' });
  let id = '';
  const d = formDialog({
    submit: 'Rename',
    fields: [h('label', {}, 'Session name', name)],
    async onSubmit(close) {
      const r = await api.rename(id, name.value);
      close();
      onRenamed(r.id, r.name);
    },
  });
  return {
    el: d.el,
    open(sessionId: string, current: string) {
      id = sessionId;
      d.open('Rename session');
      name.value = current; // after open(): form.reset() would clear it
      name.select();
    },
  };
}

const modeLabel = (mode: string) => MODE_LABEL[mode as StartMode] ?? mode;
const modelLabel = (model: string | null) => (model ? (MODEL_LABEL[model] ?? model) : 'Default');

/**
 * Add or edit a task (a todo in the code and the API): a title, a note, a type and a model, under a project. A
 * task is the only way to start a session. "▶ Start" (Enter, ⌘/Ctrl+Enter in the note) saves it and
 * starts a session with it as the first prompt; "Save Draft" parks it as a card, whose ▶ starts it
 * later. `onSaved` gets the started session's id, or nothing for a draft. The Type list is fetched on
 * open; a new task starts on the default type. Model is unset by default: Claude starts with its own default model.
 *
 * "Belongs to" picks the task's project, or Global: a task kept for reuse that starts in any project
 * (always recurring). Changing it moves the task. A global task's ▶ Start runs in the "Start in" project.
 */
export function todoDialog(onSaved: (startedId?: string) => void): {
  el: HTMLDialogElement;
  /** `p`: the project it was opened from (null: the Global section); `projects`: every project, for the pickers. */
  open: (projects: Project[], p: Project | null, todo?: Todo) => void;
} {
  const title = h('input', { name: 'title', required: true, maxlength: '120', placeholder: 'e.g. Add CSV export to reports', autocomplete: 'off' });
  const text = h('textarea', { name: 'text', rows: '8', placeholder: 'Details for Claude: what to do, where to look, how to check it' });
  const type = h('select', { name: 'type' });
  const hint = h('div', { class: 'type-hint' });
  const model = h('select', { name: 'model', title: 'claude --model; Default leaves it to Claude' });
  /** The options, plus `current` when it is a model the list doesn't offer (set through the API). */
  function fillModels(current: string): void {
    const names = Object.keys(MODEL_LABEL);
    if (!names.includes(current)) names.push(current);
    model.replaceChildren(...names.map((m) => h('option', { value: m, selected: m === current }, modelLabel(m))));
  }
  fillModels('');
  const recurring = h('input', { type: 'checkbox', name: 'recurring' });
  const scope = h('select', { name: 'scope', title: 'Global: kept for reuse, started in any project (always recurring)' });
  const startIn = h('select', { name: 'start-in', title: 'The project a global task starts in' });
  const startInLabel = h('label', {}, 'Start in', startIn);
  /** Recurring as the user left it, put back when Belongs to turns from Global to a project. */
  let ownRecurring = false;
  /** Global: recurring is forced on and the Start in list shows. */
  function showScope(): void {
    const global = scope.value === GLOBAL;
    if (global && !recurring.disabled) ownRecurring = recurring.checked;
    else if (!global && recurring.disabled) recurring.checked = ownRecurring;
    if (global) recurring.checked = true;
    recurring.disabled = global;
    startInLabel.hidden = !global;
  }
  scope.addEventListener('change', showScope);
  let editing: Todo | null = null;
  let types: TodoType[] | null = null; // null until fetched: the server picks (default, or the todo's own)
  const d = formDialog({
    submit: '▶ Start',
    alt: 'Save Draft',
    fields: [
      h('label', {}, 'Title', title),
      h('div', { class: 'form-row' }, h('label', {}, 'Belongs to', scope), startInLabel),
      h('label', {}, 'Type', type, hint),
      h('label', {}, 'Model', model),
      h('label', {}, 'Note', text),
      h(
        'label',
        { class: 'check', title: 'Each ▶ Start opens a new session and the task stays here as a draft (a global task always does)' },
        recurring,
        '↻ Recurring: keep this task after starting it',
      ),
    ],
    async onSubmit(close, draft) {
      const t = types ? type.value : undefined;
      const where = scope.value;
      const saved = editing
        ? await api.updateTodo(editing.id, title.value, text.value, t, recurring.checked, model.value, where)
        : await api.addTodo(where, title.value, text.value, t, recurring.checked, model.value);
      editing = saved; // a failed start below leaves it saved: pressing again updates, not adds
      if (draft) {
        close();
        return onSaved();
      }
      let session: Session;
      try {
        if (where === GLOBAL) rememberStartIn(startIn.value);
        session = await api.startTodo(saved.id, where === GLOBAL ? startIn.value : undefined);
      } catch (err) {
        onSaved(); // the card shows the saved draft
        throw new Error(`Saved as a draft, but the session did not start: ${(err as Error).message}`);
      }
      close();
      onSaved(session.id);
    },
  });
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      text.form?.requestSubmit();
    }
  });
  /** What the chosen type adds: its start mode and the start of its instructions. */
  function showHint(): void {
    const t = types?.find((x) => x.id === type.value);
    hint.textContent = t ? `${modeLabel(t.mode)}${t.instructions ? ` · adds: ${t.instructions}` : ' · no instructions'}` : 'No instructions · Normal';
    hint.title = t?.instructions ?? '';
  }
  type.addEventListener('change', showHint);
  /** Fill the Type list; `selected` is a type id, '' for none, or undefined for the default. */
  function fillTypes(list: TodoType[], selected: string | undefined): void {
    types = list;
    const pick = selected ?? list.find((t) => t.isDefault)?.id ?? '';
    type.replaceChildren(
      ...list.map((t) => h('option', { value: t.id, selected: t.id === pick }, t.isDefault ? `${t.name} ★` : t.name)),
      h('option', { value: '', selected: pick === '' }, 'None'),
    );
    type.disabled = false;
    showHint();
  }
  let seq = 0;
  return {
    el: d.el,
    open(projects: Project[], p: Project | null, todo?: Todo) {
      editing = todo ?? null;
      types = null;
      type.replaceChildren(h('option', {}, todo ? (todo.typeName ?? 'None') : 'Loading…'));
      type.disabled = true;
      hint.textContent = '';
      recurring.disabled = false; // before open(): form.reset() leaves a disabled box disabled
      d.open(todo ? (todo.project === GLOBAL ? 'Edit global task' : 'Edit task') : p ? `New task in ${p.name}` : 'New global task');
      // after open(): form.reset() would put back the first fill's choices and clear the fields
      fillModels(todo?.model ?? '');
      const own = todo ? todo.project : (p?.path ?? GLOBAL);
      scope.replaceChildren(
        ...projects.map((x) => h('option', { value: x.path, selected: x.path === own }, x.name)),
        h('option', { value: GLOBAL, selected: own === GLOBAL }, 'Global (any project)'),
      );
      fillProjects(startIn, projects, p?.path);
      if (todo) {
        title.value = todo.title;
        text.value = todo.text;
        recurring.checked = todo.recurring;
      }
      ownRecurring = recurring.checked;
      showScope();
      const n = ++seq;
      api
        .todoTypes()
        .then((r) => n === seq && fillTypes(r.types, todo ? (todo.type ?? '') : undefined))
        .catch(() => {
          if (n === seq) hint.textContent = 'Could not load the types; saving keeps the task\'s type (a new one gets the default).';
        });
    },
  };
}

/** The project a global task last started in, kept in this browser: the next start's default. */
const START_IN_KEY = 'wrkpanel.globalStartIn';

function rememberStartIn(path: string): void {
  try {
    localStorage.setItem(START_IN_KEY, path);
  } catch {
    // private mode or storage full: the default is the first project
  }
}

/** Fill a project list; picks `prefer`, else the project a global task last started in, else the first. */
function fillProjects(select: HTMLSelectElement, projects: Project[], prefer?: string): void {
  let last: string | null = null;
  try {
    last = localStorage.getItem(START_IN_KEY);
  } catch {
    // no storage: the first project
  }
  const pick = [prefer, last].find((x) => x && projects.some((p) => p.path === x)) ?? projects[0]?.path;
  select.replaceChildren(...projects.map((p) => h('option', { value: p.path, selected: p.path === pick }, p.name)));
}

/** ▶ on a global task: pick the project to start it in. `onStarted` gets the new session's id. */
export function startInDialog(onStarted: (id: string) => void): {
  el: HTMLDialogElement;
  open: (todo: Todo, projects: Project[]) => void;
} {
  const select = h('select', { name: 'project', required: true });
  let todo: Todo | null = null;
  const d = formDialog({
    submit: '▶ Start',
    fields: [h('label', {}, 'Start in', select)],
    async onSubmit(close) {
      if (!todo) return;
      if (!select.value) throw new Error('Add a project first: a global task starts in one of your projects.');
      rememberStartIn(select.value);
      const session = await api.startTodo(todo.id, select.value);
      close();
      onStarted(session.id);
    },
  });
  return {
    el: d.el,
    open(t: Todo, projects: Project[]) {
      todo = t;
      d.open(`Start "${t.title}"`);
      fillProjects(select, projects); // after open(): form.reset() would put back the first option
      select.focus();
    },
  };
}

/**
 * Manage task types: the list (★ picks the type new tasks get, or None), and an editor for one type:
 * name, start mode, instructions. Changes save right away; `onChanged` refreshes the cards.
 */
export function todoTypesDialog(onChanged: () => void): { el: HTMLDialogElement; open: () => void } {
  const error = h('div', { class: 'form-error' });
  const list = h('ul', { class: 'type-list' });
  const close = h('button', { type: 'button', class: 'primary', onclick: () => el.close() }, 'Close');
  const listView = h(
    'div',
    { class: 'form' },
    h('h2', {}, 'Task types'),
    h(
      'p',
      { class: 'form-help' },
      "A type's instructions go after a task's title and note when it starts, and its mode picks how Claude starts. ★ marks the type new tasks get.",
    ),
    list,
    error,
    h(
      'div',
      { class: 'form-actions' },
      h('button', { type: 'button', class: 'form-alt', onclick: () => edit(null) }, '+ New type'),
      close,
    ),
  );

  const name = h('input', { name: 'name', required: true, maxlength: '40', autocomplete: 'off', placeholder: 'e.g. Bug fix' });
  const mode = h(
    'select',
    { name: 'mode' },
    ...(Object.keys(MODE_LABEL) as StartMode[]).map((m) => h('option', { value: m }, m ? `${MODE_LABEL[m]} (--permission-mode ${m})` : 'Normal')),
  );
  const instructions = h('textarea', { name: 'instructions', rows: '10', placeholder: 'How Claude should work on tasks of this type' });
  const isDefault = h('input', { type: 'checkbox', name: 'isDefault' });
  const editTitle = h('h2', {});
  const editError = h('div', { class: 'form-error' });
  const save = h('button', { type: 'submit', class: 'primary' }, 'Save');
  const del = h('button', { type: 'button', class: 'form-alt danger' }, 'Delete');
  const editView = h(
    'form',
    { method: 'dialog', class: 'form', hidden: true },
    editTitle,
    h('label', {}, 'Name', name),
    h('label', {}, 'Start mode', mode),
    h('label', {}, 'Instructions', instructions),
    h('label', { class: 'check' }, isDefault, 'Default for new tasks'),
    editError,
    h('div', { class: 'form-actions' }, h('button', { type: 'button', onclick: () => show() }, 'Back'), save, del),
  );
  const el = h('dialog', { class: 'dialog types-dialog' }, listView, editView);

  let types: TodoType[] = [];
  let editing: TodoType | null = null;

  async function load(): Promise<void> {
    try {
      types = (await api.todoTypes()).types;
      render();
    } catch (err) {
      error.textContent = `Could not load the types: ${(err as Error).message}`;
    }
  }

  async function setDefault(id: string): Promise<void> {
    error.textContent = '';
    try {
      await api.setDefaultTodoType(id);
      onChanged();
    } catch (err) {
      error.textContent = (err as Error).message;
    }
    await load();
  }

  function row(t: TodoType | null): HTMLElement {
    const on = t ? t.isDefault : !types.some((x) => x.isDefault);
    const label = t ? t.name : 'None';
    return h(
      'li',
      { class: on ? 'type-row default' : 'type-row' },
      h(
        'button',
        {
          type: 'button',
          class: 'icon star',
          'aria-pressed': on ? 'true' : 'false',
          title: on ? 'New tasks get this type' : 'Make this the type new tasks get',
          'aria-label': `Default: ${label}`,
          onclick: () => !on && void setDefault(t?.id ?? ''),
        },
        on ? '★' : '☆',
      ),
      t
        ? h(
            'button',
            { type: 'button', class: 'type-open', onclick: () => edit(t), title: 'Edit' },
            h('span', { class: 'type-name' }, t.name),
            h('span', { class: 'type-meta' }, `${modeLabel(t.mode)}${t.instructions ? ` · ${t.instructions}` : ' · no instructions'}`),
          )
        : h('div', { class: 'type-open' }, h('span', { class: 'type-name' }, 'None'), h('span', { class: 'type-meta' }, 'No instructions · Normal')),
    );
  }

  function render(): void {
    list.replaceChildren(...types.map((t) => row(t)), row(null));
  }

  function show(): void {
    editView.hidden = true;
    listView.hidden = false;
    void load();
    close.focus();
  }

  function edit(t: TodoType | null): void {
    editing = t;
    editView.reset();
    editError.textContent = '';
    editTitle.textContent = t ? 'Edit task type' : 'New task type';
    del.hidden = !t;
    if (t) {
      name.value = t.name;
      mode.value = t.mode;
      instructions.value = t.instructions;
      isDefault.checked = t.isDefault;
    }
    listView.hidden = true;
    editView.hidden = false;
    name.focus();
  }

  editView.addEventListener('submit', async (e) => {
    e.preventDefault();
    editError.textContent = '';
    save.disabled = true;
    try {
      const body = { name: name.value, instructions: instructions.value, mode: mode.value as StartMode, isDefault: isDefault.checked };
      if (editing) await api.updateTodoType(editing.id, body);
      else await api.addTodoType(body);
      onChanged();
      show();
    } catch (err) {
      editError.textContent = (err as Error).message;
    } finally {
      save.disabled = false;
    }
  });
  del.addEventListener('click', async () => {
    if (!editing || !confirm(`Delete the task type "${editing.name}"?\n\nDrafts of this type move to None. Sessions already started keep what they were sent.`)) return;
    editError.textContent = '';
    try {
      await api.removeTodoType(editing.id);
      onChanged();
      show();
    } catch (err) {
      editError.textContent = (err as Error).message;
    }
  });
  instructions.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      editView.requestSubmit();
    }
  });

  return {
    el,
    open() {
      error.textContent = '';
      list.replaceChildren(h('li', { class: 'empty-note' }, 'Loading…'));
      el.showModal();
      show();
    },
  };
}

/** What an ended session's record keeps of the task it was started from. */
type StartedFrom = Pick<EndedSession, 'prompt' | 'typeName' | 'typeText' | 'typeMode' | 'model'>;

/**
 * Read-only: the task a session was started from, with its type as it was then (ⓘ on its card and in
 * the terminal bar, and on an ended session's row). `open` fetches it for a live session; `show` takes
 * an ended session's record.
 */
export function todoInfoDialog(): { el: HTMLDialogElement; open: (sessionId: string) => void; show: (s: StartedFrom) => void } {
  const title = h('h2', {});
  const body = h('div', { class: 'todo-info' });
  const typeLine = h('div', { class: 'todo-info-type' });
  const typeText = h('div', { class: 'todo-info' });
  const typeBox = h('details', { class: 'todo-info-instructions' }, h('summary', {}, 'Instructions sent with it'), typeText);
  const close = h('button', { type: 'button', class: 'primary', onclick: () => el.close() }, 'Close');
  const el = h(
    'dialog',
    { class: 'dialog' },
    h(
      'div',
      { class: 'form' },
      h('div', { class: 'todo-info-label' }, 'Task'),
      title,
      body,
      typeLine,
      typeBox,
      h('div', { class: 'form-actions' }, close),
    ),
  );
  function fill(t: StartedTodo): void {
    title.textContent = t.title;
    body.textContent = t.text || 'No note.';
    body.className = t.text ? 'todo-info' : 'todo-info empty-note';
    typeLine.hidden = false;
    typeLine.textContent = `${t.type ? `Type: ${t.type.name} · ${modeLabel(t.type.mode)}` : 'Type: None'} · Model: ${modelLabel(t.model)}`;
    typeBox.hidden = !t.type?.instructions;
    typeBox.open = false;
    typeText.textContent = t.type?.instructions ?? '';
  }
  // Fetched on open: the note can be long, so it stays out of the 2 s list refresh.
  let seq = 0;
  return {
    el,
    open(sessionId: string) {
      const n = ++seq;
      title.textContent = 'Loading…';
      body.textContent = '';
      body.className = 'todo-info';
      typeLine.hidden = true;
      typeBox.hidden = true;
      el.showModal();
      close.focus();
      api
        .sessionTodo(sessionId)
        .then((t) => {
          if (n === seq) fill(t);
        })
        .catch((err) => {
          if (n !== seq) return;
          title.textContent = 'Could not load the task';
          body.textContent = (err as Error).message;
          body.className = 'todo-info form-error';
        });
    },
    show(s: StartedFrom) {
      if (!s.prompt) return;
      ++seq; // a fetch still running for an earlier open() must not overwrite this
      // The server keeps the task as "<title>\n\n<note>"; a title has no newline.
      const cut = s.prompt.indexOf('\n\n');
      const todo = cut < 0 ? { title: s.prompt, text: '' } : { title: s.prompt.slice(0, cut), text: s.prompt.slice(cut + 2) };
      const type = s.typeName === null ? null : { name: s.typeName, instructions: s.typeText ?? '', mode: s.typeMode ?? '' };
      fill({ ...todo, type, model: s.model });
      el.showModal();
      close.focus();
    },
  };
}

/** Links to artifacts, latest first; each opens claude.ai in a new tab. */
export function artifactList(artifacts: Artifact[]): HTMLElement {
  return h(
    'ul',
    { class: 'artifact-list' },
    ...artifacts.map((a) =>
      h(
        'li',
        {},
        h('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer', title: a.url }, artifactName(a)),
        h('span', { class: 'artifact-when', title: new Date(a.last).toLocaleString() }, `${uptime(a.last)} ago`),
      ),
    ),
  );
}

/** Read-only: a session's artifacts (the chip on its card, Artifacts in the terminal bar). */
export function artifactsDialog(): { el: HTMLDialogElement; open: (title: string, artifacts: Artifact[]) => void } {
  const title = h('h2', {});
  const body = h('div', { class: 'artifact-dialog-body' });
  const close = h('button', { type: 'button', class: 'primary', onclick: () => el.close() }, 'Close');
  const el = h('dialog', { class: 'dialog' }, h('div', { class: 'form' }, title, body, h('div', { class: 'form-actions' }, close)));
  return {
    el,
    open(text: string, artifacts: Artifact[]) {
      title.textContent = text;
      body.replaceChildren(artifacts.length ? artifactList(artifacts) : h('div', { class: 'empty-note' }, 'No artifacts yet.'));
      el.showModal();
      close.focus();
    },
  };
}

/** A preset's look: its text on its background, and its 16 colors as a strip. */
function presetSwatch(p: Preset): HTMLElement {
  return h(
    'span',
    { class: 'preset-swatch', 'aria-hidden': 'true' },
    h('span', { class: 'preset-aa', style: `background:${p.theme.background};color:${p.theme.foreground}` }, 'Aa'),
    h('span', { class: 'preset-strip' }, ...ansiColors(p).map((c) => h('i', { style: `background:${c}` }))),
  );
}

/** A few lines of Claude-like output in a preset's colors (the list page has no terminal to preview on). */
function appearanceSample(a: Appearance): HTMLElement {
  const t = activePreset(a).theme;
  const c = (color: string | undefined, text: string) => h('span', { style: `color:${color}` }, text);
  const cursor = h('span', { class: `sample-cursor ${a.cursor}`, style: `--cursor:${t.cursor}` }, ' ');
  return h(
    'pre',
    { class: 'appearance-sample', style: `background:${t.background};color:${t.foreground};font-size:${a.fontSize}px` },
    c(t.brightBlack, '> fix the flaky upload test'), '\n\n',
    c(t.green, '⏺'), ' Read(server/upload.ts)\n',
    c(t.brightBlack, '  ⎿  Read 142 lines'), '\n',
    c(t.red, '⏺'), ' Bash(npm test)\n',
    c(t.red, '  ⎿  1 failed'), ', ', c(t.green, '48 passed'), '\n\n',
    c(t.red, 'red'), ' ', c(t.green, 'green'), ' ', c(t.yellow, 'yellow'), ' ', c(t.blue, 'blue'), ' ',
    c(t.magenta, 'magenta'), ' ', c(t.cyan, 'cyan'), '\n',
    '> ', cursor,
  );
}

/**
 * Appearance: the terminal's color presets, font size and cursor, and Claude's theme for new sessions.
 * Every change previews at once: a session tab passes `onPreview` and repaints its terminal behind the
 * dialog; the list page shows a sample in the dialog (`sample`). Cancel puts back the saved look; Save
 * stores it and repaints the other open tabs.
 */
export function appearanceDialog(opts: { onPreview?: (a: Appearance) => void; sample?: boolean } = {}): {
  el: HTMLDialogElement;
  open: () => void;
} {
  const mode = h(
    'select',
    { name: 'mode' },
    h('option', { value: 'system' }, 'Follow the system (dark or light)'),
    h('option', { value: 'dark' }, 'Always the dark preset'),
    h('option', { value: 'light' }, 'Always the light preset'),
  );
  const now = h('p', { class: 'form-help' });
  const presetList = (kind: Scheme) =>
    h(
      'fieldset',
      { class: 'preset-list' },
      h('legend', {}, kind === 'dark' ? 'Dark preset' : 'Light preset'),
      ...PRESETS.filter((p) => p.kind === kind).map((p) =>
        h('label', { class: 'preset-option' }, h('input', { type: 'radio', name: kind, value: p.id }), h('span', {}, p.name), presetSwatch(p)),
      ),
    );
  const claude = h(
    'select',
    { name: 'claude' },
    h('option', { value: 'match' }, "Match the terminal (Claude's dark or light theme)"),
    h('option', { value: 'palette' }, "Use the preset's colors (dark-ansi or light-ansi)"),
    h('option', { value: 'own' }, 'Leave it to your own /theme'),
  );
  const fontSize = h('select', { name: 'fontSize' }, ...[11, 12, 13, 14, 15, 16, 17].map((n) => h('option', { value: String(n) }, `${n} px`)));
  const cursor = h(
    'select',
    { name: 'cursor' },
    h('option', { value: 'block' }, 'Block'),
    h('option', { value: 'bar' }, 'Bar'),
    h('option', { value: 'underline' }, 'Underline'),
  );
  const blink = h('input', { type: 'checkbox', name: 'blink' });
  const sample = h('div', { class: 'appearance-sample-wrap', hidden: !opts.sample });

  let original: Appearance = DEFAULT_APPEARANCE;
  let saved = false;
  let touched = false;

  const d = formDialog({
    submit: 'Save',
    fields: [
      h('label', {}, 'Terminal colors', mode),
      now,
      h('div', { class: 'preset-lists' }, presetList('dark'), presetList('light')),
      sample,
      h('div', { class: 'form-row' }, h('label', {}, 'Font size', fontSize), h('label', {}, 'Cursor', cursor), h('label', { class: 'check' }, blink, 'Blink')),
      h('label', {}, 'Claude Code colors', claude),
      h('p', { class: 'form-help' }, 'Claude reads its theme when it starts, so this applies to sessions started after you save.'),
    ],
    async onSubmit(close) {
      await saveAppearance(read());
      saved = true;
      close();
    },
  });
  const form = d.el.querySelector('form')!;
  d.el.classList.add('appearance-dialog');

  function read(): Appearance {
    const radio = (name: string) => form.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ?? DEFAULT_APPEARANCE[name as Scheme];
    return {
      mode: mode.value as Appearance['mode'],
      dark: radio('dark'),
      light: radio('light'),
      claude: claude.value as Appearance['claude'],
      fontSize: Number(fontSize.value),
      cursor: cursor.value as Appearance['cursor'],
      blink: blink.checked,
    };
  }

  function show(a: Appearance): void {
    mode.value = a.mode;
    for (const kind of ['dark', 'light'] as const) {
      const id = presetOf(a[kind], kind).id;
      form.querySelectorAll<HTMLInputElement>(`input[name="${kind}"]`).forEach((r) => (r.checked = r.value === id));
    }
    claude.value = a.claude;
    fontSize.value = String(a.fontSize);
    cursor.value = a.cursor;
    blink.checked = a.blink;
    describe(a);
  }

  function describe(a: Appearance): void {
    const scheme = schemeOf(a);
    now.textContent =
      a.mode === 'system' ? `Your system is ${scheme} right now, so the terminal uses ${activePreset(a).name}.` : `The terminal uses ${activePreset(a).name}.`;
    if (opts.sample) sample.replaceChildren(appearanceSample(a));
  }

  function preview(): void {
    touched = true;
    const a = read();
    describe(a);
    opts.onPreview?.(a);
  }
  form.addEventListener('change', preview);

  d.el.addEventListener('close', () => {
    if (!saved) opts.onPreview?.(original);
  });

  return {
    el: d.el,
    open() {
      saved = false;
      touched = false;
      original = cachedAppearance();
      d.open('Appearance');
      show(original); // after open(): form.reset() would clear it
      loadAppearance().then((a) => {
        original = a;
        if (!touched && d.el.open) show(a);
      });
    },
  };
}
