import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { bridge, killAllAttach } from './attach.js';
import { DEV, DEV_PORT, HOST, ID_RE, PORT, WEB_DIR } from './config.js';
import { addProject, listProjects, removeProject } from './projects.js';
import { checkInterrupts, forget, handleHook } from './status.js';
import { HttpError, createSession, init, killSession, listSessions, recentFolders, renameSession, type CreateInput } from './tmux.js';

const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'warn' } });

// ---------- safety without login ----------
// Bound to 127.0.0.1 only. Host must be ours (blocks DNS rebinding). Origin, when sent, must be ours
// (blocks other websites in your browser). WebSocket upgrades and mutating requests must send Origin,
// except POST /api/hooks: Claude's hooks post with curl, which sends none. A browser always sends Origin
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
  const hook = req.method === 'POST' && req.routeOptions.url === '/api/hooks';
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

// One call fills the whole list page: projects and the sessions grouped under them.
app.get('/api/sessions', async () => ({
  home: homedir(),
  projects: listProjects(),
  sessions: await checkInterrupts(await listSessions()),
}));

app.post('/api/sessions', async (req, reply) => {
  const session = await createSession((req.body ?? {}) as CreateInput);
  forget(session.id); // an id can be reused after its old session ended
  return reply.code(201).send(session);
});

// Claude Code hooks (claude-hooks.json) post their JSON input here. PostToolUse input includes the
// tool's output, which can be large, hence the body limit.
app.post<{ Querystring: { id?: string } }>('/api/hooks', { bodyLimit: 64 * 1024 * 1024 }, async (req, reply) => {
  await handleHook(req.query.id ?? '', req.body);
  return reply.code(204).send();
});

app.patch<{ Params: { id: string }; Body: { name?: unknown } }>('/api/sessions/:id', async (req) => {
  const name = await renameSession(req.params.id, req.body?.name);
  return { id: req.params.id, name };
});

app.delete<{ Params: { id: string } }>('/api/sessions/:id', async (req, reply) => {
  await killSession(req.params.id);
  return reply.code(204).send();
});

app.post<{ Body: { path?: unknown } }>('/api/projects', async (req, reply) => {
  return reply.code(201).send(addProject(req.body?.path));
});

// The path goes in the query: a DELETE body is unusual enough that some clients drop it.
app.delete<{ Querystring: { path?: string } }>('/api/projects', async (req, reply) => {
  removeProject(req.query.path);
  return reply.code(204).send();
});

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
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

await main();
