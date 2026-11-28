import { ClipboardAddon } from '@xterm/addon-clipboard';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import { api, h, tildify, type Artifact } from './api';
import { artifactsDialog, renameDialog, todoInfoDialog } from './dialogs';
import { backPath, navigate, type Cleanup } from './main';

const MAX_BACKOFF_MS = 5000;
/**
 * How often the Artifacts button re-reads the session's links (Claude may publish one any time; the
 * Stop hook keeps them after each turn anyway). Paused while the tab is hidden. Going back needs no
 * extra sync: the list page syncs every live session's links each time it loads.
 */
const ARTIFACTS_MS = 60_000;

export function termView(root: HTMLElement, id: string): Cleanup {
  const back = backPath(); // the list or project page this session was opened from
  const title = h('span', { class: 'bar-name' }, id);
  const where = h('span', { class: 'bar-cwd' });
  const state = h('span', { class: 'bar-state' }, 'connecting…');
  const host = h('div', { class: 'term-host' });
  const overlay = h('div', { class: 'overlay', hidden: true });

  const rename = renameDialog((_id, name) => {
    title.textContent = name;
    document.title = `${name} · wrkpanel`;
  });
  // Focus goes back to the terminal when the dialog closes, so typing reaches Claude again.
  rename.el.addEventListener('close', () => term.focus());
  const renameBtn = h(
    'button',
    { class: 'icon', title: 'Rename', 'aria-label': 'Rename session', onclick: () => rename.open(id, title.textContent ?? '') },
    '✎',
  );

  // Shown once the session turns out to have been started from a todo.
  const todoInfo = todoInfoDialog();
  todoInfo.el.addEventListener('close', () => term.focus());
  const infoBtn = h(
    'button',
    { class: 'icon', hidden: true, title: 'Started from a todo: show it', 'aria-label': 'Show the todo this session was started from', onclick: () => todoInfo.open(id) },
    'ⓘ',
  );

  // Shown once the session has touched an artifact; the count follows the transcript.
  let links: Artifact[] = [];
  const artifacts = artifactsDialog();
  artifacts.el.addEventListener('close', () => term.focus());
  const artifactsBtn = h(
    'button',
    { class: 'quiet', hidden: true, title: 'claude.ai artifacts this session published, updated or read', onclick: () => artifacts.open(`Artifacts in ${title.textContent}`, links) },
    'Artifacts',
  );
  function showArtifacts(list: Artifact[]): void {
    links = list;
    artifactsBtn.hidden = !list.length;
    artifactsBtn.textContent = `Artifacts · ${list.length}`;
  }

  const terminate = h(
    'button',
    {
      class: 'danger',
      onclick: async () => {
        if (!confirm(`Terminate "${title.textContent}"? This ends the Claude session.`)) return;
        terminate.disabled = true;
        try {
          await api.kill(id);
          navigate(back);
        } catch (err) {
          terminate.disabled = false;
          alert(`Terminate failed: ${(err as Error).message}`);
        }
      },
    },
    'Terminate',
  );

  root.append(
    h(
      'main',
      { class: 'session' },
      h(
        'header',
        { class: 'bar' },
        h('a', { class: 'button', href: back, 'data-nav': true, title: 'Back to the list (session keeps running)' }, '← Back'),
        h('div', { class: 'bar-title' }, title, renameBtn, infoBtn, where),
        state,
        artifactsBtn,
        terminate,
      ),
      h('div', { class: 'term-wrap' }, host, overlay),
    ),
    rename.el,
    todoInfo.el,
    artifacts.el,
  );

  const term = new Terminal({
    fontFamily: 'Menlo, "SF Mono", Monaco, "Cascadia Mono", monospace',
    fontSize: 13,
    cursorBlink: true,
    allowProposedApi: true,
    macOptionIsMeta: true, // Option+key sends Meta (Claude uses Meta+Enter etc.)
    macOptionClickForcesSelection: true, // Option+drag selects text even while tmux has the mouse
    scrollback: 1000,
    theme: { background: '#1a1a1a', foreground: '#e6e6e6', cursor: '#d97757', selectionBackground: '#d9775766' },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon());
  // OSC 52 from tmux copy-mode -> system clipboard. tmux sends an empty selection (`ESC]52;;<b64>`),
  // which the default provider ignores (it only accepts "c"), so treat every selection as the clipboard.
  term.loadAddon(
    new ClipboardAddon(undefined, {
      readText: (sel) => (sel === 'c' ? navigator.clipboard.readText() : Promise.resolve('')),
      writeText: (_sel, text) => navigator.clipboard.writeText(text),
    }),
  );
  term.open(host);
  fit.fit();
  term.focus();

  let ws: WebSocket | null = null;
  let disposed = false;
  let ended = false;
  let backoff = 500;
  let retryTimer = 0;
  const enc = new TextEncoder();

  function send(msg: object): void {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  // Shift+Enter -> ESC CR, the newline sequence Claude Code accepts (what /terminal-setup configures).
  term.attachCustomKeyEventHandler((e) => {
    if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.type === 'keydown') send({ t: 'in', d: '\x1b\r' });
      return false;
    }
    return true;
  });

  term.onData((d) => send({ t: 'in', d }));
  term.onResize(({ cols, rows }) => send({ t: 'resize', cols, rows }));

  const ro = new ResizeObserver(() => {
    try {
      fit.fit();
    } catch {
      /* hidden */
    }
  });
  ro.observe(host);

  let artifactsTimer = 0;
  let polling = false; // the session loaded: polls may run
  let polled = false; // a poll is in flight
  function pollArtifacts(): void {
    clearTimeout(artifactsTimer);
    if (disposed || ended || polled) return; // an in-flight poll schedules the next one itself
    polled = true;
    api
      .sessionArtifacts(id)
      .then((r) => !disposed && showArtifacts(r.artifacts))
      .catch(() => {}) // a missing session shows as "ended" through the WebSocket
      .finally(() => {
        polled = false;
        if (!disposed && !ended && !document.hidden) artifactsTimer = window.setTimeout(pollArtifacts, ARTIFACTS_MS);
      });
  }
  function onVisibility(): void {
    if (polling && !document.hidden) pollArtifacts();
  }
  document.addEventListener('visibilitychange', onVisibility);

  function showEnded(): void {
    ended = true;
    clearTimeout(artifactsTimer);
    state.textContent = 'ended';
    state.className = 'bar-state ended';
    terminate.disabled = true;
    renameBtn.disabled = true;
    overlay.replaceChildren(
      h('div', { class: 'overlay-box' }, h('p', {}, 'Session ended.'), h('a', { class: 'button primary', href: back, 'data-nav': true }, 'Back to sessions')),
    );
    overlay.hidden = false;
  }

  function connect(): void {
    if (disposed || ended) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}/ws/${encodeURIComponent(id)}?cols=${term.cols}&rows=${term.rows}`;
    const sock = new WebSocket(url);
    sock.binaryType = 'arraybuffer';
    ws = sock;

    sock.onopen = () => {
      backoff = 500;
      term.reset(); // tmux repaints the whole screen on attach
      state.textContent = 'live';
      state.className = 'bar-state live';
      send({ t: 'resize', cols: term.cols, rows: term.rows });
    };

    sock.onmessage = (ev) => {
      if (typeof ev.data !== 'string') {
        term.write(new Uint8Array(ev.data as ArrayBuffer));
        return;
      }
      let msg: { t?: string };
      try {
        msg = JSON.parse(ev.data);
      } catch {
        term.write(enc.encode(ev.data));
        return;
      }
      if (msg.t === 'ended') showEnded();
    };

    sock.onclose = () => {
      if (ws === sock) ws = null;
      if (disposed || ended) return;
      state.textContent = 'reconnecting…';
      state.className = 'bar-state warn';
      retryTimer = window.setTimeout(connect, backoff);
      backoff = Math.min(MAX_BACKOFF_MS, backoff * 2);
    };
  }

  // Fill in the name/folder, or show "ended" straight away if the session is gone.
  api
    .sessions()
    .then(({ home, sessions }) => {
      if (disposed) return;
      const s = sessions.find((x) => x.id === id);
      if (!s) return showEnded();
      title.textContent = s.name;
      where.textContent = tildify(s.cwd, home);
      infoBtn.hidden = !s.todo;
      showArtifacts(s.artifacts);
      document.title = `${s.name} · wrkpanel`;
      connect();
      polling = true;
      if (!document.hidden) artifactsTimer = window.setTimeout(pollArtifacts, ARTIFACTS_MS);
    })
    .catch(() => connect());

  return () => {
    disposed = true;
    clearTimeout(retryTimer);
    clearTimeout(artifactsTimer);
    document.removeEventListener('visibilitychange', onVisibility);
    ro.disconnect();
    ws?.close(1000, 'view closed'); // server kills this attach client; Claude keeps running
    term.dispose();
  };
}
