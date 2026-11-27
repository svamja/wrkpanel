// node-pty's prebuilt macOS `spawn-helper` can ship without the execute bit, which makes every
// pty.spawn() fail with "posix_spawnp failed". Restore it after install.
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const base = join(process.cwd(), 'node_modules', 'node-pty');
const candidates = [join(base, 'build', 'Release', 'spawn-helper')];
const prebuilds = join(base, 'prebuilds');
if (existsSync(prebuilds)) {
  for (const d of readdirSync(prebuilds)) candidates.push(join(prebuilds, d, 'spawn-helper'));
}
for (const f of candidates) {
  if (existsSync(f)) chmodSync(f, 0o755);
}
