import { basename } from 'node:path';
import { db } from './db.js';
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

/** Projects sorted by name (then path). */
export function listProjects(): Project[] {
  return (db().prepare('SELECT path, name, added FROM projects').all() as unknown as Project[]).sort(
    (a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path),
  );
}

export function isProject(path: unknown): boolean {
  return typeof path === 'string' && db().prepare('SELECT 1 FROM projects WHERE path = ?').get(path) !== undefined;
}

export function addProject(input: unknown): Project {
  const path = folderPath(input);
  if (isProject(path)) throw new HttpError(409, `already a project: ${path}`);
  const project: Project = { path, name: basename(path) || path, added: Date.now() };
  db().prepare('INSERT INTO projects (path, name, added) VALUES (?, ?, ?)').run(project.path, project.name, project.added);
  return project;
}

/** Forget a project. Its sessions keep running and show under "Other folders". */
export function removeProject(input: unknown): void {
  if (typeof input !== 'string') throw new HttpError(400, 'path is required');
  const { changes } = db().prepare('DELETE FROM projects WHERE path = ?').run(input);
  if (!changes) throw new HttpError(404, 'project not found');
}
