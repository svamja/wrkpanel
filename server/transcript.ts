import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import { createInterface } from 'node:readline';

/**
 * A Claude conversation, read back from its transcript (.jsonl) for the read-only view of an ended
 * session. The terminal screen is gone with its tmux session; the transcript stays on disk (until
 * Claude prunes it after `cleanupPeriodDays`).
 *
 *   user entry:      message.content is a string (your prompt), or blocks: tool_result {content, is_error}
 *   assistant entry: one line per content block: text, tool_use {name, input}, thinking (not shown)
 *
 * Entries marked isMeta (injected context) or isSidechain (subagents) are left out. Like the rest of
 * the transcript handling, this follows Claude Code's internal format: see the README's Compatibility.
 */

export type Block =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; name: string; summary: string }
  | { kind: 'result'; text: string; error: boolean };

export interface Msg {
  role: 'user' | 'assistant';
  /** Unix ms of its first entry (0 when the entry had no timestamp). */
  at: number;
  blocks: Block[];
}

export interface ConversationText {
  /** false: the transcript file is gone (Claude pruned it, or it was deleted). */
  exists: boolean;
  messages: Msg[];
  /** Older blocks were left out: only the last MAX_BLOCKS are kept. */
  truncated: boolean;
}

/** Characters kept of one text block or tool result. */
const MAX_TEXT = 8 * 1024;
/** Blocks kept of one conversation, the latest. */
const MAX_BLOCKS = 2000;
const MAX_SUMMARY = 200;
/** Input fields that say what a tool call did, most telling first. */
const SUMMARY_KEYS = ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt'];

function cut(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function toolSummary(input: unknown): string {
  if (typeof input !== 'object' || input === null) return '';
  const rec = input as Record<string, unknown>;
  for (const k of SUMMARY_KEYS) {
    const v = rec[k];
    if (typeof v === 'string' && v.trim()) return cut(v.trim().replace(/\s+/g, ' '), MAX_SUMMARY);
  }
  try {
    return cut(JSON.stringify(input), MAX_SUMMARY);
  } catch {
    return '';
  }
}

/** A tool result's content: a string, or blocks of text (and images, which are named only). */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b: { type?: unknown; text?: unknown }) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : b?.type === 'image' ? '[image]' : ''))
    .filter(Boolean)
    .join('\n');
}

interface Entry {
  type?: unknown;
  isMeta?: unknown;
  isSidechain?: unknown;
  timestamp?: unknown;
  message?: { content?: unknown };
}

function blocksOf(e: Entry): Block[] {
  const content = e.message?.content;
  if (typeof content === 'string') return content.trim() ? [{ kind: 'text', text: cut(content, MAX_TEXT) }] : [];
  if (!Array.isArray(content)) return [];
  const out: Block[] = [];
  for (const b of content as Record<string, unknown>[]) {
    if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) out.push({ kind: 'text', text: cut(b.text, MAX_TEXT) });
    else if (b?.type === 'tool_use') out.push({ kind: 'tool', name: typeof b.name === 'string' ? b.name : 'tool', summary: toolSummary(b.input) });
    else if (b?.type === 'tool_result') out.push({ kind: 'result', text: cut(resultText(b.content), MAX_TEXT), error: b.is_error === true });
  }
  return out;
}

/** The conversation in a transcript, as messages; consecutive entries of one role are merged. */
export async function readConversation(path: string): Promise<ConversationText> {
  try {
    await access(path);
  } catch {
    return { exists: false, messages: [], truncated: false };
  }
  const messages: Msg[] = [];
  let blocks = 0;
  const lines = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
    let e: Entry;
    try {
      e = JSON.parse(line) as Entry;
    } catch {
      continue; // a line Claude was still writing
    }
    if ((e.type !== 'user' && e.type !== 'assistant') || e.isMeta === true || e.isSidechain === true) continue;
    const found = blocksOf(e);
    if (!found.length) continue;
    const last = messages[messages.length - 1];
    // A tool result belongs to the assistant's turn that called the tool: show it there.
    const role = e.type === 'user' && found.every((b) => b.kind === 'result') ? 'assistant' : e.type;
    if (last?.role === role) last.blocks.push(...found);
    else messages.push({ role, at: typeof e.timestamp === 'string' ? Date.parse(e.timestamp) || 0 : 0, blocks: found });
    blocks += found.length;
  }
  let truncated = false;
  // Keep the latest MAX_BLOCKS: drop whole messages from the front, then trim the first one kept.
  while (blocks > MAX_BLOCKS && messages.length) {
    truncated = true;
    const first = messages[0];
    const extra = blocks - MAX_BLOCKS;
    if (first.blocks.length <= extra) {
      messages.shift();
      blocks -= first.blocks.length;
    } else {
      first.blocks.splice(0, extra);
      blocks -= extra;
    }
  }
  return { exists: true, messages, truncated };
}
