import type { ITheme } from '@xterm/xterm';
import { api, systemScheme, type Appearance, type Scheme } from './api';

/**
 * Terminal color presets and the saved Appearance (server/settings.ts). A session tab draws its terminal
 * from these; the Appearance dialog previews and saves them.
 *
 * The page keeps the last Appearance it saw in localStorage, so a new tab draws in the right colors at
 * once instead of flashing the defaults while the server answers. A save tells the other open tabs on a
 * BroadcastChannel, so they repaint straight away; so does the system switching between dark and light.
 */

export interface Preset {
  id: string;
  name: string;
  kind: Scheme;
  theme: ITheme;
}

const ANSI = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
] as const;

function preset(id: string, name: string, kind: Scheme, base: { bg: string; fg: string; cursor: string; sel: string }, ansi: string[]): Preset {
  const theme: ITheme = {
    background: base.bg,
    foreground: base.fg,
    cursor: base.cursor,
    cursorAccent: base.bg, // the character under a block cursor
    selectionBackground: base.sel,
  };
  ANSI.forEach((n, i) => (theme[n] = ansi[i]));
  return { id, name, kind, theme };
}

/** xterm.js's own 16 colors (Tango), which the terminal used before presets. */
const TANGO = ['#2e3436', '#cc0000', '#4e9a06', '#c4a000', '#3465a4', '#75507b', '#06989a', '#d3d7cf', '#555753', '#ef2929', '#8ae234', '#fce94f', '#729fcf', '#ad7fa8', '#34e2e2', '#eeeeec'];
const SOL = {
  b03: '#002b36', b02: '#073642', b01: '#586e75', b00: '#657b83', b0: '#839496', b1: '#93a1a1', b2: '#eee8d5', b3: '#fdf6e3',
  yellow: '#b58900', orange: '#cb4b16', red: '#dc322f', magenta: '#d33682', violet: '#6c71c4', blue: '#268bd2', cyan: '#2aa198', green: '#859900',
};
const SOL_ANSI = [SOL.b02, SOL.red, SOL.green, SOL.yellow, SOL.blue, SOL.magenta, SOL.cyan, SOL.b2, SOL.b03, SOL.orange, SOL.b01, SOL.b00, SOL.b0, SOL.violet, SOL.b1, SOL.b3];

export const PRESETS: Preset[] = [
  preset('wp-dark', 'wrkpanel Dark', 'dark', { bg: '#1a1a1a', fg: '#e6e6e6', cursor: '#d97757', sel: '#d9775766' }, TANGO),
  preset('graphite', 'Warm Graphite', 'dark', { bg: '#1d1c1a', fg: '#e8e6e1', cursor: '#d97757', sel: '#d977574d' },
    ['#2b2a27', '#e06c5a', '#8fbf6a', '#d9b25c', '#6d9fd6', '#c58ac9', '#5fb8b0', '#cfccc4', '#6b6862', '#f08a78', '#a8d585', '#ecc977', '#8cb6e6', '#d7a2da', '#7fcdc5', '#f2f0eb']),
  preset('sol-dark', 'Solarized Dark', 'dark', { bg: SOL.b03, fg: SOL.b0, cursor: SOL.b1, sel: '#93a1a133' }, SOL_ANSI),
  preset('wp-light', 'wrkpanel Light', 'light', { bg: '#fbfaf7', fg: '#1f1e1c', cursor: '#c2410c', sel: '#d9775740' },
    ['#1f1e1c', '#b42318', '#2f7d32', '#8a6100', '#1f5fbf', '#8e3fa8', '#0f7a7a', '#d6d3cc', '#6b6862', '#d1432f', '#3f9a44', '#a87a00', '#2f74d9', '#a855c4', '#16908f', '#f7f6f3']),
  preset('sol-light', 'Solarized Light', 'light', { bg: SOL.b3, fg: SOL.b00, cursor: SOL.b01, sel: '#586e7526' }, SOL_ANSI),
];

/** Same as the server's DEFAULT_APPEARANCE: used until the server answers, and if it can't. */
export const DEFAULT_APPEARANCE: Appearance = {
  mode: 'system', dark: 'wp-dark', light: 'wp-light', claude: 'match', fontSize: 13, cursor: 'block', blink: true,
};

/** The 16 colors of a preset, in order, for swatches. */
export const ansiColors = (p: Preset): string[] => ANSI.map((n) => p.theme[n] as string);

/** A preset by id; an unknown id (or one of the other kind) falls back to the default of that kind. */
export function presetOf(id: string, kind: Scheme): Preset {
  return PRESETS.find((p) => p.id === id && p.kind === kind) ?? PRESETS.find((p) => p.id === DEFAULT_APPEARANCE[kind])!;
}

/** Dark or light: the system's, or the one the Appearance always uses. */
export function schemeOf(a: Appearance): Scheme {
  return a.mode === 'system' ? systemScheme() : a.mode;
}

/** The preset the terminal draws with right now. */
export function activePreset(a: Appearance): Preset {
  const s = schemeOf(a);
  return presetOf(a[s], s);
}

/** xterm.js options for an Appearance. */
export function terminalOptions(a: Appearance): { theme: ITheme; fontSize: number; cursorStyle: Appearance['cursor']; cursorBlink: boolean } {
  return { theme: activePreset(a).theme, fontSize: a.fontSize, cursorStyle: a.cursor, cursorBlink: a.blink };
}

// ---------- the saved Appearance ----------

const CACHE_KEY = 'wrkpanel.appearance';
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('wrkpanel-appearance') : null;

/** The last Appearance this browser saw (instant, maybe stale), or the defaults. */
export function cachedAppearance(): Appearance {
  try {
    const v = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as Partial<Appearance> | null;
    return v ? { ...DEFAULT_APPEARANCE, ...v } : { ...DEFAULT_APPEARANCE };
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

function remember(a: Appearance): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(a));
  } catch {
    /* storage off: the next tab waits for the server instead */
  }
}

/** The saved Appearance from the server; the cached one if the server can't be reached. */
export async function loadAppearance(): Promise<Appearance> {
  try {
    const a = await api.appearance();
    remember(a);
    return a;
  } catch {
    return cachedAppearance();
  }
}

/** Save, and tell the other open tabs. */
export async function saveAppearance(a: Appearance): Promise<Appearance> {
  const saved = await api.saveAppearance(a);
  remember(saved);
  channel?.postMessage(saved);
  return saved;
}

/**
 * Calls `fn` when another tab saves an Appearance, and when the system switches between dark and light
 * (with the Appearance last seen). Returns the unsubscribe.
 */
export function onAppearanceChange(fn: (a: Appearance) => void): () => void {
  const onMessage = (e: MessageEvent<Appearance>) => {
    remember(e.data);
    fn(e.data);
  };
  const media = matchMedia('(prefers-color-scheme: dark)');
  const onScheme = () => fn(cachedAppearance());
  channel?.addEventListener('message', onMessage);
  media.addEventListener('change', onScheme);
  return () => {
    channel?.removeEventListener('message', onMessage);
    media.removeEventListener('change', onScheme);
  };
}
