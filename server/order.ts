import { transaction, db } from './db.js';
import { HttpError } from './tmux.js';

/**
 * Card order on the list page. Sessions and todos of a project share one order, kept as `pos` on the
 * session record and on the todo, lowest first. A new card gets its creation time (so it goes last),
 * a started todo's session goes first (frontPos below), and otherwise only drag and drop (reorder
 * below) changes it.
 */

const UID_RE = /^s-[0-9a-f]{12}$/;
const TODO_ID_RE = /^t-[0-9a-f]{12}$/;
/** More cards than one project would ever show; keeps a bad request small. */
const MAX_KEYS = 1000;

/**
 * A pos before every card there is: the lowest pos of all sessions and todos, less one. All projects
 * share the scale and the page only compares cards within a project, so this puts a card first in its
 * own project and moves no other card.
 */
export function frontPos(): number {
  const row = db()
    .prepare('SELECT MIN(pos) AS min FROM (SELECT pos FROM sessions UNION ALL SELECT pos FROM todos)')
    .get() as { min: number | null };
  return row.min === null ? 0 : row.min - 1;
}

/**
 * Put cards in this order: `keys` are session uids (`s-…`) and todo ids (`t-…`), first card first,
 * normally one project's cards. They get pos 1, 2, 3…, which sorts them before any card created later.
 * Keys that no longer exist (a todo just started or deleted) are skipped.
 */
export function reorder(keys: unknown): void {
  if (!Array.isArray(keys) || keys.length > MAX_KEYS) throw new HttpError(400, `keys must be a list of at most ${MAX_KEYS} ids`);
  for (const k of keys) {
    if (typeof k !== 'string' || !(UID_RE.test(k) || TODO_ID_RE.test(k))) throw new HttpError(400, 'invalid card id');
  }
  if (new Set(keys).size !== keys.length) throw new HttpError(400, 'duplicate card id');
  const session = db().prepare('UPDATE sessions SET pos = ? WHERE uid = ?');
  const todo = db().prepare('UPDATE todos SET pos = ? WHERE id = ?');
  transaction(() => {
    (keys as string[]).forEach((k, i) => (k.startsWith('s-') ? session : todo).run(i + 1, k));
  });
}
