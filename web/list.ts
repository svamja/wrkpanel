import { api, h, tildify, type Session, type Status } from './api';
import { navigate, type Cleanup } from './main';

const REFRESH_MS = 2000;

/** "4s", "3m", "2h 5m", "1d 3h": time since a Unix-ms timestamp. */
function uptime(created: number): string {
  const s = Math.max(0, Math.floor((Date.now() - created) / 1000));
  const d = Math.floor(s / 86400);
  const hr = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${hr}h`;
  if (hr) return `${hr}h ${m}m`;
  if (m) return `${m}m`;
  return `${s}s`;
}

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
    { class: `state state-${st.state}`, title: `${tip}, for ${uptime(st.since)}` },
    h('span', { class: 'dot' }),
    statusLabel(st),
    st.state === 'working' ? null : h('span', { class: 'state-for' }, uptime(st.since)),
  );
}

function card(s: Session, home: string): HTMLElement {
  return h(
    'a',
    { class: 'card', href: `/s/${encodeURIComponent(s.id)}`, 'data-nav': true },
    h('div', { class: 'card-name' }, s.name),
    h('div', { class: 'card-cwd', title: s.cwd }, tildify(s.cwd, home)),
    h(
      'div',
      { class: 'card-meta' },
      statusBadge(s.status),
      h('span', {}, `up ${uptime(s.created)}`),
      s.attached > 0 ? h('span', { class: 'badge' }, 'open elsewhere') : null,
    ),
  );
}

export function listView(root: HTMLElement): Cleanup {
  document.title = 'wrkpanel';
  const grid = h('div', { class: 'grid' });
  const status = h('div', { class: 'status' });
  const dialog = newSessionDialog();

  root.append(
    h(
      'main',
      { class: 'list' },
      h(
        'header',
        { class: 'list-head' },
        h('h1', {}, 'wrkpanel'),
        h('button', { class: 'primary', onclick: () => dialog.open() }, 'New session'),
      ),
      status,
      grid,
    ),
    dialog.el,
  );

  let alive = true;
  let timer = 0;
  let lastKey = '';

  async function refresh(): Promise<void> {
    try {
      const { home, sessions } = await api.sessions();
      if (!alive) return;
      status.textContent = '';
      status.className = 'status';
      // Re-render only when something visible changed (keeps hover/focus stable), but uptime ticks.
      const key = JSON.stringify(
        sessions.map((s) => [s.id, s.name, s.cwd, s.attached > 0, uptime(s.created), s.status?.state, s.status?.detail, s.status && uptime(s.status.since)]),
      );
      if (key !== lastKey) {
        lastKey = key;
        grid.replaceChildren(
          ...(sessions.length
            ? sessions.map((s) => card(s, home))
            : [h('div', { class: 'empty' }, 'No sessions running. Start one with New session.')]),
        );
      }
    } catch (err) {
      if (!alive) return;
      status.textContent = `Can't reach the wrkpanel server: ${(err as Error).message}`;
      status.className = 'status error';
    }
    if (alive) timer = window.setTimeout(refresh, REFRESH_MS);
  }
  refresh();

  return () => {
    alive = false;
    clearTimeout(timer);
    dialog.el.remove();
  };
}

function newSessionDialog(): { el: HTMLDialogElement; open: () => void } {
  const name = h('input', { name: 'name', required: true, maxlength: '60', placeholder: 'e.g. billing refactor', autocomplete: 'off' });
  const cwd = h('input', { name: 'cwd', required: true, list: 'wp-folders', placeholder: '~/Projects/my-app', autocomplete: 'off' });
  const datalist = h('datalist', { id: 'wp-folders' });
  const cont = h('input', { type: 'checkbox', name: 'continue' });
  const error = h('div', { class: 'form-error' });
  const submit = h('button', { type: 'submit', class: 'primary' }, 'Start');
  let home = '';

  // Default the name to the folder's basename when the name is still empty.
  cwd.addEventListener('change', () => {
    if (!name.value.trim()) name.value = cwd.value.replace(/\/+$/, '').split('/').pop() ?? '';
  });

  const form = h(
    'form',
    { method: 'dialog', class: 'form' },
    h('h2', {}, 'New session'),
    h('label', {}, 'Project folder', cwd),
    datalist,
    h('label', {}, 'Name', name),
    h('label', { class: 'check' }, cont, 'Continue last conversation in this folder'),
    error,
    h(
      'div',
      { class: 'form-actions' },
      h('button', { type: 'button', onclick: () => el.close() }, 'Cancel'),
      submit,
    ),
  );

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    submit.disabled = true;
    try {
      const s = await api.create(name.value, cwd.value, cont.checked);
      el.close();
      navigate(`/s/${encodeURIComponent(s.id)}`);
    } catch (err) {
      error.textContent = (err as Error).message;
    } finally {
      submit.disabled = false;
    }
  });

  const el = h('dialog', { class: 'dialog' }, form);

  async function open(): Promise<void> {
    form.reset();
    error.textContent = '';
    el.showModal();
    cwd.focus();
    try {
      const r = await api.folders();
      home = r.home;
      datalist.replaceChildren(...r.folders.map((f) => h('option', { value: tildify(f, home) })));
    } catch {
      /* suggestions are optional */
    }
  }

  return { el, open };
}
