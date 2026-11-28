import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { PROJECTS_FILE } from './config.js';
import { HttpError, folderPath } from './tmux.js';

/**
 * Projects are folders you added to wrkpanel. Sessions are grouped under the project whose folder
 * holds their cwd. Unlike sessions they outlive tmux, so they live in a JSON file
 * (~/.config/wrkpanel/projects.json), not in tmux options.
 */
export interface Project {
  /** Absolute path, no trailing slash. Also the project's identity. */
  path: string;
  /** Shown as the group heading: the folder's basename. */
  name: string;
  /** Unix ms */
  added: number;
}

function load(): Project[] {
  try {
    const data = JSON.parse(readFileSync(PROJECTS_FILE, 'utf8')) as { projects?: unknown };
    if (!Array.isArray(data.projects)) return [];
    return data.projects.filter(
      (p): p is Project => typeof p?.path === 'string' && typeof p?.name === 'string' && typeof p?.added === 'number',
    );
  } catch {
    return []; // no file yet, or unreadable
  }
}

function save(projects: Project[]): void {
  mkdirSync(dirname(PROJECTS_FILE), { recursive: true });
  const tmp = `${PROJECTS_FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ projects }, null, 2) + '\n');
  renameSync(tmp, PROJECTS_FILE); // atomic: a crash never leaves half a file
}

/** Projects sorted by name (then path). */
export function listProjects(): Project[] {
  return load().sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
}

export function addProject(input: unknown): Project {
  const path = folderPath(input);
  const projects = load();
  if (projects.some((p) => p.path === path)) throw new HttpError(409, `already a project: ${path}`);
  const project: Project = { path, name: basename(path) || path, added: Date.now() };
  save([...projects, project]);
  return project;
}

/** Forget a project. Its sessions keep running and show under "Other folders". */
export function removeProject(input: unknown): void {
  if (typeof input !== 'string') throw new HttpError(400, 'path is required');
  const projects = load();
  const rest = projects.filter((p) => p.path !== input);
  if (rest.length === projects.length) throw new HttpError(404, 'project not found');
  save(rest);
}
