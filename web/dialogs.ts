import { api, artifactName, h, tildify, uptime, type Artifact, type Project, type Todo } from './api';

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

/** Start a session in a project's folder. */
export function newSessionDialog(onCreated: (id: string) => void): { el: HTMLDialogElement; open: (p: Project) => void } {
  const name = h('input', { name: 'name', required: true, maxlength: '60', placeholder: 'e.g. billing refactor', autocomplete: 'off' });
  const cont = h('input', { type: 'checkbox', name: 'continue' });
  let project: Project | null = null;
  const d = formDialog({
    submit: 'Start',
    fields: [h('label', {}, 'Session name', name), h('label', { class: 'check' }, cont, 'Continue last conversation in this folder')],
    async onSubmit(close) {
      if (!project) return;
      const s = await api.create(name.value, project.path, cont.checked);
      close();
      onCreated(s.id);
    },
  });
  return {
    el: d.el,
    open(p: Project) {
      project = p;
      d.open(`New session in ${p.name}`);
    },
  };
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

/**
 * Add or edit a todo: a title and a note parked under a project. ▶ on its card later starts a session
 * with both as the first prompt; "Save & Start" here saves and starts it in one go (the list stays,
 * the new session shows up in the todo's place). ⌘/Ctrl+Enter in the note saves.
 */
export function todoDialog(onSaved: () => void): {
  el: HTMLDialogElement;
  open: (p: Project, todo?: Todo) => void;
} {
  const title = h('input', { name: 'title', required: true, maxlength: '120', placeholder: 'e.g. Add CSV export to reports', autocomplete: 'off' });
  const text = h('textarea', { name: 'text', rows: '8', placeholder: 'Details for Claude: what to do, where to look, how to check it' });
  let project: Project | null = null;
  let editing: Todo | null = null;
  const d = formDialog({
    submit: 'Save',
    alt: '▶ Save & Start',
    fields: [h('label', {}, 'Title', title), h('label', {}, 'Note', text)],
    async onSubmit(close, start) {
      let saved: Todo | null = null;
      if (editing) saved = await api.updateTodo(editing.id, title.value, text.value);
      else if (project) saved = await api.addTodo(project.path, title.value, text.value);
      if (!saved) return;
      editing = saved; // a failed start below leaves it saved: pressing again updates, not adds
      if (start) {
        try {
          await api.startTodo(saved.id);
        } catch (err) {
          onSaved(); // the card shows the saved todo
          throw new Error(`Saved, but the session did not start: ${(err as Error).message}`);
        }
      }
      close();
      onSaved();
    },
  });
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      text.form?.requestSubmit();
    }
  });
  return {
    el: d.el,
    open(p: Project, todo?: Todo) {
      project = p;
      editing = todo ?? null;
      d.open(todo ? 'Edit todo' : `New todo in ${p.name}`);
      if (todo) {
        // after open(): form.reset() would clear them
        title.value = todo.title;
        text.value = todo.text;
      }
    },
  };
}

/**
 * Read-only: the todo a session was started from (ⓘ on its card and in the terminal bar, and on an
 * ended session's row). `open` fetches it for a live session; `show` takes an ended session's prompt.
 */
export function todoInfoDialog(): { el: HTMLDialogElement; open: (sessionId: string) => void; show: (prompt: string) => void } {
  const title = h('h2', {});
  const body = h('div', { class: 'todo-info' });
  const close = h('button', { type: 'button', class: 'primary', onclick: () => el.close() }, 'Close');
  const el = h(
    'dialog',
    { class: 'dialog' },
    h('div', { class: 'form' }, h('div', { class: 'todo-info-label' }, 'Started from todo'), title, body, h('div', { class: 'form-actions' }, close)),
  );
  function fill(t: { title: string; text: string }): void {
    title.textContent = t.title;
    body.textContent = t.text || 'No note.';
    body.className = t.text ? 'todo-info' : 'todo-info empty-note';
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
      el.showModal();
      close.focus();
      api
        .sessionTodo(sessionId)
        .then((t) => {
          if (n === seq) fill(t);
        })
        .catch((err) => {
          if (n !== seq) return;
          title.textContent = 'Could not load the todo';
          body.textContent = (err as Error).message;
          body.className = 'todo-info form-error';
        });
    },
    show(prompt: string) {
      ++seq; // a fetch still running for an earlier open() must not overwrite this
      // The server builds the prompt as "<title>\n\n<note>"; a title has no newline.
      const cut = prompt.indexOf('\n\n');
      fill(cut < 0 ? { title: prompt, text: '' } : { title: prompt.slice(0, cut), text: prompt.slice(cut + 2) });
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
