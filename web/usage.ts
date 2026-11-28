import { h } from './api';

/**
 * Plan usage on top of the list pages, as four batteries that drain toward empty. Week and Session sit
 * side by side, each with its time battery over its usage battery so their bars line up:
 *
 *               Week                                 Session
 *   time left   7 bars, one a day                    5 bars, one an hour
 *   usage left  7 bars, 1/7 of the weekly quota each 5 bars, 1/5 of the session quota each
 *
 * The current bar fills partly. Usage bars are green while on pace with elapsed time, amber once usage
 * runs ahead of it (the quota would run out before the reset), red at 90% used. The numbers come from
 * wrkpanel's status line (server/usage.ts), so they update while a session started by wrkpanel works.
 */

interface Window {
  used: number; // 0-100
  resetsAt: number; // Unix ms
}

interface Usage {
  session: Window | null;
  week: Window | null;
  updated: number;
}

const POLL_MS = 15_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Older than this, the numbers may be behind (used from somewhere else, or nothing ran): shown faded. */
const STALE_MS = 30 * 60_000;
/** Usage this far ahead of elapsed time (in % of the quota) turns amber. */
const PACE_SLACK = 5;

/** "45m", "2h 5m", "3d 4h": a length of time in ms. */
function duration(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  const d = Math.floor(m / 1440);
  const hr = Math.floor((m % 1440) / 60);
  if (d) return `${d}d ${hr}h`;
  if (hr) return `${hr}h ${m % 60}m`;
  return `${m % 60}m`;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** `cells` bars; `left` of them full (fractional: the last one fills partly). */
function battery(cells: number, left: number, tone: string): HTMLElement {
  const el = h('span', { class: `batt batt-${tone}` });
  for (let i = 0; i < cells; i++) {
    const fill = clamp(left - i, 0, 1);
    const cell = h('span', { class: 'batt-cell' }, h('span', { class: 'batt-fill' }));
    (cell.firstChild as HTMLElement).style.width = `${fill * 100}%`;
    el.append(cell);
  }
  return el;
}

function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}

/** One column: the time battery over the usage battery of a window `span` ms long, in `cells` bars. */
function column(label: string, w: Window | null, span: number, cells: number, now: number): HTMLElement {
  const name = h('span', { class: 'usage-name' }, label);
  if (!w) return h('div', { class: 'usage-win' }, name, h('span', { class: 'usage-none' }, 'no data'));
  const fresh = w.resetsAt <= now; // the window ran out: the next message starts a new one at 0%
  const timeLeft = fresh ? span : clamp(w.resetsAt - now, 0, span);
  const used = fresh ? 0 : w.used;
  const elapsed = (1 - timeLeft / span) * 100;
  const tone = used >= 90 ? 'red' : used > elapsed + PACE_SLACK ? 'amber' : 'green';

  const time = h(
    'span',
    {
      class: `usage-meter${fresh ? ' usage-idle' : ''}`,
      title: fresh
        ? `${label} window ended at ${when(w.resetsAt)}. A new one starts with your next message.`
        : `${duration(timeLeft)} left. ${label} limit resets ${when(w.resetsAt)}.`,
    },
    battery(cells, (timeLeft / span) * cells, 'time'),
    h('span', { class: 'usage-val' }, fresh ? 'new' : duration(timeLeft)),
  );
  const pace =
    tone === 'red' ? 'Almost used up.' : tone === 'amber' ? `Ahead of pace: ${Math.round(elapsed)}% of the time has passed.` : 'On pace.';
  const usage = h(
    'span',
    {
      class: 'usage-meter',
      title: `${Math.round(used)}% used, ${Math.round(100 - used)}% left. ${fresh ? '' : pace}`.trim(),
    },
    battery(cells, ((100 - used) / 100) * cells, tone),
    h('span', { class: 'usage-val' }, `${Math.round(100 - used)}%`),
  );
  return h('div', { class: 'usage-win' }, name, time, usage);
}

/** The usage meter. It polls on its own, pauses while the tab is hidden and stops once it leaves the page. */
export function usageMeter(): HTMLElement {
  const el = h('div', { class: 'usage', 'aria-label': 'Plan usage' });
  let data: Usage | null = null;
  let seen = false; // was on the page: stop when it is gone

  function render(): void {
    const now = Date.now();
    if (!data || !data.updated) {
      el.className = 'usage usage-empty';
      el.title = '';
      el.replaceChildren(
        h('span', { class: 'usage-none' }, 'Usage shows once a session started from wrkpanel replies.'),
      );
      return;
    }
    const age = now - data.updated;
    el.className = `usage${age > STALE_MS ? ' usage-stale' : ''}`;
    el.title = `Updated ${duration(age)} ago${age > STALE_MS ? ': it may be behind until a session replies again' : ''}.`;
    el.replaceChildren(
      column('Week', data.week, 7 * DAY, 7, now),
      column('Session', data.session, 5 * HOUR, 5, now),
    );
  }

  async function tick(): Promise<void> {
    if (el.isConnected) seen = true;
    else if (seen) return; // left the page
    if (document.hidden) {
      // A hidden tab doesn't poll: pick up again when it's shown.
      document.addEventListener('visibilitychange', () => void tick(), { once: true });
      return;
    }
    try {
      const res = await fetch('/api/usage');
      if (res.ok) data = (await res.json()) as Usage;
    } catch {
      /* the list shows "can't reach the server" already */
    }
    render();
    window.setTimeout(tick, POLL_MS);
  }

  render();
  void tick();
  return el;
}
