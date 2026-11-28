import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { db } from './db.js';

/**
 * Plan usage (the numbers `/usage` shows). Claude Code passes `rate_limits` to the status-line command:
 * `five_hour` (the session window) and `seven_day` (the weekly window), each with `used_percentage`
 * (0-100) and `resets_at` (Unix seconds). claude-hooks.json sets a status line that posts that input
 * to /api/usage, then runs your own status line (WRKPANEL_STATUSLINE), so it looks the same as before.
 *
 * All sessions share one account, so the latest report wins. It is kept in the database, so the page
 * shows the last known numbers after a restart, before any session reports again.
 */

export interface Window {
  /** 0-100. */
  used: number;
  /** Unix ms. */
  resetsAt: number;
}

export interface Usage {
  session: Window | null;
  week: Window | null;
  /** Unix ms of the report these came from; 0 when nothing has reported yet. */
  updated: number;
}

function window(v: unknown): Window | null {
  const w = v as { used_percentage?: unknown; resets_at?: unknown } | null;
  const used = w?.used_percentage;
  const resets = w?.resets_at;
  if (typeof used !== 'number' || !Number.isFinite(used)) return null;
  if (typeof resets !== 'number' || !Number.isFinite(resets)) return null;
  return { used: Math.min(Math.max(used, 0), 100), resetsAt: resets * 1000 };
}

/** A status-line input from a session; ignored unless it has rate limits (API-key sessions have none). */
export function reportUsage(body: unknown): void {
  const rl = (body as { rate_limits?: { five_hour?: unknown; seven_day?: unknown } | null } | null)?.rate_limits;
  if (!rl) return;
  const session = window(rl.five_hour);
  const week = window(rl.seven_day);
  if (!session && !week) return;
  const prev = getUsage();
  const next: Usage = { session: session ?? prev.session, week: week ?? prev.week, updated: Date.now() };
  db()
    .prepare('INSERT INTO usage (id, data, updated) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated = excluded.updated')
    .run(JSON.stringify({ session: next.session, week: next.week }), next.updated);
}

export function getUsage(): Usage {
  const row = db().prepare('SELECT data, updated FROM usage WHERE id = 1').get() as { data: string; updated: number } | undefined;
  if (!row) return { session: null, week: null, updated: 0 };
  try {
    const d = JSON.parse(row.data) as { session: Window | null; week: Window | null };
    return { session: d.session ?? null, week: d.week ?? null, updated: row.updated };
  } catch {
    return { session: null, week: null, updated: 0 };
  }
}

/**
 * Your own status-line command, so wrkpanel's status line can run it after reporting: the same one
 * Claude would pick for this folder (local project settings, then project, then user settings).
 * '' when none is set.
 */
export function ownStatusLine(cwd: string): string {
  const files = [
    join(cwd, '.claude', 'settings.local.json'),
    join(cwd, '.claude', 'settings.json'),
    join(homedir(), '.claude', 'settings.json'),
  ];
  for (const f of files) {
    if (!existsSync(f)) continue;
    try {
      const sl = (JSON.parse(readFileSync(f, 'utf8')) as { statusLine?: { type?: unknown; command?: unknown } }).statusLine;
      if (sl && sl.type === 'command' && typeof sl.command === 'string') return sl.command;
    } catch {
      /* unreadable settings: Claude would skip it too */
    }
  }
  return '';
}
