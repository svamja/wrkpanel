import { basename } from 'node:path';
import { db, transaction } from './db.js';
import { HttpError, folderPath } from './tmux.js';

/**
 * Projects are folders you added to wrkpanel. Sessions are grouped under the project whose folder
 * holds their cwd. Unlike sessions they outlive tmux, so they live in wrkpanel's database (db.ts),
 * not in tmux options.
 */
export interface Project {
  /** Absolute path, no trailing slash. Also the project's identity. */
  path: string;
  /** Shown as the group heading: the folder's basename. */
  name: string;
  /** Unix ms */
  added: number;
}

/** More projects than anyone would add; keeps a bad request small. */
const MAX_PROJECTS = 1000;

/**
 * Projects in list-page order: by `pos`, lowest first. A new project goes last and only drag and drop
 * (reorderProjects below) changes the order.
 */
export function listProjects(): Project[] {
  return db().prepare('SELECT path, name, added FROM projects ORDER BY pos, added, path').all() as unknown as Project[];
}

export function isProject(path: unknown): boolean {
  return typeof path === 'string' && db().prepare('SELECT 1 FROM projects WHERE path = ?').get(path) !== undefined;
}

export function addProject(input: unknown): Project {
  const path = folderPath(input);
  if (isProject(path)) throw new HttpError(409, `already a project: ${path}`);
  const project: Project = { path, name: basename(path) || path, added: Date.now() };
  db()
    .prepare('INSERT INTO projects (path, name, added, pos) VALUES (?, ?, ?, (SELECT COALESCE(MAX(pos), 0) + 1 FROM projects))')
    .run(project.path, project.name, project.added);
  return project;
}

/** Forget a project. Its sessions keep running and show under "Other folders". */
export function removeProject(input: unknown): void {
  if (typeof input !== 'string') throw new HttpError(400, 'path is required');
  const { changes } = db().prepare('DELETE FROM projects WHERE path = ?').run(input);
  if (!changes) throw new HttpError(404, 'project not found');
}

/**
 * Put projects in this order: `paths` first, in the order given, then any project they leave out (one
 * added from another tab meanwhile) in its current order. Paths that are no longer projects are skipped.
 * Every project gets pos 1, 2, 3…
 */
export function reorderProjects(paths: unknown): void {
  if (!Array.isArray(paths) || paths.length > MAX_PROJECTS) throw new HttpError(400, `paths must be a list of at most ${MAX_PROJECTS} paths`);
  if (paths.some((p) => typeof p !== 'string')) throw new HttpError(400, 'invalid project path');
  if (new Set(paths).size !== paths.length) throw new HttpError(400, 'duplicate project path');
  transaction(() => {
    const current = listProjects().map((p) => p.path);
    const known = new Set(current);
    const given = (paths as string[]).filter((p) => known.has(p));
    const rest = current.filter((p) => !given.includes(p));
    const set = db().prepare('UPDATE projects SET pos = ? WHERE path = ?');
    [...given, ...rest].forEach((p, i) => set.run(i + 1, p));
  });
}
