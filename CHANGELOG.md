# Changelog

## 1.3.0 — 2026-12-30

- **New session** (terminal icon) in a project's heading: starts an empty session (no first message) named
  `untitled <yyyy-mm-dd>` and opens it. API: `POST /api/projects/session` takes `{ path, scheme }`.
- Project heading actions are icons: **Details** is a window-style maximize (□) / minimize (–) toggle, **Remove** a trash icon.
- Recurring and global task cards show only **↻**, without the dashed ring before it.

## 1.2.0 — 2026-12-18

- **Global tasks**: recurring tasks that belong to no project. **Belongs to** in the task dialog moves
  a task to **Global** and back; nothing is copied. They show in a **Global tasks** section at the
  bottom of the list page, and their **▶** asks which project to start in. A global task is always
  recurring. API: a task's `project` is `''` when global; `PATCH /api/todos/:id` takes `project` to
  move it; `POST /api/todos/:id/start` takes `{ project }`, which is required for a global task.

## 1.1.0 — 2026-12-17

- **Card rows**: a project's cards are sorted into three fixed rows: running sessions, drafts,
  recurring tasks. Sessions go by what needs you first: a prompt, waiting, no status, working. Drag
  and drop and Alt+arrows move a card within its row.
- **One-line cards**: every card is one line (dot or ↻, title, icons, ▶), with the rest in its
  tooltip. **Details** in a project's heading shows its full cards; the choice is kept per project
  in the browser (`localStorage`).
- **Red dot for a prompt**: approval and question are now red (`--prompt`); waiting stays orange.
- **Scrolling history**: when the mouse wheel puts a session into tmux copy-mode, the top-right
  indicator now says "Scrolling history · q or Esc returns to Claude" (tmux 3.5+). Esc leaves
  copy-mode with vi keys too, after first clearing a selection.

## 1.0.0 — 2026-12-11

- **Reorder projects**: drag a project by its heading on the list page, or press **Alt+↑/↓** with its
  name focused. Projects used to be sorted by name; they keep that order until you move one, and a new
  project now goes last. `PUT /api/projects/order` takes `{ paths }`.
- **Model** in the Task dialog: Default (Claude's own), Fable, Opus, Sonnet or Haiku, passed as
  `claude --model`. A task keeps its model; a resumed session starts with the model it had. ⓘ shows it.
  `POST`/`PATCH /api/todos` take `model` (an alias or a full model name; `''` or `null` for the default).
- **Status dot** on cards: a 12px dot before the session's name, green while Claude works (no longer
  pulsing) and orange when it waits on you, with **waiting**, **approval** or **question** as an orange
  pill in the card's bottom row, which sits at the foot of the card. Every card keeps a grey border
  (orange on hover). Draft cards drop the dashed border for a dashed ring in the dot's place, and their
  start button is just **▶**.
- **Continue last conversation in this folder** is gone from the Task dialog; every task starts a new
  conversation. `POST /api/todos/<id>/start` no longer takes `continue`. **Resume** on an ended session
  is unchanged.
- **+ Task** is now the highlighted button on each project; **Add project** is a plain button.

## 0.3.1 — 2026-12-06

- **▶ Start** in the Task dialog starts the session without opening a new tab, like a draft's ▶ Start.
  The session's card shows first in the project; click it to open the session.
- Long project and session paths keep their leading `~/` at the start when they're cut short with an ellipsis.

## 0.3.0 — 2026-12-05

- **Try it with `npx wrkpanel`**, or keep it with `npm install -g wrkpanel` and run `wrkpanel`. No clone or
  build, and on macOS no compiler (node-pty ships prebuilt). `wrkpanel --port <n>` and `--no-open`;
  `--help` lists them. An old Node gets a clear message instead of a `node:sqlite` error.
- Sessions get `--settings` from a copy of `claude-hooks.json` in `~/.config/wrkpanel/claude-settings/`
  also without a Claude theme, so clearing npm's cache never takes the hooks away from running sessions.
- **Sessions and todos are now one thing: a Task.** **+ Task** replaces both **+ Todo** and
  **+ New session**. Its dialog's main button **▶ Start** (Enter) saves the task and starts a session
  with it as Claude's first message, opening it in a new tab. **Save Draft** parks it as a draft card to
  start later. Every session now starts from a task; a title alone is sent as the first message.
- **Continue last conversation in this folder** (`claude --continue`) moved into the Task dialog. It
  applies to that start only.
- Todo types are now **Task types**. Cards, ⓘ, the project page ("Drafts · N") and messages say task
  or draft instead of todo. The API, code and database keep the old names.
- `POST /api/sessions` (start a session without a task) is gone; `POST /api/todos/<id>/start` takes
  `continue`.

## 0.2.0 — 2026-12-02

- **The default port is now 8855** (was 7777). Open http://localhost:8855, or keep the old port with
  `WRKPANEL_PORT=7777 npm start`.
- Appearance (◐ on the list page and in the terminal bar): terminal color presets that follow the
  system's dark or light setting (wrkpanel Dark and Light, Warm Graphite, Solarized Dark and Light),
  font size and cursor style, previewed live. New sessions start Claude Code with a theme that matches
  the terminal, or with its ANSI theme, or with your own /theme.
- The terminal follows your system's light or dark setting by default. Before, it was always dark.
- View an ended session: its name on the project page opens what was said, read from Claude's transcript,
  without starting anything. **Resume** (on the row or in the view) starts it again with
  `claude --resume`, as the same card.
- Recurring todos: tick **Recurring** in the todo dialog and **▶ Start** leaves the todo in place (↻ on
  its card), so it can start more sessions.
- New installs make Goal (plan, review, push) the default todo type instead of Goal (fire and forget).
  Existing databases keep their current default.
- Session cards: a terminal icon with ×N shows how many terminals have the session open (wrkpanel tabs
  and real terminals alike), instead of "open elsewhere". The status pill no longer shows how long; its
  tooltip does. Pills don't wrap inside.

## 0.1.0 — 2026-11-28

First public release.

- Sessions grouped by project; start one in any project folder, rename it or terminate it
- Each session opens as a full terminal in a browser tab (xterm.js); sessions keep running in tmux
- Status badges: working, waiting for you, needs approval, has a question
- Todos: park a session for later and start it with one click; todo types with prebuilt instructions
- Project page with running and ended sessions (terminated, exited, gone)
- Artifact links per session and per project, read from Claude's transcripts
- Plan usage meter: week and session limits as batteries
- Drag-and-drop card order
- Session records and all data in one SQLite file, `~/.config/wrkpanel/wrkpanel.db`
- Listens on 127.0.0.1 only, with Host and Origin checks

Tested on macOS with Claude Code 2.1.332, tmux 3.8 and Node 22. Linux is experimental.
