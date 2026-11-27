import '@xterm/xterm/css/xterm.css';
import './style.css';
import { listView } from './list';
import { termView } from './term';

export type Cleanup = () => void;

const app = document.getElementById('app')!;
let cleanup: Cleanup | null = null;

/** Two routes: "/" (session list) and "/s/:id" (one session). */
function render(): void {
  cleanup?.();
  cleanup = null;
  app.replaceChildren();
  const m = location.pathname.match(/^\/s\/([^/]+)\/?$/);
  cleanup = m ? termView(app, decodeURIComponent(m[1])) : listView(app);
}

export function navigate(path: string): void {
  if (path !== location.pathname) history.pushState(null, '', path);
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
