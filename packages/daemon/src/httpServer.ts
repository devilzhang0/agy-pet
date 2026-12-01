import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import type { DesktopWindowLauncher } from './desktopLauncher.js';
import { PERSONA_CATALOG } from './personas.js';
import { discoverPetPacks, isSafeRelativeAsset } from './petRegistry.js';
import {
  ControlActionSchema,
  HookEventPayloadSchema,
  WindowActionSchema,
  ZipChunkSchema,
  ZipCommitSchema,
} from './schemas.js';
import type { PetStateMachine } from './stateMachine.js';
import type { PetHouseDashboardPayload } from './types.js';
import { commitStagedZip, stageZipChunk } from './zipImporter.js';

const MIME_BY_EXT: Record<string, string> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function setCorsHeaders(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  setCorsHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('Payload too large');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text.trim().length > 0 ? (JSON.parse(text) as unknown) : {};
}

export interface DaemonHttpHandle {
  mode: 'primary' | 'client-proxy';
  baseUrl: string;
  close: () => Promise<void>;
}

export async function startDaemonHttpServer(opts: {
  port: number;
  pluginRoot: string;
  dataDir: string;
  machine: PetStateMachine;
  launcher?: DesktopWindowLauncher;
}): Promise<DaemonHttpHandle> {
  const baseUrl = `http://127.0.0.1:${opts.port}`;
  const sseClients = new Set<ServerResponse>();

  opts.launcher?.attachShutdownNotifier(() => {
    for (const client of sseClients) {
      client.write('event: shutdown\ndata: {}\n\n');
    }
  });

  const unsubscribe = opts.machine.subscribe((snapshot) => {
    const payload = `data: ${JSON.stringify(snapshot)}\n\n`;
    for (const client of sseClients) {
      client.write(payload);
    }
  });

  const heartbeat = setInterval(() => {
    for (const client of sseClients) {
      client.write(': ping\n\n');
    }
  }, 15000);
  heartbeat.unref();

  const server: Server = createServer(async (req, res) => {
    try {
      setCorsHeaders(res);
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      const url = new URL(req.url ?? '/', baseUrl);
      await routeRequest(req, res, url, opts, baseUrl, sseClients);
    } catch (err) {
      console.error('[DaemonHttp] Request error:', err);
      if (!res.headersSent) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'Bad request' });
      }
    }
  });

  return new Promise<DaemonHttpHandle>((resolvePromise, rejectPromise) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        clearInterval(heartbeat);
        unsubscribe();
        resolvePromise({
          mode: 'client-proxy',
          baseUrl,
          close: async () => undefined,
        });
        return;
      }
      rejectPromise(err);
    });

    server.listen(opts.port, '127.0.0.1', () => {
      resolvePromise({
        mode: 'primary',
        baseUrl,
        close: () =>
          new Promise<void>((done) => {
            clearInterval(heartbeat);
            unsubscribe();
            for (const client of sseClients) {
              client.end();
            }
            sseClients.clear();
            server.close(() => done());
          }),
      });
    });
  });
}

function buildDashboardPayload(
  opts: { pluginRoot: string; dataDir: string; machine: PetStateMachine },
  baseUrl: string,
): PetHouseDashboardPayload {
  opts.machine.updatePacks(discoverPetPacks(opts.pluginRoot, opts.dataDir, baseUrl));
  return {
    snapshot: opts.machine.getSnapshot(),
    weeklyReport: opts.machine.getWeeklyReport(),
    personas: PERSONA_CATALOG,
  };
}

async function routeRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  opts: {
    pluginRoot: string;
    dataDir: string;
    machine: PetStateMachine;
    launcher?: DesktopWindowLauncher;
  },
  baseUrl: string,
  sseClients: Set<ServerResponse>,
): Promise<void> {
  if (req.method === 'GET' && url.pathname === '/api/health') {
    sendJson(res, 200, { ok: true });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/state') {
    opts.machine.updatePacks(discoverPetPacks(opts.pluginRoot, opts.dataDir, baseUrl));
    sendJson(res, 200, opts.machine.getSnapshot());
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/dashboard') {
    sendJson(res, 200, buildDashboardPayload(opts, baseUrl));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/sprite-data') {
    serveSpriteDataUri(res, url.searchParams.get('petId') ?? '', opts, baseUrl);
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify(opts.machine.getSnapshot())}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/hook') {
    const parsed = HookEventPayloadSchema.safeParse(await readJsonBody(req, 65536));
    if (!parsed.success) {
      sendJson(res, 400, { ok: false, error: 'Invalid hook payload' });
      return;
    }
    const snap = opts.machine.handleHookEvent(parsed.data);
    sendJson(res, 200, { ok: true, state: snap.state });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/control') {
    const parsed = ControlActionSchema.safeParse(await readJsonBody(req, 65536));
    if (!parsed.success) {
      sendJson(res, 400, { ok: false, error: 'Invalid control payload' });
      return;
    }
    handleControlAction(res, parsed.data, opts, baseUrl);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/window') {
    const parsed = WindowActionSchema.parse(await readJsonBody(req, 16384));
    if (!opts.launcher) {
      sendJson(res, 200, { ok: true, reason: 'No window launcher attached in headless mode.' });
      return;
    }
    const outcome =
      parsed.action === 'hide'
        ? opts.launcher.stop()
        : parsed.action === 'relaunch'
          ? opts.launcher.relaunch()
          : opts.launcher.launch();
    sendJson(res, 200, {
      ok: true,
      reason: outcome.reason,
      dashboard: buildDashboardPayload(opts, baseUrl),
    });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/zip/chunk') {
    const parsed = ZipChunkSchema.parse(await readJsonBody(req));
    stageZipChunk(parsed.uploadId, parsed.chunkIndex, parsed.base64Data);
    sendJson(res, 200, { ok: true });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/zip/commit') {
    const parsed = ZipCommitSchema.parse(await readJsonBody(req));
    const manifest = commitStagedZip(parsed.uploadId, parsed.totalChunks);
    opts.machine.updatePacks(discoverPetPacks(opts.pluginRoot, opts.dataDir, baseUrl));
    opts.machine.switchSkin(manifest.id);
    sendJson(res, 200, {
      ok: true,
      importedPet: manifest,
      dashboard: buildDashboardPayload(opts, baseUrl),
    });
    return;
  }
  if (req.method === 'GET' && url.pathname.startsWith('/pets/')) {
    servePetStaticAsset(res, url.pathname, opts.machine);
    return;
  }
  sendJson(res, 404, { ok: false, error: 'Not found' });
}

function serveSpriteDataUri(
  res: ServerResponse,
  petId: string,
  opts: { pluginRoot: string; dataDir: string; machine: PetStateMachine },
  baseUrl: string,
): void {
  opts.machine.updatePacks(discoverPetPacks(opts.pluginRoot, opts.dataDir, baseUrl));
  const pack = opts.machine.getSnapshot().availablePets.find((p) => p.id === petId);
  if (!pack) {
    sendJson(res, 404, { ok: false, error: 'Pet not found' });
    return;
  }
  const fullPath = join(pack.directoryPath, pack.spritesheetPath);
  if (!existsSync(fullPath)) {
    sendJson(res, 404, { ok: false, error: 'Sprite file missing' });
    return;
  }
  const rawBytes = readFileSync(fullPath);
  const mime = MIME_BY_EXT[extname(fullPath).toLowerCase()] ?? 'image/png';
  const dataUri =
    rawBytes.byteLength <= 700 * 1024
      ? `data:${mime};base64,${rawBytes.toString('base64')}`
      : pack.spriteUrl;
  sendJson(res, 200, { ok: true, petId: pack.id, dataUri, httpUrl: pack.spriteUrl });
}

function handleControlAction(
  res: ServerResponse,
  cmd: ReturnType<typeof ControlActionSchema.parse>,
  opts: { pluginRoot: string; dataDir: string; machine: PetStateMachine },
  baseUrl: string,
): void {
  opts.machine.updatePacks(discoverPetPacks(opts.pluginRoot, opts.dataDir, baseUrl));
  if (cmd.action === 'switch_skin') {
    const snap = opts.machine.switchSkin(cmd.petId);
    if (!snap) {
      sendJson(res, 404, { ok: false, error: `Unknown petId: ${cmd.petId}` });
      return;
    }
    sendJson(res, 200, { ok: true, snapshot: snap, dashboard: buildDashboardPayload(opts, baseUrl) });
    return;
  }
  if (cmd.action === 'set_state') {
    const snap = opts.machine.transition(
      cmd.state,
      cmd.bubbleText ?? `✨ ${cmd.state}`,
      cmd.durationMs ?? 5000,
      'idle',
    );
    sendJson(res, 200, { ok: true, snapshot: snap, dashboard: buildDashboardPayload(opts, baseUrl) });
    return;
  }
  if (cmd.action === 'spawn_demo_clones') {
    const snap = opts.machine.triggerDemoClones();
    sendJson(res, 200, { ok: true, snapshot: snap, dashboard: buildDashboardPayload(opts, baseUrl) });
    return;
  }
  if (cmd.action === 'pomodoro') {
    const snap = opts.machine.controlPomodoro(cmd.mode, cmd.minutes);
    sendJson(res, 200, { ok: true, snapshot: snap, dashboard: buildDashboardPayload(opts, baseUrl) });
    return;
  }
  if (cmd.action === 'dismiss_actionable') {
    const snap = opts.machine.dismissActionableBubble();
    sendJson(res, 200, { ok: true, snapshot: snap, dashboard: buildDashboardPayload(opts, baseUrl) });
    return;
  }
  const snap = opts.machine.updatePrefs(cmd);
  sendJson(res, 200, { ok: true, snapshot: snap, dashboard: buildDashboardPayload(opts, baseUrl) });
}

function servePetStaticAsset(
  res: ServerResponse,
  pathname: string,
  machine: PetStateMachine,
): void {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length !== 3) {
    sendJson(res, 400, { ok: false, error: 'Invalid asset path' });
    return;
  }
  const petId = decodeURIComponent(parts[1] ?? '');
  const fileName = decodeURIComponent(parts[2] ?? '');
  const pack = machine.getSnapshot().availablePets.find((p) => p.id === petId);
  if (!pack || !isSafeRelativeAsset(pack.directoryPath, fileName)) {
    sendJson(res, 404, { ok: false, error: 'Asset not found' });
    return;
  }
  const fullPath = join(pack.directoryPath, fileName);
  if (!existsSync(fullPath)) {
    sendJson(res, 404, { ok: false, error: 'File missing' });
    return;
  }
  const mime = MIME_BY_EXT[extname(fullPath).toLowerCase()] ?? 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'public, max-age=60' });
  createReadStream(fullPath).pipe(res);
}
