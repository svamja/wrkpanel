import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { artifactsOf, listArtifacts } from './artifacts.js';
import { bridge, killAllAttach } from './attach.js';
import { DB_FILE, DEV, DEV_PORT, HOST, ID_RE, PORT, UID_RE, WEB_DIR } from './config.js';
import { closeDb, db } from './db.js';
import { reorder } from './order.js';
import { addProject, isProject, listProjects, removeProject, reorderProjects } from './projects.js';
import {
  listEnded, onHook, reconcile, rename, resumeSession, sessionTodo, sessionView, startSession, syncLive, syncOne, terminate,
} from './sessions.js';
import { claudeTheme, getAppearance, saveAppearance, schemeOf } from './settings.js';
import { checkInterrupts, forget, handleHook } from './status.js';
import { getUsage, reportUsage } from './usage.js';
import { addTodo, GLOBAL, listTodos, removeTodo, startTodo, updateTodo } from './todos.js';
import { addType, listTypes, removeType, setDefaultType, updateType } from './todoTypes.js';
import { HttpError, assertId, init, listSessions, recentFolders, type Session } from './tmux.js';

const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'warn' } });

// ---------- safety without login ----------
// Bound to 127.0.0.1 only. Host must be ours (blocks DNS rebinding). Origin, when sent, must be ours
// (blocks other websites in your browser). WebSocket upgrades and mutating requests must send Origin,
// except POST /api/hooks and /api/usage: Claude's hooks and status line post with curl, which sends none. A browser always sends Origin
// on a cross-site POST, so other websites still can't reach it. The worst a local process can do there
// is set a wrong badge, and it could run tmux directly anyway.

const allowedHosts = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
if (DEV) {
  allowedHosts.add(`localhost:${DEV_PORT}`);
  allowedHosts.add(`127.0.0.1:${DEV_PORT}`);
}

function originOk(origin: string): boolean {
  try {
    const u = new URL(origin);
    return u.protocol === 'http:' && allowedHosts.has(u.host);
  } catch {
    return false;
  }
}

app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
  if (!allowedHosts.has(req.headers.host ?? '')) {
    return reply.code(403).send({ error: 'forbidden host' });
  }
  const origin = req.headers.origin;
  const isUpgrade = req.headers.upgrade?.toLowerCase() === 'websocket';
  const mutating = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
  const hook = req.method === 'POST' && (req.routeOptions.url === '/api/hooks' || req.routeOptions.url === '/api/usage');
  if (origin !== undefined ? !originOk(origin) : isUpgrade || (mutating && !hook)) {
    return reply.code(403).send({ error: 'forbidden origin' });
  }
});

app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
  if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
  if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
  app.log.error(err);
  return reply.code(500).send({ error: err.message || 'internal error' });
});

// ---------- API ----------

await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });

/** Live sessions, with their records brought up to date (uid and todo filled in). */
async function liveSessions(): Promise<Session[]> {
  return reconcile(await listSessions());
}

/** The live session with this id, or undefined. */
async function findSession(id: string): Promise<Session | undefined> {
  return (await liveSessions()).find((s) => s.id === id);
}

/**
 * Keep the artifact links of one session after each turn (Stop hook), so links are kept even when the
 * page is never open while the session runs. Never throws.
 */
async function syncAfterTurn(id: string): Promise<void> {
  try {
    const s = await findSession(id);
    if (s) await syncOne(s);
  } catch (err) {
    app.log.warn(err);
  }
}

// One call fills the whole list page: projects, and the sessions, todos and artifacts grouped under them.
app.get('/api/sessions', async () => {
  const projects = listProjects();
  const paths = new Set(projects.map((p) => p.path));
  const sessions = await checkInterrupts(await liveSessions());
  try {
    await syncLive(sessions);
  } catch (err) {
    app.log.warn(err); // artifact links are extra: never fail the list over them
  }
  return {
    home: homedir(),
    projects,
    sessions: sessions.map((s) => ({ ...s, artifacts: artifactsOf(s.uid) })),
    // A removed project's todos wait in the database; global ones (project '') show on their own.
    todos: listTodos().filter((t) => t.project === GLOBAL || paths.has(t.project)),
    // Every artifact ever linked, with the folders it came from; the page puts each under its project.
    artifacts: listArtifacts(),
  };
});

// The terminal view's Artifacts button: this session's links, read fresh from its transcript.
app.get<{ Params: { id: string } }>('/api/sessions/:id/artifacts', async (req) => {
  assertId(req.params.id);
  const s = await findSession(req.params.id);
  if (!s) throw new HttpError(404, 'session not found');
  await syncOne(s);
  return { artifacts: artifactsOf(s.uid) };
});

// Ended sessions (newest first), optionally only those belonging to one project; the project page's
// "Ended" list. `total` counts all of them, past the limit too.
app.get<{ Querystring: { project?: string; limit?: string } }>('/api/history', async (req) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const { sessions, total } = listEnded(req.query.project || undefined, limit);
  return { sessions: sessions.map((s) => ({ ...s, artifacts: artifactsOf(s.uid) })), total };
});

function assertUid(uid: string): void {
  if (!UID_RE.test(uid)) throw new HttpError(400, 'invalid session uid');
}

// One session record and its conversations, read from Claude's transcripts: the read-only view of an
// ended session (/h/<uid>). A running one says so, and the page switches to its terminal.
app.get<{ Params: { uid: string } }>('/api/history/:uid', async (req) => {
  assertUid(req.params.uid);
  return { ...(await sessionView(req.params.uid)), artifacts: artifactsOf(req.params.uid), home: homedir() };
});

// Resume an ended session: `claude --resume` on one of its conversations (default: the last one
// written to), under the same record, in a new tmux session.
// `scheme`: as for a new session, for Claude's theme.
app.post<{ Params: { uid: string }; Body: { conversation?: unknown; scheme?: unknown } }>('/api/history/:uid/resume', async (req, reply) => {
  assertUid(req.params.uid);
  const theme = claudeTheme(getAppearance(), schemeOf(req.body?.scheme));
  const session = await resumeSession(req.params.uid, req.body?.conversation, theme);
  forget(session.id); // an id can be reused after its old session ended
  return reply.code(201).send(session);
});

// Claude Code hooks (claude-hooks.json) post their JSON input here. PostToolUse input includes the
// tool's output, which can be large, hence the body limit.
app.post<{ Querystring: { id?: string } }>('/api/hooks', { bodyLimit: 64 * 1024 * 1024 }, async (req, reply) => {
  const id = req.query.id ?? '';
  await handleHook(id, req.body);
  onHook(id, req.body); // the session record: conversation, transcript, exit hint
  // A turn ended: pick up the artifacts it published, in the background (the hook is waiting on us).
  const event = (req.body as { hook_event_name?: unknown } | null)?.hook_event_name;
  if (event === 'Stop' || event === 'StopFailure') void syncAfterTurn(id);
  return reply.code(204).send();
});

// wrkpanel's status line (claude-hooks.json) posts its input here: plan usage for the meter on top.
app.post('/api/usage', { bodyLimit: 1024 * 1024 }, async (req, reply) => {
  reportUsage(req.body);
  return reply.code(204).send();
});

app.get('/api/usage', async () => getUsage());

app.patch<{ Params: { id: string }; Body: { name?: unknown } }>('/api/sessions/:id', async (req) => {
  const name = await rename(req.params.id, req.body?.name);
  return { id: req.params.id, name };
});

// The todo a session was started from (ⓘ on its card). 404 when it wasn't started from one.
app.get<{ Params: { id: string } }>('/api/sessions/:id/todo', async (req) => {
  const todo = await sessionTodo(req.params.id);
  if (!todo) throw new HttpError(404, 'session was not started from a task');
  return todo;
});

app.delete<{ Params: { id: string } }>('/api/sessions/:id', async (req, reply) => {
  await terminate(req.params.id); // last artifact sync, kill, record ended
  return reply.code(204).send();
});

app.post<{ Body: { path?: unknown } }>('/api/projects', async (req, reply) => {
  return reply.code(201).send(addProject(req.body?.path));
});

// Drag and drop on the list page: every project's path, in the new order.
app.put<{ Body: { paths?: unknown } }>('/api/projects/order', async (req, reply) => {
  reorderProjects(req.body?.paths);
  return reply.code(204).send();
});

// The path goes in the query: a DELETE body is unusual enough that some clients drop it.
// An empty session in a project: Claude starts with no first message, named "untitled <yyyy-mm-dd>"
// (local date). Its card goes first in the project. `scheme`: as for a task, for Claude's theme.
app.post<{ Body: { path?: unknown; scheme?: unknown } }>('/api/projects/session', async (req, reply) => {
  const path = req.body?.path;
  if (!isProject(path)) throw new HttpError(400, 'not one of your projects');
  const d = new Date();
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const theme = claudeTheme(getAppearance(), schemeOf(req.body?.scheme));
  const session = await startSession({ name: `untitled ${date}`, cwd: path, front: true, theme });
  forget(session.id); // an id can be reused after its old session ended
  return reply.code(201).send(session);
});

app.delete<{ Querystring: { path?: string } }>('/api/projects', async (req, reply) => {
  removeProject(req.query.path);
  return reply.code(204).send();
});

type TodoBody = { project?: unknown; title?: unknown; text?: unknown; type?: unknown; recurring?: unknown; model?: unknown };

// `project`: one of your projects, or '' for a global task (always recurring; it starts in any project).
app.post<{ Body: TodoBody }>('/api/todos', async (req, reply) => reply.code(201).send(addTodo(req.body ?? {})));

// `project` given moves the task: to another project, or to global ('').

app.patch<{ Params: { id: string }; Body: TodoBody }>('/api/todos/:id', async (req) => updateTodo(req.params.id, req.body ?? {}));

app.delete<{ Params: { id: string } }>('/api/todos/:id', async (req, reply) => {
  removeTodo(req.params.id);
  return reply.code(204).send();
});

// ▶: start a session from the todo (todo text = first prompt); the todo is removed, unless it is recurring.
// `scheme` ('dark' | 'light'): what the page shows, for Claude's theme (settings.ts claudeTheme()).
// `project`: the project a global task starts in (required for one).
app.post<{ Params: { id: string }; Body: { scheme?: unknown; project?: unknown } }>('/api/todos/:id/start', async (req, reply) => {
  const session = await startTodo(req.params.id, claudeTheme(getAppearance(), schemeOf(req.body?.scheme)), req.body?.project);
  forget(session.id);
  return reply.code(201).send(session);
});

// Todo types: prebuilt instructions (and a start mode) that go with a todo. The todo dialog's Type
// list and the Todo types dialog read them here; the 2 s list refresh carries only each todo's type name.
type TypeBody = { name?: unknown; instructions?: unknown; mode?: unknown; isDefault?: unknown };

app.get('/api/todo-types', async () => ({ types: listTypes() }));

app.post<{ Body: TypeBody }>('/api/todo-types', async (req, reply) => reply.code(201).send(addType(req.body ?? {})));

// The type new todos get: { id } (null or '' for none).
app.put<{ Body: { id?: unknown } }>('/api/todo-types/default', async (req, reply) => {
  setDefaultType(req.body?.id ?? null);
  return reply.code(204).send();
});

app.patch<{ Params: { id: string }; Body: TypeBody }>('/api/todo-types/:id', async (req) => updateType(req.params.id, req.body ?? {}));

// Its todos move to None.
app.delete<{ Params: { id: string } }>('/api/todo-types/:id', async (req, reply) => {
  removeType(req.params.id);
  return reply.code(204).send();
});

// Drag and drop on the list page: one project's cards (session uids and todo ids) in their new order.
app.put<{ Body: { keys?: unknown } }>('/api/order', async (req, reply) => {
  reorder(req.body?.keys);
  return reply.code(204).send();
});

// Appearance (settings.ts): the terminal's presets, font and cursor, and Claude's theme for new sessions.
app.get('/api/settings/appearance', async () => getAppearance());

app.put('/api/settings/appearance', async (req) => saveAppearance(req.body));

app.get('/api/folders', async () => ({ home: homedir(), folders: recentFolders() }));

app.get<{ Params: { id: string }; Querystring: { cols?: string; rows?: string } }>(
  '/ws/:id',
  { websocket: true },
  (socket, req) => {
    const { id } = req.params;
    if (!ID_RE.test(id)) {
      socket.close(1008, 'invalid session id');
      return;
    }
    bridge(socket, id, req.query.cols, req.query.rows).catch((err) => {
      app.log.error(err);
      socket.close(1011, 'attach failed');
    });
  },
);

// ---------- static page (built) ----------

if (!DEV) {
  if (!existsSync(WEB_DIR)) {
    console.error('wrkpanel: dist/web is missing. Run `npm run build` first (or `npm run dev`).');
    process.exit(1);
  }
  await app.register(fastifyStatic, { root: WEB_DIR, wildcard: false });
  // SPA fallback: /s/<id> and other client routes get index.html.
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/ws/')) {
      return reply.type('text/html').sendFile('index.html');
    }
    return reply.code(404).send({ error: 'not found' });
  });
}

// ---------- start ----------

function openBrowser(url: string): void {
  const cmd = platform() === 'darwin' ? 'open' : 'xdg-open';
  execFile(cmd, [url], () => {});
}

async function main(): Promise<void> {
  try {
    const info = await init();
    console.log(`wrkpanel: ${info.tmuxVersion} (${info.tmux}), claude at ${info.claude}`);
  } catch (err) {
    console.error(`wrkpanel: ${(err as Error).message}`);
    process.exit(1);
  }

  try {
    db(); // opens the database; the first start imports the old JSON files
    await liveSessions(); // records for sessions started before this one; end those that went away meanwhile
  } catch (err) {
    console.error(`wrkpanel: could not open ${DB_FILE}: ${(err as Error).message}`);
    process.exit(1);
  }

  try {
    await app.listen({ host: HOST, port: PORT });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    console.error(
      code === 'EADDRINUSE'
        ? `wrkpanel: port ${PORT} is already in use (is wrkpanel already running?)`
        : `wrkpanel: ${(err as Error).message}`,
    );
    process.exit(1);
  }

  const url = DEV ? `http://localhost:${DEV_PORT}` : `http://localhost:${PORT}`;
  console.log(`wrkpanel: listening on http://${HOST}:${PORT}${DEV ? ` (dev page: ${url})` : ''}`);
  if (process.argv.includes('--open')) openBrowser(url);

  const shutdown = async () => {
    killAllAttach(); // detach views only; tmux sessions keep running
    await app.close();
    closeDb();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

await main();
