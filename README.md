# wrkpanel

A local web panel for Claude Code sessions. It lists the Claude sessions running in tmux, opens any of them
as a full terminal in your browser, and lets you go back (the session keeps running) or terminate it.
No login: it listens on `127.0.0.1:7777` only.

```
browser (xterm.js) ──WebSocket──▶ wrkpanel server (Node) ──node-pty──▶ tmux attach ──▶ tmux -L wrkpanel ──▶ claude
```

tmux keeps the sessions alive and the browser is only a viewer, so closing a tab or restarting wrkpanel
never kills Claude. Only **Terminate** (or Claude exiting) ends a session.

## Requirements

- macOS (Linux should work too, untested)
- Node.js 20+
- tmux 3.2+ (`brew install tmux`)
- Claude Code CLI (`claude`) on your PATH

## Run

```sh
npm install
npm start          # builds, starts on http://localhost:7777 and opens the browser
```

Other scripts:

| Script | Does |
| --- | --- |
| `npm run dev` | Server with auto-reload on :7777 + Vite dev page on http://localhost:5173 |
| `npm run build` | Build page to `dist/web` and server to `dist/server` |
| `npm run serve` | Start the built server without opening a browser |
| `npm run typecheck` | Typecheck server and page |

Set `WRKPANEL_PORT` to use a different port.

## Using it

- **New session**: pick a project folder (suggestions come from your recent Claude projects) and a name.
  Tick "continue last conversation" to start with `claude --continue`.
- **Back** or closing the tab detaches only that view. Claude keeps working.
- **Terminate** runs `tmux kill-session`. Other open views show "Session ended".
- You can also attach from a real terminal: `tmux -L wrkpanel attach -t wp-<name>`.

### Keyboard and mouse

- **Shift+Enter** inserts a newline (sent as `ESC CR`).
- **Mouse wheel** scrolls history (tmux copy-mode). Press `q` or `Esc` to leave copy-mode.
- **Select text**: hold **Option** and drag. Text selected in tmux copy-mode is copied to your clipboard (OSC 52).
- Browser shortcuts such as Cmd+W, Cmd+T and Ctrl+Tab never reach Claude. Installing the page as an app
  window (Chrome: ⋮ → Cast, save and share → Install page as app) frees most of them.
- tmux has no prefix key on the wrkpanel socket, so Ctrl+B and friends go straight to Claude.

## Security

- Binds `127.0.0.1` only.
- Every request must carry `Host: localhost:7777` (or `127.0.0.1:7777`), which blocks DNS rebinding.
- A request with an `Origin` header must come from that same origin, and WebSocket upgrades and
  POST/DELETE must send one. Other websites open in your browser can't read sessions or type into them.
- tmux is always run with `execFile` and argument arrays. Session ids must match `^wp-[a-z0-9-]{1,40}$`, and the
  folder must exist.

Anyone with a shell on your Mac as your user can still reach the port. That's the same trust level as tmux itself.

## Layout

```
server/
  index.ts     HTTP + WebSocket routes, Origin/Host checks, static page, startup
  tmux.ts      list / create / kill sessions, binary lookup, folder suggestions
  attach.ts    node-pty <-> WebSocket bridge
  config.ts    port, socket name, paths
web/
  main.ts      router: "/" list, "/s/:id" terminal
  list.ts      session cards, New session dialog
  term.ts      xterm.js view, Back / Terminate bar, reconnect
  api.ts       fetch helpers
tmux.conf      config for the wrkpanel tmux socket only
scripts/
  fix-node-pty.mjs  postinstall: restores node-pty's spawn-helper execute bit
```

See [CHECKLIST.md](CHECKLIST.md) for build status and what comes next.
