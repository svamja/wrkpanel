# wrkpanel: design notes

Why wrkpanel works the way it does. The [README](../README.md) says what it does and how to use it.

## Stack

- Server: Fastify 5, `@fastify/websocket`, `@fastify/static`, `node-pty`; `tsx` in dev.
- Page: Vite and plain TypeScript, xterm.js 6.
- Store: one SQLite file through Node's built-in `node:sqlite` (hence Node 22.13 or newer).
- Badge hooks go to each session with `claude --settings <hooks.json>` and are never written to
  `~/.claude/settings.json`.

## Names

| Thing | Value |
| --- | --- |
| tmux socket | `tmux -L wrkpanel` |
| Session id | `wp-<slug>`, must match `^wp-[a-z0-9-]{1,40}$` |
| Session user options | `@wp_name`, `@wp_cwd` |
| Env var in each session | `WRKPANEL_ID=wp-<slug>` |
| Port / bind | `127.0.0.1:8855` |

## Findings

Things that turned out differently than a first design would assume. Each one is why some piece of
the code looks the way it does.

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
8. **Dev mode origin.** Vite's dev server (`:5173`) proxies `/api` and `/ws` to `:8855`; the Origin/Host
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
16. **Blank terminal in the browser.** With Vite's default ES2020 build target,
    esbuild rewrites xterm.js 6's `r ||= {}` into `void 0 || (i = {})`, a ReferenceError thrown on tmux's first
    DECRQM query, so nothing is ever drawn while input still works. `vite.config.ts` sets `target: 'es2022'`.
    Restart the server after a rebuild: `@fastify/static` registers file routes at startup.
17. **Hook order (tested on Claude Code 2.1.332).** `PreToolUse` fires *before* the permission
    prompt, then `PermissionRequest`, then `Notification` `permission_prompt` about 6 s later. So
    `PreToolUse` is useless as a "working" signal; `PermissionRequest` → needs, `PostToolUse` → working.
    `AskUserQuestion` also goes through `PermissionRequest`. `SubagentStop` fires after the main `Stop` (a
    background helper), so it's ignored. Hooks are synchronous, so events reach the server in order.
18. **No hook for Esc or for approving a tool.** Esc mid-reply, mid-tool, or at a prompt writes
    `[Request interrupted by user…]` to the transcript; Esc before the first reply text writes nothing and
    Claude puts the prompt back in the input box. Approving fires nothing until the tool finishes. Both are
    read from the screen: the footer shows `esc to interrupt` exactly while Claude works (not during a
    permission dialog). The "no footer → waiting" rule only switches on per session after the text has
    been seen once, so a reworded footer loses the fallback instead of flipping busy sessions.
19. **Hooks POST without Origin.** `/api/hooks` is exempt from the "mutating requests must send Origin"
    rule; Host is still checked, and a present Origin must still be ours.
20. **An ended session is viewed from its transcript, not its screen.** The screen and the tmux scrollback
    go with the tmux session, but each conversation's `.jsonl` stays on disk until Claude prunes it
    (`cleanupPeriodDays`). The view (`/h/<uid>`) shows that transcript read-only and starts nothing.
    **Resume** runs `claude --resume <session id>` in the record's folder. It revives the same record
    (same uid, name, task and artifacts) in a new tmux session, since the old `wp-` id may be taken by then,
    and clears the end info. `--resume` continues the same conversation in the same file, so the
    conversation row stays one row.

## Not built yet
- Sessions started from a plain terminal (shell alias that uses the wrkpanel socket)
- Resuming Claude conversations that wrkpanel didn't start (from a plain terminal)
- Access from a phone or another machine (needs login or Tailscale)
