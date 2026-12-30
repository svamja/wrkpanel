# wrkpanel

**Running five Claude Code sessions? See which one is waiting on you, from one quiet browser tab.**

wrkpanel puts every Claude Code session on your machine on one clean page: a card each, grouped by
project, with a status dot: green while Claude is **working**, orange when it's **waiting**, red when it
needs **approval** or has a **question**. Click a card and
you're in that session's terminal. Answer, approve, close the tab. Sessions live in tmux, so closing the
tab or restarting wrkpanel never stops Claude.

<img width="1389" height="806" alt="image" src="https://github.com/user-attachments/assets/feb95f0e-1ec9-4105-822c-068f00480f69" />

<img width="1425" height="804" alt="image" src="https://github.com/user-attachments/assets/895952b8-b3e8-4697-a5a2-63556d9d64b6" />



```sh
npx wrkpanel       # starts on http://localhost:8855 and opens the browser
```

Needs Node.js 22.13+, tmux 3.2+ and the `claude` CLI ([Requirements](#requirements)). To keep it installed,
`npm install -g wrkpanel` and then run `wrkpanel`. `wrkpanel --help` lists the flags (`--port`, `--no-open`).
Ctrl+C stops the panel; your sessions keep running in tmux.

From source, to work on it:

```sh
git clone https://github.com/svamja/wrkpanel && cd wrkpanel
npm install
npm start          # builds, starts on http://localhost:8855 and opens the browser
```

```
browser (xterm.js) ──WebSocket──▶ wrkpanel server (Node) ──node-pty──▶ tmux attach ──▶ tmux -L wrkpanel ──▶ claude
```

No login: it listens on `127.0.0.1:8855` only. Read [Trust model](#trust-model) before you change that.

wrkpanel is an independent project, not made by or affiliated with Anthropic.

## How is it different?

Tools like [claude-squad](https://github.com/smtg-ai/claude-squad), [Crystal](https://github.com/stravu/crystal) (now Nimbalyst),
[Conductor](https://conductor.build) and [vibe-kanban](https://github.com/BloopAI/vibe-kanban) are built
around git worktrees: each task gets its own branch and checkout, with diffs and merging built in. That's
the right call when many agents edit the same repo. wrkpanel does less, on purpose:

- **A clean, quiet page.** Cards grouped by project, one status dot each. No board columns, diff panes
  or git panel. Details (the task, artifacts, ended sessions) sit one click away, not on screen.
- **Claude Code's own terminal.** A card opens the real `claude` TUI in a browser tab: slash commands,
  permission prompts and your status line work as they always do. There's no new chat UI to learn.
- **Your folders, your git.** A session starts in the folder you pick. wrkpanel never makes branches or
  worktrees. If you want one, create it and add it as a project.
- **Sessions outlive the panel.** tmux holds them: close the tab, restart wrkpanel, or
  `tmux -L wrkpanel attach` from any terminal.
- **Local and light.** One Node process on `127.0.0.1`: no account, no desktop app, nothing sent anywhere.
- **Made for Claude Code only**, which lets it use Claude's hooks, transcripts and status line for status
  badges, plan-usage batteries, task types (plan or auto mode) and artifact links.

If you want a worktree per task with diff review built in, or to run Codex or other agents next to Claude,
one of the tools above will suit you better.

## Requirements

- macOS. Linux is experimental: it builds in CI but hasn't been used day to day. On Linux, `node-pty`
  compiles from source and needs python3, make and a C++ compiler.
- Node.js 22.13 or newer (`.nvmrc` pins 22)
- tmux 3.2 or newer (`brew install tmux`)
- Claude Code CLI (`claude`) on your PATH. Tested with Claude Code 2.1.332; see [Compatibility](#compatibility).
- `curl` and `bash` (the hooks and status line that report to wrkpanel use them)

## Scripts

In a clone:

| Script | Does |
| --- | --- |
| `npm run dev` | Server with auto-reload on :8855 + Vite dev page on http://localhost:5173 |
| `npm run build` | Build page to `dist/web` and server to `dist/server` |
| `npm run serve` | Start the built server without opening a browser |
| `npm run typecheck` | Typecheck server and page |

Set `WRKPANEL_PORT` to use a different port. `WRKPANEL_SOCKET` picks a different tmux socket and
`WRKPANEL_DATA` a different data folder, for running a test server next to your real one without touching
its sessions or project list.

## Using it

- **Add project**: pick a folder (suggestions come from your recent Claude projects). Sessions are grouped
  under their project. The list is kept in `~/.config/wrkpanel/wrkpanel.db` (`WRKPANEL_DATA` moves it).
  **Remove** (the trash icon in its heading) only drops it from wrkpanel; the folder and any running sessions are left alone, and those
  sessions show under **Other folders**.
- **Project page**: click a project's name (the **›** next to it) for its own page: its cards (running
  sessions and draft tasks, in the same rows and order as on the list), and the sessions that ended (latest 100, with how many there are in all). An ended row shows
  how it ended (**terminated** in wrkpanel, **exited** when Claude quit, **gone** when killed outside
  wrkpanel), when, how long it ran, its artifacts and **ⓘ** with its task. Ended sessions in a nested project show only on that
  project's page, like running ones.
- **+ Task** in a project: a title and a note for Claude. **▶ Start** (or Enter) starts a new session
  named after the title and sends the title and note as Claude's first message. It does not open the
  session: its card shows first in the project; click it to open the session. A title alone is sent
  as the message. **Save Draft** parks the task instead: it shows as a **draft** card (a dashed ring where
  a session has its status dot) in the project; click it to edit, ✕ to delete, and its **▶** starts it later. Once started, the
  task moves onto the session: an **ⓘ** on its card (and in the terminal bar) shows the original title
  and note. Tasks are kept in `wrkpanel.db` (max 12 KB each: the prompt goes through tmux,
  which refuses longer commands). Removing a project keeps its drafts; they show again if you add the
  folder back. Tick **Recurring** in a task's dialog to keep it as a draft after **▶ Start** (its card
  shows **↻** in place of the dashed ring): each start opens a new session from it, for work you run again and again.
- **New session** (the terminal icon in a project's heading): starts Claude in the project's folder with no first message, named
  **untitled <yyyy-mm-dd>** (today's date), and opens it. Its card goes first in the project; rename it
  with ✎.
- **Global tasks**: recurring tasks that belong to no project, for work you run in many projects (a
  dependency review, a release checklist). Set **Belongs to** in a task's dialog to **Global (any
  project)** to move it there, or back to a project to move it back. Nothing is copied. A global task is
  always recurring. Global tasks show in their own **Global tasks** section at the bottom of the list
  page, after every project. **+ Global task** adds one there. Their **▶** asks which project to start
  in, and offers the one you used last. In the task dialog, **Start in** picks it for **▶ Start**.
- **Task types**: prebuilt instructions that go with a task. A task's **Type** (in its dialog) adds the
  type's instructions after the title and note when it starts, and starts Claude in the type's mode
  (`--permission-mode plan`, `auto` or `acceptEdits`, or as usual). **Task types** (top of the page)
  lists them: click one to edit it, **+ New type** adds one, ★ picks the type new tasks get (★ on
  **None**: new tasks get no type, and Claude starts as usual). The first start seeds five: Goal (fire and forget) (auto mode),
  Goal (plan, review, push) ★ (plan mode), Grilling session, Plan (plan mode) and Artifact creation. They
  are ordinary types after that: edit or delete them as you like. A draft keeps only which type it has,
  so editing a type changes the drafts not started yet; a started session keeps what it was sent (its
  card shows the type, ⓘ the instructions). Deleting a type moves its drafts to None. The type's
  instructions count toward the 12 KB limit.
- **Artifacts**: the claude.ai artifacts (pages and docs) a session published, updated, read or opened.
  A card shows **N artifacts** (click for the links) and the terminal bar an **Artifacts · N** button.
  Each project has an **Artifacts** list under its sessions: every artifact any session in its folder
  ever touched, latest first. It keeps growing after the sessions end, and an artifact shows once per
  project however many sessions touched it. Artifacts deleted with Claude's Artifact tool drop out.
  The links are read from each session's Claude transcript (after every turn, while the page is open, and
  before Terminate, and once more when a session ends) and kept in `wrkpanel.db`. Only sessions that report status
  (started by wrkpanel since badges) have a transcript to read. Templates that Claude only looked at
  (Artifact types, quickstart) are not listed.
- **Card rows**: each project's cards sit in three rows: running sessions, then **drafts**, then
  **recurring** tasks. Sessions go by what needs you first: red (a prompt), orange (waiting), empty
  ring (no status), then green (working); a card moves when its status changes.
- **Details**: cards are one line each (dot or ↻, title, ⓘ, ✎ or ✕, ▶); hover a card for the rest
  (status, uptime, folder, type, note). **Details** (the maximize square in a project's heading) switches
  it to full cards, and the minimize line back. The choice is kept per project in this browser.
- **Card order**: within each row (and each status), cards keep one order per project. A new card goes
  last; a started task's session goes first (the other cards keep their order). Drag a card onto
  another in its row to move it there (left half: before it, right half: after it); Esc or dropping
  outside the row puts it back. A session dropped among another status's cards goes back to its own.
  With a card focused, **Alt+←/→** (or ↑/↓) moves it one place. The order is kept in `wrkpanel.db`.
- **Project order**: drag a project by its heading (a ⠿ grip shows on hover) to move it up or down the
  list page; Esc or dropping outside the list puts it back. With a project's name focused, **Alt+↑/↓**
  moves it one place. A new project goes last; "Other folders" always stays at the bottom. The order is
  kept in `wrkpanel.db`.
- **Usage** (top of the page): your plan limits as four batteries that drain toward empty. **Week** and
  **Session** sit side by side, each with its time battery over its quota battery so the bars line up.
  **Week**: 7 bars of time (one a day) and 7 of quota left. **Session**: 5 bars of time (one an hour) and
  5 of quota left. The current bar fills partly; hover for exact numbers and the reset time. Quota bars are green on
  pace, amber when usage runs ahead of elapsed time (it would run out before the reset), red at 90% used.
  The numbers come from Claude Code's status-line input: `claude-hooks.json` sets a status line that
  posts it to wrkpanel, then runs your own status line (from your settings, read when the session
  starts), so it looks the same. They update while a session started by wrkpanel (after this was added)
  talks to Claude; the last numbers are kept in `wrkpanel.db` and fade after 30 minutes without a report.
  API-key sessions have no plan limits, so they report nothing.
- **Appearance** (◐ at the top of the page, or in a session's terminal bar): the terminal's colors,
  font size and cursor, and Claude Code's theme for new sessions.
  - **Terminal colors**: follow the system (the dark preset while your system is dark, the light one
    while it is light), or always use one of them. Dark presets: wrkpanel Dark (the look before presets),
    Warm Graphite, Solarized Dark. Light presets: wrkpanel Light, Solarized Light.
  - **Preview**: in a session tab every change repaints the terminal behind the dialog; on the list page
    the dialog shows a sample. **Cancel** puts back the saved look. **Save** keeps it in `wrkpanel.db` and
    repaints every open session tab, as does your system switching between dark and light.
  - **Claude Code colors**: *Match the terminal* (default) starts Claude with its `dark` or `light`
    theme, whichever matches the terminal; *Use the preset's colors* starts it with `dark-ansi` or
    `light-ansi`, so the preset's 16 colors color everything; *Leave it to your own /theme* passes no
    theme, as before. The theme goes in the file wrkpanel passes to `claude --settings` (one per theme,
    in `~/.config/wrkpanel/claude-settings/`); your `~/.claude/settings.json` is not touched. Claude
    reads its theme when it starts, so this applies to sessions started after you save.
  - A running session keeps the Claude theme it started with. When the terminal then switches between
    dark and light, colors that would be too faint on the new background are adjusted to a 3:1
    contrast (xterm.js `minimumContrastRatio`).
- **Rename** with ✎ on a card (shows on hover) or in the terminal bar. Only the shown name changes; the
  session id and its URL stay the same.
- **Open** a card: the session opens in a new tab. **✕** in its bar (or closing the tab) detaches only
  that view; Claude keeps working.
- **Terminate** runs `tmux kill-session`. Other open views show "Session ended".
- **View an ended session**: click its name on the project page. A new tab shows what was said, read from
  Claude's transcript: your messages, Claude's replies, and each tool call with its output (collapsed).
  This doesn't start anything. It isn't the terminal screen, because that is gone with the tmux
  session. Claude deletes old transcripts after a while (`cleanupPeriodDays`, 30 days by default).
  After that, an ended session can be neither viewed nor resumed.
- **Resume** (on an ended row, or in its view) starts the session again with `claude --resume` on its
  last conversation, in the same folder. **Resume this conversation** in the view picks one when there
  were several (after `/clear`). The row turns back into a running card with the same name, task and
  artifacts, and the view's tab becomes its terminal.
- You can also attach from a real terminal: `tmux -L wrkpanel attach -t wp-<name>`.
- **Session records**: every session also gets a record in `wrkpanel.db` that outlives tmux: a stable uid
  (`s-<hex>`, tmux option `@wp_uid`), name, folder, how it started (its task included), every Claude
  conversation it ran (one per `/clear`), and how it ended: `terminated`, `exited` (Claude quit, with its
  reason) or `gone` (killed outside wrkpanel). Sessions started before records existed are adopted on the
  next list. The project page lists them; `GET /api/history[?project=<path>&limit=<n>]` returns them
  (with `total`, and each one's artifacts),
  `GET /api/history/<uid>` one record with its conversations' messages.
- **Data**: everything lives in one SQLite file, `~/.config/wrkpanel/wrkpanel.db` (Node's built-in
  `node:sqlite`). The first start imports the old `projects.json`, `todos.json` and `artifacts.json`; they
  are left in place and never read again.

### Keyboard and mouse

- **Shift+Enter** inserts a newline (sent as `ESC CR`).
- **Mouse wheel** scrolls history (tmux copy-mode). Press `q` or `Esc` to leave copy-mode.
- **Select text**: hold **Option** and drag. Text selected in tmux copy-mode is copied to your clipboard (OSC 52).
- Browser shortcuts such as Cmd+W, Cmd+T and Ctrl+Tab never reach Claude. Installing the page as an app
  window (Chrome: ⋮ → Cast, save and share → Install page as app) frees most of them.
- tmux has no prefix key on the wrkpanel socket, so Ctrl+B and friends go straight to Claude.

### Status badges

Each card shows what its session is doing with a dot before its name and, on full cards (**Details**)
when Claude is waiting on you, a word in its bottom row. Hover for how long, and for the tool waiting
for approval:

| Dot | Word | Means |
| --- | --- | --- |
| green | | Claude is busy |
| orange | **waiting** | Claude finished its turn, or the session just started |
| red | **approval** / **question** | A permission prompt or a question is open |
| empty ring | **no status** | Started before badges existed; new sessions report status |

wrkpanel starts Claude with `claude --settings` and a copy of `claude-hooks.json` (in
`~/.config/wrkpanel/claude-settings/`, so it outlives npm's cache under npx). Those hooks post each event to
`/api/hooks` with curl, and only for sessions wrkpanel starts. `~/.claude/settings.json` is never touched.
The state is stored as tmux options, so it survives a wrkpanel restart.

Two moments fire no hook, so the server fills them in each time the list refreshes:

- **Esc interrupts a turn.** It sees the interrupt in Claude's transcript, or, when Esc came before any
  reply text, the missing `esc to interrupt` footer on screen for 3 s.
- **You approve a tool.** It sees `esc to interrupt` come back on screen, so the card says "working" while
  the tool runs.

Both use Claude Code's internal transcript format and screen text. If a Claude update changes those, the
fallbacks stop working and a badge can stay on "working" after an Esc until your next prompt.

## Trust model

In plain words: **anyone who can reach port 8855 as you can type into your Claude sessions**, and Claude
can run commands on your machine. wrkpanel only listens on `127.0.0.1` and checks every request so
that other websites in your browser can't get in. Don't expose it: no tunnels (ngrok, Cloudflare
Tunnel), no SSH port forwards for others, no reverse proxy on `0.0.0.0`. Remote access would need a
login, which wrkpanel doesn't have.

The details:

- Binds `127.0.0.1` only.
- Every request must carry `Host: localhost:8855` (or `127.0.0.1:8855`), which blocks DNS rebinding.
- A request with an `Origin` header must come from that same origin, and WebSocket upgrades and
  POST/DELETE must send one. Other websites open in your browser can't read sessions or type into them.
- `POST /api/hooks` is the one mutating request allowed without `Origin`, because curl sends none. A browser
  always sends `Origin` on a cross-site POST, so other websites still can't reach it. A local process could
  set a wrong badge there, but it could also run tmux directly.
- tmux is always run with `execFile` and argument arrays. Session ids must match `^wp-[a-z0-9-]{1,40}$`, and the
  folder must exist.

Anyone with a shell on your Mac as your user can still reach the port. That's the same trust level as tmux itself.

Found a hole? Please report it privately; see [SECURITY.md](SECURITY.md).

## Compatibility

wrkpanel relies on parts of Claude Code that aren't a stable API: the hook events `PermissionRequest`,
`Elicitation`, `StopFailure` and `SessionEnd`, the status line's `rate_limits` field, the transcript
`.jsonl` format, and the `esc to interrupt` footer on screen. It was tested with Claude Code 2.1.332.

If a Claude update changes them, the terminal keeps working and what degrades is:

- **Badges** can stay on "working" after an Esc, or miss an approval, until your next prompt.
- **Artifact links** stop appearing for new sessions.
- **Usage** batteries fade out after 30 minutes without a report.

When you file a bug, include `claude --version`.

## Troubleshooting

- **`posix_spawnp failed`** when opening a session: node-pty's `spawn-helper` lost its execute bit. The
  `wrkpanel` command restores it at every start; in a clone, run `npm install` again (its postinstall
  fixes it), or `chmod +x node_modules/node-pty/prebuilds/*/spawn-helper`.
- **`port 8855 is already in use`**: wrkpanel is probably already running. Open
  http://localhost:8855, or start a second one with `npx wrkpanel --port 8856`
  (`WRKPANEL_PORT=8856 npm start` in a clone).
- **`tmux … is too old`**: wrkpanel needs tmux 3.2 or newer (`brew upgrade tmux`).
- **`claude (Claude Code CLI) was not found`**: make sure `command -v claude` prints a path in the shell
  you start wrkpanel from.
- **Badges say "no status"**: the session was started outside wrkpanel, or before badges existed. New
  sessions report status.
- **`node:sqlite` errors at start**: your Node is older than 22.13 (`node -v`).

## Uninstall

```sh
tmux -L wrkpanel kill-server      # ends every wrkpanel session (and the Claude in it)
rm -rf ~/.config/wrkpanel         # projects, tasks, session records, artifact links
npm uninstall -g wrkpanel         # if you installed it with -g (npx only keeps a copy in npm's cache)
rm -rf wrkpanel                   # or the clone
```

wrkpanel never writes to `~/.claude`, so there's nothing to undo there.

## Layout

```
server/
  index.ts     HTTP + WebSocket routes, Origin/Host checks, static page, startup
  tmux.ts      tmux transport: list / create / rename / kill, binary lookup, folder suggestions
  sessions.ts  session records: start, terminate, hooks, reconcile (adopt / end), history
  db.ts        SQLite store (wrkpanel.db), migrations, one-time JSON import
  projects.ts  project list
  todos.ts     tasks (todos in code): a session to start or a draft per project, ▶ starts one
  todoTypes.ts task types: instructions + start mode, the default one
  todo-seeds.ts the task types a new database starts with
  settings.ts  Appearance setting; Claude's theme and its --settings file
  order.ts     card order per project
  usage.ts     plan usage from the status line, the user's own status line
  artifacts.ts artifact links read from transcripts
  attach.ts    node-pty <-> WebSocket bridge
  status.ts    status badges: hook events -> state, interrupt / approval detection
  config.ts    port, socket name, paths
web/
  main.ts      router: "/" list, "/project?path=" project page, "/s/:id" terminal
  list.ts      sessions grouped by project, cards; the project page (running, drafts, ended)
  dialogs.ts   Add project / Task / Rename / Task types / Appearance dialogs
  term.ts      xterm.js view, ✕ / Terminate bar, reconnect
  themes.ts    terminal color presets; the saved Appearance, shared between tabs
  usage.ts     usage batteries
  api.ts       fetch helpers
tmux.conf      config for the wrkpanel tmux socket only
claude-hooks.json  Claude Code hooks passed to each session with --settings
bin/
  wrkpanel.js  the `wrkpanel` command (npx, npm -g): Node check, --port / --no-open, starts dist/server
scripts/
  fix-node-pty.mjs  postinstall and every start: restores node-pty's spawn-helper execute bit
```

See [docs/design-notes.md](docs/design-notes.md) for why it works this way.

## License

[MIT](LICENSE)
