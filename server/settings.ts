import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, HOOKS_FILE } from './config.js';
import { db } from './db.js';
import { HttpError } from './tmux.js';

/**
 * Appearance: how session tabs draw the terminal, and which theme Claude Code starts with.
 *
 * The terminal side (presets, font size, cursor) is applied by the page (web/themes.ts); the server only
 * stores it, so every browser and port sees the same choice. Preset ids are checked for shape only: the
 * page falls back to its default preset for an id it doesn't know.
 *
 * Claude Code reads its theme once, at start-up, so `claude` applies to sessions started afterwards. The
 * page sends whether it is showing dark or light (`scheme`) when it starts a session, since "follow the
 * system" is only known in the browser.
 */
export interface Appearance {
  /** Which preset the terminal uses: the one matching the system's dark/light setting, or always one. */
  mode: 'system' | 'dark' | 'light';
  /** Preset ids (web/themes.ts). */
  dark: string;
  light: string;
  /**
   * Claude Code's theme for new sessions. match: `dark` / `light`, following the terminal. palette:
   * `dark-ansi` / `light-ansi`, so the preset's 16 colors color everything. own: none passed, so
   * your own /theme applies, as before this setting existed.
   */
  claude: 'match' | 'palette' | 'own';
  /** px */
  fontSize: number;
  cursor: 'block' | 'bar' | 'underline';
  blink: boolean;
}

export type Scheme = 'dark' | 'light';
export type ClaudeTheme = 'dark' | 'light' | 'dark-ansi' | 'light-ansi';

export const DEFAULT_APPEARANCE: Appearance = {
  mode: 'system',
  dark: 'wp-dark',
  light: 'wp-light',
  claude: 'match',
  fontSize: 13,
  cursor: 'block',
  blink: true,
};

const MODES = ['system', 'dark', 'light'] as const;
const CLAUDE = ['match', 'palette', 'own'] as const;
const CURSORS = ['block', 'bar', 'underline'] as const;
const PRESET_RE = /^[a-z0-9-]{1,40}$/;
export const FONT_MIN = 11;
export const FONT_MAX = 17;

const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => list.includes(v as T);

/**
 * Stored values from an older or hand-edited row: anything unusable takes its default, so a bad row
 * never stops the page from drawing.
 */
function lenient(v: Record<string, unknown>): Appearance {
  const d = DEFAULT_APPEARANCE;
  const size = Number(v.fontSize);
  return {
    mode: oneOf(MODES, v.mode) ? v.mode : d.mode,
    dark: typeof v.dark === 'string' && PRESET_RE.test(v.dark) ? v.dark : d.dark,
    light: typeof v.light === 'string' && PRESET_RE.test(v.light) ? v.light : d.light,
    claude: oneOf(CLAUDE, v.claude) ? v.claude : d.claude,
    fontSize: Number.isInteger(size) && size >= FONT_MIN && size <= FONT_MAX ? size : d.fontSize,
    cursor: oneOf(CURSORS, v.cursor) ? v.cursor : d.cursor,
    blink: typeof v.blink === 'boolean' ? v.blink : d.blink,
  };
}

export function getAppearance(): Appearance {
  const row = db().prepare("SELECT value FROM settings WHERE key = 'appearance'").get() as { value: string } | undefined;
  if (!row) return { ...DEFAULT_APPEARANCE };
  try {
    return lenient(JSON.parse(row.value) as Record<string, unknown>);
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

/** A whole Appearance from the browser. Throws 400 naming the first bad field. */
export function saveAppearance(input: unknown): Appearance {
  const v = (input ?? {}) as Record<string, unknown>;
  const bad = (field: string, want: string) => new HttpError(400, `${field} must be ${want}`);
  if (!oneOf(MODES, v.mode)) throw bad('mode', MODES.join(', '));
  if (typeof v.dark !== 'string' || !PRESET_RE.test(v.dark)) throw bad('dark', 'a preset id');
  if (typeof v.light !== 'string' || !PRESET_RE.test(v.light)) throw bad('light', 'a preset id');
  if (!oneOf(CLAUDE, v.claude)) throw bad('claude', CLAUDE.join(', '));
  if (!Number.isInteger(v.fontSize) || (v.fontSize as number) < FONT_MIN || (v.fontSize as number) > FONT_MAX) {
    throw bad('fontSize', `a whole number from ${FONT_MIN} to ${FONT_MAX}`);
  }
  if (!oneOf(CURSORS, v.cursor)) throw bad('cursor', CURSORS.join(', '));
  if (typeof v.blink !== 'boolean') throw bad('blink', 'true or false');
  const a: Appearance = {
    mode: v.mode, dark: v.dark, light: v.light, claude: v.claude, fontSize: v.fontSize as number, cursor: v.cursor, blink: v.blink,
  };
  db()
    .prepare("INSERT INTO settings (key, value) VALUES ('appearance', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify(a));
  return a;
}

/** `scheme` from the browser: 'dark' or 'light', anything else none. */
export function schemeOf(input: unknown): Scheme | undefined {
  return input === 'dark' || input === 'light' ? input : undefined;
}

/**
 * The theme a new session's Claude starts with, or undefined to pass none (your own /theme). With
 * "follow the system" and no scheme from the browser there is nothing to match, so none either.
 */
export function claudeTheme(a: Appearance, scheme: Scheme | undefined): ClaudeTheme | undefined {
  if (a.claude === 'own') return undefined;
  const s = a.mode === 'system' ? scheme : a.mode;
  if (!s) return undefined;
  return a.claude === 'palette' ? `${s}-ansi` : s;
}

/**
 * The file a session's `claude --settings` gets: claude-hooks.json, plus `theme` when one is set.
 * One file per theme under ~/.config/wrkpanel/claude-settings/ (default.json without a theme), rewritten
 * each time from claude-hooks.json so it never drifts from it. Always a copy, never claude-hooks.json
 * itself: under npx that sits in npm's cache, which can be cleared while sessions still run.
 * ~/.claude/settings.json is never touched.
 */
export function settingsFileFor(theme: ClaudeTheme | undefined): string {
  const hooks = JSON.parse(readFileSync(HOOKS_FILE, 'utf8')) as Record<string, unknown>;
  const dir = join(DATA_DIR, 'claude-settings');
  const file = join(dir, `${theme ?? 'default'}.json`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, `${JSON.stringify(theme ? { ...hooks, theme } : hooks, null, 2)}\n`);
  return file;
}
