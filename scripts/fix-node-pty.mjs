// node-pty's prebuilt macOS `spawn-helper` can ship without the execute bit, which makes every
// pty.spawn() fail with "posix_spawnp failed". Restore it. Runs as postinstall, and again from
// bin/wrkpanel.js on every start (installs made with --ignore-scripts skip postinstall).
// node-pty is found the way Node finds it, so this works in a clone, in a global install and under npx,
// where node-pty sits next to wrkpanel rather than inside it. It never fails: at worst it does nothing.
import { chmodSync, existsSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

try {
  const base = dirname(createRequire(import.meta.url).resolve('node-pty/package.json'));
  const candidates = [join(base, 'build', 'Release', 'spawn-helper')];
  const prebuilds = join(base, 'prebuilds');
  if (existsSync(prebuilds)) {
    for (const d of readdirSync(prebuilds)) candidates.push(join(prebuilds, d, 'spawn-helper'));
  }
  for (const f of candidates) {
    if (existsSync(f) && (statSync(f).mode & 0o111) !== 0o111) chmodSync(f, 0o755);
  }
} catch {
  // node-pty missing or its folder read-only: opening a session says what is wrong.
}
