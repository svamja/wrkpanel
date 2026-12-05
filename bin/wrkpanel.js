#!/usr/bin/env node
// The `wrkpanel` command (npx wrkpanel, or npm install -g wrkpanel). Checks Node, reads a few flags,
// then starts the built server in dist/server. Kept to syntax old Node versions can parse, so an old
// Node gets the version message instead of a syntax error.
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const args = process.argv.slice(2);

function has(flag) {
  return args.indexOf(flag) !== -1;
}

if (has('--version') || has('-v')) {
  console.log(pkg.version);
  process.exit(0);
}

if (has('--help') || has('-h')) {
  console.log(`wrkpanel ${pkg.version}: a browser panel for your Claude Code sessions, running in tmux

Usage: wrkpanel [--port <n>] [--no-open]

  --port <n>   listen on 127.0.0.1:<n> instead of 8855 (or set WRKPANEL_PORT)
  --no-open    don't open the browser
  --version    print the version
  --help       print this

Needs tmux 3.2+ and the claude CLI on your PATH. Data lives in ~/.config/wrkpanel.
Stop it with Ctrl+C: your sessions keep running in tmux (tmux -L wrkpanel ls).
More: ${pkg.homepage}`);
  process.exit(0);
}

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`wrkpanel: needs Node.js 22.13 or newer (for node:sqlite); this is ${process.version}.`);
  process.exit(1);
}

const portAt = args.indexOf('--port');
if (portAt !== -1) {
  const port = Number(args[portAt + 1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('wrkpanel: --port needs a port number, e.g. --port 8856');
    process.exit(1);
  }
  process.env.WRKPANEL_PORT = String(port);
}

// The server reads --open from argv.
if (!has('--no-open')) process.argv.push('--open');

await import('../scripts/fix-node-pty.mjs');
await import('../dist/server/index.js');
