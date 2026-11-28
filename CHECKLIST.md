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
17. **Hook order (milestone 5, tested on Claude Code 2.1.332).** `PreToolUse` fires *before* the permission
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
- [x] **Browser check passed:** typing, colours, resize, Shift+Enter newline, wheel scroll, Option+drag select, copy

### 3. List and session views
- [x] Fastify on `127.0.0.1:7777`, static `dist/web`, SPA fallback for `/s/:id`
- [x] API: `GET/POST /api/sessions`, `DELETE /api/sessions/:id`, `GET /api/folders`, `WS /ws/:id`
- [x] Router `/` and `/s/:id`; cards (name, folder, uptime, "open elsewhere"), 2 s refresh
- [x] New session dialog (folder with suggestions, name defaults to folder name, continue checkbox)
- [x] Terminal view: xterm + fit + web-links + clipboard; Back and Terminate (with confirm)
- [x] **Browser check passed:** list → open → Back → reopen → Terminate, plus New session

### 4. Hardening
- [x] Host + Origin allow-list on every request and the WS upgrade (13 curl cases pass)
- [x] Input validation: bad id → 400, missing session → 404, bad folder → 400
- [x] "Session ended" for Terminate-from-elsewhere and Claude exiting by itself (both tested)
- [x] WebSocket auto-reconnect with backoff (0.5 s → 5 s) while the session exists
- [x] `npm start` builds and opens the browser
- [x] Dev mode: Vite on :5173 proxies API + WS (tested)
- [x] README

### 5. Status badges
- [x] `claude-hooks.json`: one curl command posts each hook's JSON input to
      `$WRKPANEL_URL/api/hooks?id=$WRKPANEL_ID`; the server maps events to states (see notes 17–19)
- [x] Sessions launch with `claude --settings <abs path to claude-hooks.json>` and get `WRKPANEL_URL`
- [x] `POST /api/hooks`; state kept as tmux options (`@wp_state`, `@wp_detail`, `@wp_since`,
      `@wp_transcript`), so it survives a restart; an in-memory cache skips no-op writes
- [x] Cards show working / waiting for you / needs approval / has a question / no status, with duration
- [x] Esc interrupts: transcript marker, plus a screen-footer fallback for Esc before the first reply text
- [x] Approved tool shows "working" while it runs (screen footer)
- [x] Tested headless on a separate socket and port against real Claude 2.1.332 sessions: permission
      approve, question + Esc, Esc before the reply, 12 s tool run, origin rules
- [x] **Browser check passed:** how the badges look on the cards

### 6. Projects and renaming
- [x] Projects: folders kept in `~/.config/wrkpanel/projects.json` (atomic write; `WRKPANEL_DATA` overrides).
      `POST /api/projects` (400 missing folder, 409 duplicate), `DELETE /api/projects?path=` (404 unknown).
      `GET /api/sessions` now returns `projects` too
- [x] List groups sessions under the deepest project folder holding their cwd; the rest go under
      "Other folders". Removing a project never touches its sessions
- [x] New session is started from a project (name only); the top-level button is now Add project
- [x] `PATCH /api/sessions/:id {name}` sets `@wp_name`; id and URL unchanged. ✎ on cards and in the terminal bar
- [x] Tested headless (curl, separate socket/port/data dir)
- [ ] **Needs a browser check:** grouping, the three dialogs, ✎ on hover, rename from the terminal bar

### 7. Todos (parked sessions)
- [x] `server/todos.ts`: todos kept in `~/.config/wrkpanel/todos.json` (atomic write), keyed by project path.
      `POST /api/todos` (400 unknown project / empty title / over 12 KB), `PATCH` and `DELETE /api/todos/:id`
      (400 bad id, 404 unknown). `GET /api/sessions` returns `todos` for current projects only
- [x] `POST /api/todos/:id/start`: new session named after the title, `claude … -- "<title>\n\n<note>"`
      (`--` so a title starting with `-` is not a flag). The todo is removed first and put back if the
      session fails to start, so it can't be started twice
- [x] tmux refuses a command over ~16 KB ("command too long"), hence the 12 KB cap on title + note
- [x] `POST /api/sessions` no longer passes a `prompt` from the request body through
- [x] Cards: dashed, click to edit, ✕ delete, ▶ Start opens the new session; "+ Todo" per project;
      ⌘/Ctrl+Enter saves from the note
- [x] Tested headless against a real Claude session (separate socket/port/data dir): validation, edit,
      delete, start (prompt submitted, reply received, badge back to waiting), second start 404, folder
      gone → 400 and todo kept, remove/re-add project keeps todos
- [x] A started todo stays on its session as the tmux option `@wp_todo` (the exact prompt, so it fits
      wherever new-session did). `GET /api/sessions` has `todo: true` for those; `GET /api/sessions/:id/todo`
      returns `{title, text}` (404 for a plain session or unknown id). Kept across rename, gone with the session
- [x] ⓘ on the card (always shown) and in the terminal bar opens a read-only view, fetched on open
- [x] Tested headless: note with blank lines, quotes, tab and `#{…}` comes back exactly; empty note; rename
- [ ] **Needs a browser check:** todo cards, the todo dialog, ▶ Start, ⓘ on card and terminal bar

### 8. Artifact links
- [x] `server/artifacts.ts` reads each session's transcript (and its `subagents/*.jsonl`) for calls to
      `Artifact`, `ArtifactData`, `ArtifactComments` and the Claude Docs MCP tools, and takes the link from
      the call's `input.url` or its result (`toolUseResult.url` / `read.url` / `file_read.url`, Docs
      `frame.artifactUrl`). Quickstart, `list`, `type_url` and `from_url` are skipped (templates and sources)
- [x] Incremental: each transcript is read from where the last read stopped (a half-written last line
      waits); a restart reads them again from the start, which changes nothing in the file
- [x] Kept in `artifacts.json`: one record per artifact with the cwds and sessions (`<id>@<created>`) that
      touched it. Deduped by canonical URL, and by claude.ai's uuid when a result names it, so the
      `claude.ai/artifact/<id>` and `claude.ai/code/artifact/<uuid>` forms merge. Latest title wins.
      `delete` of the whole artifact hides it for good
- [x] Synced on every list (`GET /api/sessions` returns `artifacts` per session and overall), on the Stop
      hook, and before Terminate (the transcript path goes with the session).
      `GET /api/sessions/:id/artifacts` (400 bad id, 404 unknown) for the terminal bar's 5 s poll
- [x] Page: "N artifacts" chip on cards → dialog; "Artifacts · N" in the terminal bar; a collapsible
      "Artifacts · N" list per project (stays open across refreshes). Grouped by the deepest project
      holding each cwd, like sessions
- [x] Fixed: `button { display: inline-flex }` beat the `hidden` attribute, so ⓘ showed in the terminal
      bar for every session. `[hidden]` now wins
- [x] Tested against all 75 local transcripts (6 artifacts found, all titled, no templates; 0.4 s first
      read, 5 ms after), edge cases (URL forms merging, Docs create/edit/read, delete, rescans), and
      headless on a separate socket/port/data dir: new publish mid-session, Stop hook with no page open,
      a second session with the same links (no duplicates), Terminate keeps them on the project, restart
- [x] Checked in headless Chrome: card chip, dialog, project list (light and dark), terminal bar count
      updating while open

### 9. Session records and SQLite (architecture review item 1, phase 0)
- [x] `server/db.ts`: one SQLite file `~/.config/wrkpanel/wrkpanel.db` via `node:sqlite` (its Node 22
      ExperimentalWarning is filtered), WAL, migrations by `PRAGMA user_version`. Migration 1 imports
      `projects.json`, `todos.json`, `artifacts.json` once; the files are left untouched
- [x] `projects.ts`, `todos.ts`, `artifacts.ts` read and write the database instead of their JSON files
- [x] `server/sessions.ts`: a record per session (`uid` = `s-<hex>`, also tmux option `@wp_uid`): name, cwd,
      origin (`manual` | `todo` + todo id), prompt, `running` | `ended`, end reason (`terminated`, `exited`
      + Claude's reason, `gone`). At most one running record per tmux id (unique partial index)
- [x] The record goes in before `tmux new-session`, so Claude's first hooks find it; removed again if tmux fails
- [x] Conversations: Claude's `session_id` + transcript from every hook (SessionStart `source` kept), and
      from `@wp_transcript` for adopted sessions. A `/clear` adds a second one to the same record
- [x] `SessionEnd` hook added. It is only a hint: `/clear` fires it too. 2 s later, if the tmux session is
      gone, the record ends as `exited` with Claude's reason
- [x] Reconciler (startup and every `GET /api/sessions`): adopts live sessions without a record (old
      `@wp_todo` becomes the prompt; artifact keys `<id>@<created>` become the uid) and ends running records
      with no live session as `gone`. Every end runs a last artifact sync from the stored transcripts
- [x] `@wp_todo` is no longer written; ⓘ reads the prompt from the record. Artifacts link to the uid
- [x] `GET /api/history[?project=&limit=]`: ended records with their conversations (no page yet)
- [x] Tested headless (socket `wptest`, port 7790, data dir with a copy of the real JSON files): import
      counts, adoption + legacy todo + artifact rekey, real Claude sessions with `/exit` → exited
      `prompt_input_exit`, `/clear` → still running with 2 conversations, Terminate → terminated, outside
      `kill-session` → gone, reused id gets a new uid, todo start (prompt `/exit`) → origin todo + ref,
      failed start puts the todo back, restart keeps everything and imports nothing twice
- [ ] Not done here (later steps): Supervisor tick (upkeep still runs on the page's poll), todos as parked
      records, editable notes, resume (the history view is the project page, section 10)

### 10. Project page
- [x] The project name on the list links to `/project?path=<folder>` (› next to it). The page shows the
      project's cards (running sessions and todos in their one drag-and-drop order, headed
      "Running · N · Todos · M") and its ended sessions below
- [x] Ended: the latest 100 (`ENDED_MAX`), newest first, with "Showing the latest 100 of N" past that.
      Each row: name, folder (when not the project's own), end reason (terminated / exited + Claude's
      reason in the tooltip / gone), "ended … ago · ran …", artifacts chip, conversation count after a
      `/clear`, ⓘ with the todo it was started from (from the record's prompt)
- [x] `GET /api/history` returns `{sessions, total}` with artifacts per session. A project's ended
      sessions skip those a deeper (nested) project holds, the same rule the list uses for live ones
- [x] Back / Terminate in a terminal return to the page it was opened from (project page or list).
      Remove on the project page goes back to the list. An unknown path says so
- [x] Narrow screens: project header buttons wrap; an ended row's details drop below its name
- [x] Tested headless (own socket/port/data dir, real Claude session) driving Chrome over CDP: arrow →
      page, counts, 100 cap, nested exclusion, ⓘ, card → terminal → Back, Terminate → listed first under
      Ended, ← All projects, browser Back, unknown project; 375 px dark without horizontal scroll

### Out of scope for the MVP
- Sessions started from a plain terminal (shell alias that uses the wrkpanel socket)
- Browsing and resuming past sessions (`claude --resume`)
- Access from a phone or another machine (needs login or Tailscale)
