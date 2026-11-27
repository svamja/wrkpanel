import { homedir } from 'node:os';
import * as pty from 'node-pty';
import type { WebSocket } from 'ws';
import { sessionExists, tmuxBaseArgs, tmuxEnv, tmuxPath } from './tmux.js';

/** Every live attach pty, so shutdown can detach them all. */
const live = new Set<pty.IPty>();

export function killAllAttach(): void {
  for (const p of live) {
    try {
      p.kill();
    } catch {
      /* already gone */
    }
  }
  live.clear();
}

function clamp(n: unknown, lo: number, hi: number, dflt: number): number {
  const v = Math.floor(Number(n));
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt;
}

function sendJson(ws: WebSocket, msg: object): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

/**
 * Bridge one browser view to one tmux session.
 *
 * Wire protocol:
 *   browser -> server  text  {t:"in", d:string} | {t:"resize", cols, rows}
 *   server  -> browser binary  raw terminal output (UTF-8)
 *                      text  {t:"ended"}     session is gone (terminated or Claude exited)
 *                            {t:"detached"}  attach client exited but the session still runs
 *
 * Closing the socket kills only this attach client; tmux detaches and Claude keeps running.
 */
export async function bridge(ws: WebSocket, id: string, colsIn: unknown, rowsIn: unknown): Promise<void> {
  if (!(await sessionExists(id))) {
    sendJson(ws, { t: 'ended' });
    ws.close(1000, 'ended');
    return;
  }

  const cols = clamp(colsIn, 2, 1000, 120);
  const rows = clamp(rowsIn, 2, 500, 40);

  const p = pty.spawn(tmuxPath(), [...tmuxBaseArgs(), 'attach-session', '-t', `=${id}`], {
    name: 'xterm-256color',
    cols,
    rows,
    cwd: homedir(),
    env: tmuxEnv() as Record<string, string>,
  });
  live.add(p);
  let socketClosed = false;

  p.onData((d) => {
    if (ws.readyState === ws.OPEN) ws.send(Buffer.from(d, 'utf8'), { binary: true });
  });

  p.onExit(async () => {
    live.delete(p);
    if (socketClosed) return;
    const stillThere = await sessionExists(id);
    sendJson(ws, { t: stillThere ? 'detached' : 'ended' });
    ws.close(1000, stillThere ? 'detached' : 'ended');
  });

  ws.on('message', (raw, isBinary) => {
    if (isBinary) return;
    let msg: { t?: string; d?: unknown; cols?: unknown; rows?: unknown };
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.t === 'in' && typeof msg.d === 'string') {
      p.write(msg.d);
    } else if (msg.t === 'resize') {
      try {
        p.resize(clamp(msg.cols, 2, 1000, cols), clamp(msg.rows, 2, 500, rows));
      } catch {
        /* pty already exited */
      }
    }
  });

  ws.on('close', () => {
    socketClosed = true;
    if (live.has(p)) {
      live.delete(p);
      try {
        p.kill(); // SIGHUP -> tmux client detaches; session keeps running
      } catch {
        /* already gone */
      }
    }
  });
}
