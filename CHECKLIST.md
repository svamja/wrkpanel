# wrkpanel — build checklist

Source plan: "Claude Code Web Session Manager — Plan" (claude.ai doc). This project implements it as
**wrkpanel**: a local Node app on `http://localhost:7777` that lists Claude Code sessions running in tmux,
opens any of them as a browser terminal, and lets you detach or terminate.

Names used throughout (renamed from the plan's `cc-web` / `ccweb` / `CCWEB_ID`):

| Thing | Value |
| --- | --- |
| tmux socket | `tmux -L wrkpanel` |
| Session id | `wp-<slug>`, must match `^wp-[a-z0-9-]{1,40}$` |
| Session user options | `@wp_name`, `@wp_cwd` |
| Env var in each session | `WRKPANEL_ID=wp-<slug>` |
| Port / bind | `127.0.0.1:7777` |

## Decisions taken (2026-11-28)

- Scope now: milestones 1–4 (MVP). Milestone 5 (status badges) later.
- Frontend: Vite + plain TypeScript.
- Badge hooks: passed per session with `claude --settings <hooks.json>`, never written to `~/.claude/settings.json`.
- Server: Fastify 5 + `@fastify/websocket` + `@fastify/static`, `node-pty`, run with `tsx` in dev.
- Node 20.9 on this machine forces three pins: Vite 6 (Vite 7 needs ≥ 20.19), TypeScript 5 (TS 7 won't run),
  `@fastify/static` 8 (v11 needs `require(esm)`). Upgrading Node to 22 LTS would lift all three.

## Review: changes to the plan

1. **`claude` on PATH.** The tmux server inherits the environment of whatever first started it. Resolve the
   absolute path of `claude` once at startup (fall back to `$SHELL -lc 'command -v claude'`) and launch that.
2. **`tmux.conf` is read only when the tmux server starts.** Also run `source-file` on every wrkpanel start so
   config edits apply to an already-running socket.
3. **No sessions = no tmux server.** With `exit-empty` on (default), `list-sessions` fails with "no server
   running" once the last session ends. Treat that error as an empty list.
4. **Session names.** tmux splits commands on any argument *ending* in `;`, so chaining `new-session ; set-option`
   in one call would break on a name like `fix;`. Use separate calls; the list falls back to the id for the
   instant before `@wp_name` is set. Add `-2`, `-3` suffixes on slug collisions.
5. **Recent folders.** `~/.claude/projects/<dir>` names are lossy (`/`, `.` and `-` all become `-`). Use the
   keys of `projects` in `~/.claude.json` (absolute paths), sorted by the mtime of their encoded dir.
6. **Copy / select on macOS.** xterm.js forces selection with **Option**+drag on macOS (needs
   `macOptionClickForcesSelection`), not Shift. Copying from tmux copy-mode needs `set -g set-clipboard on`
   plus `@xterm/addon-clipboard` (OSC 52).
7. **Shift+Enter.** Send `ESC CR` (`\x1b\r`) from `attachCustomKeyEventHandler`. `extended-keys` needs tmux ≥ 3.2
   and `terminal-features 'xterm*:extkeys'`.
8. **Dev mode origin.** Vite's dev server (`:5173`) proxies `/api` and `/ws` to `:7777`; the Origin/Host
   allow-list also accepts `localhost:5173` when not in production.
9. **Hooks per session.** `--settings` keeps badge hooks out of every non-wrkpanel Claude session.
10. **Use current xterm package names**: `@xterm/xterm`, `@xterm/addon-fit`, `@xterm/addon-web-links`.
11. **tmux prefix key (found while building).** The default prefix Ctrl+B would swallow Claude Code's Ctrl+B
    ("run in background"). `tmux.conf` sets `prefix None`; the right-click menu is unbound too.
12. **Exact targets.** `-t wp-foo` prefix-matches `wp-foo-2` when `wp-foo` is gone. Always use `=wp-foo`, and
    `=wp-foo:` for `set-option`, which takes a pane target.
13. **Unset `$TMUX` and force UTF-8.** Started from inside tmux, `attach` refuses to nest; without a UTF-8
    locale tmux draws Claude's box characters as `_`. Every tmux call drops `TMUX` and passes `-u`.
14. **node-pty on macOS.** The prebuilt `spawn-helper` ships without its execute bit, so every spawn fails with
    `posix_spawnp failed`. A `postinstall` script restores it.
15. **Output vs control frames.** Terminal output goes as binary frames, `{t:"ended"}` / `{t:"detached"}` as text,
    so Claude output can never be mistaken for a control message.
16. **Blank terminal in the browser (found in first manual test).** With Vite's default ES2020 build target,
    esbuild rewrites xterm.js 6's `r ||= {}` into `void 0 || (i = {})`, a ReferenceError thrown on tmux's first
    DECRQM query, so nothing is ever drawn while input still works. `vite.config.ts` sets `target: 'es2022'`.
    Restart the server after a rebuild: `@fastify/static` registers file routes at startup.

## Checklist

Status as of 2026-11-28. `[x]` = done and tested headless (curl + a WebSocket client against a real Claude
session). The **needs a browser check** items can only be confirmed by hand in a real browser.

### 0. Project setup
- [x] `git init`, `.gitignore`
- [x] `package.json` with scripts `dev`, `build`, `start`, `serve`, `typecheck`
- [x] `tsconfig` for server (NodeNext) and web (bundler, DOM)
- [x] Install deps; `node-pty` loads (postinstall fixes `spawn-helper`)
- [x] `brew install tmux` → tmux 3.8

### 1. Setup and tmux wrapper
- [x] `tmux.conf` for the wrkpanel socket (no prefix, status off, mouse, history 50k, `window-size latest`,
      `xterm-256color`, `escape-time 0`, `extended-keys`, `set-clipboard on`)
- [x] `init()`: tmux installed and ≥ 3.2, `claude` resolved to an absolute path, `source-file` reload
- [x] `listSessions()`: "no server running" → `[]`
- [x] `createSession()`: slugify, collision suffix, cwd validated, `WRKPANEL_ID` env, runs `claude [--continue]`
- [x] `killSession()`; id validated against the regex
- [x] All tmux calls via `execFile` with argument arrays
- [x] `recentFolders()` from `~/.claude.json`
- [x] **Done when:** a script lists, creates and kills sessions through `tmux.ts` ✔

### 2. Attach bridge
- [x] `node-pty` spawns `tmux attach -t =<id>` at the browser's size
- [x] Protocol: `{t:"in"}`, `{t:"resize"}` in; binary output, `{t:"ended"}` / `{t:"detached"}` out
- [x] WebSocket close kills only that attach client: session keeps running, client count back to 0
- [x] Reattach repaints the screen; server shutdown detaches all views
- [ ] **Needs a browser check:** typing, colours, resize, Shift+Enter newline, wheel scroll, Option+drag select, copy

### 3. List and session views
- [x] Fastify on `127.0.0.1:7777`, static `dist/web`, SPA fallback for `/s/:id`
- [x] API: `GET/POST /api/sessions`, `DELETE /api/sessions/:id`, `GET /api/folders`, `WS /ws/:id`
- [x] Router `/` and `/s/:id`; cards (name, folder, uptime, "open elsewhere"), 2 s refresh
- [x] New session dialog (folder with suggestions, name defaults to folder name, continue checkbox)
- [x] Terminal view: xterm + fit + web-links + clipboard; Back and Terminate (with confirm)
- [ ] **Needs a browser check:** list → open → Back → reopen → Terminate, plus New session

### 4. Hardening
- [x] Host + Origin allow-list on every request and the WS upgrade (13 curl cases pass)
- [x] Input validation: bad id → 400, missing session → 404, bad folder → 400
- [x] "Session ended" for Terminate-from-elsewhere and Claude exiting by itself (both tested)
- [x] WebSocket auto-reconnect with backoff (0.5 s → 5 s) while the session exists
- [x] `npm start` builds and opens the browser
- [x] Dev mode: Vite on :5173 proxies API + WS (tested)
- [x] README

### 5. Later: status badges — 0.5 day
- [ ] `hooks.json`: `UserPromptSubmit` → working; `Notification`, `Stop` → waiting; each runs
      `curl -s -X POST "localhost:7777/api/hooks?id=$WRKPANEL_ID&state=…"`
- [ ] Launch sessions with `claude --settings <abs path to hooks.json>`
- [ ] `POST /api/hooks` stores state in memory; cards show "working" / "waiting for you"

### Out of scope for the MVP
- Sessions started from a plain terminal (shell alias that uses the wrkpanel socket)
- Browsing and resuming past sessions (`claude --resume`)
- Access from a phone or another machine (needs login or Tailscale)
