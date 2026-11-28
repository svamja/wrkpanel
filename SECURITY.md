# Security policy

wrkpanel types into your shells, so security reports matter a lot here.

## Reporting a vulnerability

Please report it privately through GitHub:
**Security → Report a vulnerability** on this repository
(<https://github.com/svamja/wrkpanel/security/advisories/new>). Don't open a public issue.

Include what you can: the wrkpanel commit, your OS, `node -v`, `tmux -V`, `claude --version`, and the
steps or request that shows the problem. You should hear back within a week.

## Scope

wrkpanel is built to be reached only from the same machine, by the same user. These are in scope:

- Another website open in your browser reading sessions or typing into them (Origin / Host checks,
  DNS rebinding, WebSocket upgrades)
- The server serving files outside `dist/web`
- Shell or tmux command injection through session names, folders, todo text or hook input
- Anything that lets a request reach a session it shouldn't

Out of scope: someone who already has a shell as your user (they can run tmux directly), and exposing
port 7777 to a network yourself (tunnels, port forwards, `0.0.0.0` proxies). wrkpanel has no login, and
it says so.
