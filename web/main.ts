import '@xterm/xterm/css/xterm.css';
import './style.css';
import { historyView } from './history';
import { listView } from './list';
import { termView } from './term';

export type Cleanup = () => void;

const app = document.getElementById('app')!;
let cleanup: Cleanup | null = null;

/** Where a session view falls back to when its tab can't be closed: the list or project page it was opened from ("/" when opened directly). */
let back = '/';

/** A session's URL. */
export function sessionPath(id: string): string {
  return `/s/${encodeURIComponent(id)}`;
}

/**
 * Opens a session in a new tab. Called after an API call, so a strict popup blocker may refuse it;
 * then the session opens in this tab instead.
 */
export function openSession(id: string): void {
  if (!window.open(sessionPath(id), '_blank')) navigate(sessionPath(id));
}

/**
 * Closes a session's tab. Browsers only let a page close a tab it opened or that has no history
 * (as with a link's new tab); otherwise this goes back to the page the session was opened from.
 */
export function closeTab(): void {
  window.close();
  if (!window.closed) navigate(back);
}

/** An ended session's read-only view, by its record's uid. */
export function endedPath(uid: string): string {
  return `/h/${encodeURIComponent(uid)}`;
}

/** The project page's URL. */
export function projectPath(path: string): string {
  return `/project?path=${encodeURIComponent(path)}`;
}

/**
 * Four routes: "/" (all projects), "/project?path=<folder>" (one project), "/s/:id" (one session) and
 * "/h/:uid" (an ended session, read-only).
 */
function render(): void {
  cleanup?.();
  cleanup = null;
  app.replaceChildren();
  const m = location.pathname.match(/^\/s\/([^/]+)\/?$/);
  if (m) {
    cleanup = termView(app, decodeURIComponent(m[1]));
    return;
  }
  const ended = location.pathname.match(/^\/h\/([^/]+)\/?$/);
  if (ended) {
    cleanup = historyView(app, decodeURIComponent(ended[1]));
    return;
  }
  const project = /^\/project\/?$/.test(location.pathname) ? new URLSearchParams(location.search).get('path') : null;
  back = project ? projectPath(project) : '/';
  cleanup = listView(app, project ?? undefined);
}

/** Show another route. `replace`: in place of the current history entry (a redirect), so Back skips it. */
export function navigate(path: string, replace = false): void {
  if (replace) history.replaceState(null, '', path);
  else if (path !== location.pathname + location.search) history.pushState(null, '', path);
  render();
}

window.addEventListener('popstate', render);

// Same-origin links with data-nav navigate client-side; modified clicks (new tab) fall through.
document.addEventListener('click', (e) => {
  const a = (e.target as HTMLElement).closest('a[data-nav]') as HTMLAnchorElement | null;
  if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  navigate(a.getAttribute('href')!);
});

render();
