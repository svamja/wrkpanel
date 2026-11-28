import '@xterm/xterm/css/xterm.css';
import './style.css';
import { listView } from './list';
import { termView } from './term';

export type Cleanup = () => void;

const app = document.getElementById('app')!;
let cleanup: Cleanup | null = null;

/** Where a terminal's Back goes: the list or project page it was opened from ("/" when opened directly). */
let back = '/';

export function backPath(): string {
  return back;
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
