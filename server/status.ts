import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { HttpError, assertId, getStatus, screenTail, setStatus, type Session, type Status, type StatusState } from './tmux.js';

/**
 * Status badges. Claude Code hooks (claude-hooks.json, passed with --settings) post their JSON input
 * to /api/hooks?id=<session>. Each event maps to a state, stored as tmux user options so it survives
 * a wrkpanel restart. Hooks run synchronously, so events arrive in order.
 *
 *   SessionStart, Stop, StopFailure, Notification idle_prompt      -> waiting  (Claude's turn is over)
 *   UserPromptSubmit, PostToolUse(Failure), ElicitationResult      -> working
 *   PermissionRequest, Elicitation, Notification permission_prompt -> needs    (approval or a question)
 *
 * Two moments fire no hook, so checkInterrupts() (run on every list) fills them in:
 *   - Esc interrupts a turn: it would stay "working" (or "needs") forever.
 *   - You approve a tool: it stays "needs" until PostToolUse, i.e. until the tool finishes.
 * It looks in two places:
 *   1. The transcript: Claude appends "[Request interrupted by user…]" when Esc lands mid-reply,
 *      mid-tool, or at a permission prompt or question. -> waiting
 *   2. The screen. While Claude works its footer reads "esc to interrupt"; a permission dialog
 *      doesn't show it. "needs" + that text = approved and running -> working. "working" without it
 *      for FOOTER_GRACE_MS = Esc before the first word streamed (nothing reaches the transcript
 *      then) -> waiting. The second only switches on once the text has been seen in that session,
 *      so a Claude version that rewords it loses the fallbacks instead of flipping busy sessions.
 */

interface HookInput {
  hook_event_name?: unknown;
  tool_name?: unknown;
  notification_type?: unknown;
  transcript_path?: unknown;
}

type Next = { state: StatusState; detail: string } | null;

/** Tool names go into tmux options and the page: keep them short and plain. */
function toolDetail(tool: unknown): string {
  if (tool === 'AskUserQuestion') return 'question';
  return typeof tool === 'string' ? tool.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 60) : '';
}

export function nextState(input: HookInput, current: Status | null): Next {
  switch (input.hook_event_name) {
    case 'SessionStart':
    case 'Stop':
    case 'StopFailure':
      return { state: 'waiting', detail: '' };
    case 'UserPromptSubmit':
    case 'PostToolUse':
    case 'PostToolUseFailure':
    case 'ElicitationResult':
      return { state: 'working', detail: '' };
    case 'PermissionRequest':
      return { state: 'needs', detail: toolDetail(input.tool_name) };
    case 'Elicitation':
      return { state: 'needs', detail: 'question' };
    case 'Notification':
      switch (input.notification_type) {
        case 'idle_prompt':
          return { state: 'waiting', detail: '' };
        case 'elicitation_dialog':
          return { state: 'needs', detail: 'question' };
        case 'permission_prompt':
          // Follows PermissionRequest ~6 s later; keep its detail (tool name or "question").
          return current?.state === 'needs' ? null : { state: 'needs', detail: '' };
        default:
          return null;
      }
    default:
      return null; // SubagentStop and anything else: not about the main conversation
  }
}

/** The hook's transcript path, if it looks like one. */
export function transcriptOf(input: { transcript_path?: unknown }): string | undefined {
  const p = input.transcript_path;
  return typeof p === 'string' && isAbsolute(p) && p.endsWith('.jsonl') && !/[\u0000-\u001f]/.test(p) ? p : undefined;
}

/**
 * Last known status per session, so a hook that changes nothing (every PostToolUse while working)
 * costs no tmux call. Filled from tmux on each list, so it is right after a restart too.
 */
const known = new Map<string, Status>();

export function forget(id: string): void {
  known.delete(id);
  footerSeen.delete(id);
  footerGone.delete(id);
}

export async function handleHook(id: string, body: unknown): Promise<void> {
  assertId(id);
  if (typeof body !== 'object' || body === null) throw new HttpError(400, 'expected the hook JSON input');
  const input = body as HookInput;
  let current = known.get(id) ?? null;
  if (!current) {
    try {
      current = await getStatus(id); // first event since a wrkpanel restart
    } catch {
      throw new HttpError(404, 'session not found');
    }
  }
  const next = nextState(input, current);
  const transcript = transcriptOf(input) ?? current?.transcript ?? '';

  const sameState = !next || (current && current.state === next.state && current.detail === next.detail);
  if (sameState && current && transcript === current.transcript) return;
  if (!next && !current) return; // nothing to record yet

  const status: Status = sameState && current
    ? { ...current, transcript }
    : { state: next!.state, detail: next!.detail, since: Date.now(), transcript };
  try {
    await setStatus(id, status);
  } catch {
    throw new HttpError(404, 'session not found');
  }
  known.set(id, status);
  footerGone.delete(id);
}

// ---------- interrupt detection ----------

const TAIL_BYTES = 64 * 1024;
const FOOTER_TEXT = /esc to interrupt/i;
const FOOTER_LINES = 4;
const FOOTER_GRACE_MS = 3000;
/** Sessions whose footer has shown FOOTER_TEXT at least once (this Claude version shows it). */
const footerSeen = new Set<string>();
/** When a working session's footer was first seen without FOOTER_TEXT. */
const footerGone = new Map<string, number>();

/** Place 2 above: the state the screen proves, and when it began, or null. */
async function fromFooter(id: string, state: StatusState): Promise<{ state: StatusState; since: number } | null> {
  let tail: string;
  try {
    tail = await screenTail(id, FOOTER_LINES);
  } catch {
    return null;
  }
  const now = Date.now();
  if (FOOTER_TEXT.test(tail)) {
    footerSeen.add(id);
    footerGone.delete(id);
    return state === 'needs' ? { state: 'working', since: now } : null;
  }
  if (state !== 'working' || !footerSeen.has(id)) return null;
  const gone = footerGone.get(id);
  if (gone === undefined) {
    footerGone.set(id, now);
    return null;
  }
  return now - gone >= FOOTER_GRACE_MS ? { state: 'waiting', since: gone } : null;
}

/** Time of the interrupt marker if it is the transcript's last user/assistant entry, else null. */
export function interruptedAt(path: string): number | null {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return null;
  }
  let text: string;
  let fromStart: boolean;
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    text = buf.toString('utf8');
    fromStart = len === size;
  } finally {
    closeSync(fd);
  }
  const lines = text.split('\n');
  if (!fromStart) lines.shift(); // cut mid-line
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trim()) continue;
    let entry: { type?: string; timestamp?: string; message?: { content?: unknown } };
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (entry.type !== 'user' && entry.type !== 'assistant') continue; // system, summary, etc.
    if (entry.type !== 'user') return null;
    const c = entry.message?.content;
    const first = typeof c === 'string' ? c : Array.isArray(c) ? (c[0] as { text?: unknown })?.text : undefined;
    if (typeof first !== 'string' || !first.startsWith('[Request interrupted by user')) return null;
    const t = Date.parse(entry.timestamp ?? '');
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/**
 * Sync the cache with what tmux holds and fill in the moments no hook reports (see the top of this
 * file). Mutates and returns the sessions for the list response.
 */
export async function checkInterrupts(sessions: Session[]): Promise<Session[]> {
  const ids = new Set(sessions.map((s) => s.id));
  for (const id of known.keys()) if (!ids.has(id)) forget(id);

  await Promise.all(
    sessions.map(async (s) => {
      // A hook may have written a newer state since list-sessions ran; never overwrite it with an older one.
      const cached = known.get(s.id);
      if (cached && s.status && cached.since > s.status.since) s.status = cached;
      const st = s.status;
      if (!st) return;
      if (st.state !== 'waiting') {
        const at = st.transcript ? interruptedAt(st.transcript) : null;
        // at < since: an older interrupt, from before this turn.
        const next = at !== null && at >= st.since ? { state: 'waiting' as const, since: at } : await fromFooter(s.id, st.state);
        if (next) {
          const status: Status = { state: next.state, detail: '', since: next.since, transcript: st.transcript };
          try {
            await setStatus(s.id, status);
          } catch {
            return; // session vanished mid-list
          }
          s.status = status;
        }
      }
      known.set(s.id, s.status!);
    }),
  );
  return sessions;
}
