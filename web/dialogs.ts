import { api, h, tildify, type Project } from './api';

export interface FormDialog {
  el: HTMLDialogElement;
  /** Reset the form, show the dialog, focus the first input. */
  open: (title: string) => void;
  close: () => void;
}

/**
 * A modal form: title, fields, an error line, Cancel / submit. `onSubmit` throws to show its message
 * in the error line; the submit button is disabled while it runs.
 */
export function formDialog(opts: {
  submit: string;
  fields: Node[];
  onSubmit: (close: () => void) => Promise<void>;
  onOpen?: () => void;
}): FormDialog {
  const title = h('h2', {});
  const error = h('div', { class: 'form-error' });
  const submit = h('button', { type: 'submit', class: 'primary' }, opts.submit);
  const form = h(
    'form',
    { method: 'dialog', class: 'form' },
    title,
    ...opts.fields,
    error,
    h('div', { class: 'form-actions' }, h('button', { type: 'button', onclick: () => el.close() }, 'Cancel'), submit),
  );
  const el = h('dialog', { class: 'dialog' }, form);
  const close = () => el.close();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    submit.disabled = true;
    try {
      await opts.onSubmit(close);
    } catch (err) {
      error.textContent = (err as Error).message;
    } finally {
      submit.disabled = false;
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
