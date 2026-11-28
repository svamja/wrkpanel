import '@xterm/xterm/css/xterm.css';
import './style.css';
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

/** The project page's URL. */
export function projectPath(path: string): string {
  return `/project?path=${encodeURIComponent(path)}`;
}

/** Three routes: "/" (all projects), "/project?path=<folder>" (one project) and "/s/:id" (one session). */
function render(): void {
  cleanup?.();
  cleanup = null;
  app.replaceChildren();
  const m = location.pathname.match(/^\/s\/([^/]+)\/?$/);
  if (m) {
    cleanup = termView(app, decodeURIComponent(m[1]));
    return;
  }
  const project = /^\/project\/?$/.test(location.pathname) ? new URLSearchParams(location.search).get('path') : null;
  back = project ? projectPath(project) : '/';
  cleanup = listView(app, project ?? undefined);
}

export function navigate(path: string): void {
  if (path !== location.pathname + location.search) history.pushState(null, '', path);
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
