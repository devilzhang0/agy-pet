import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { DesktopWindowLauncher } from './desktopLauncher.js';
import { startDaemonHttpServer } from './httpServer.js';
import { registerPetHouseMcpApp } from './mcpAppServer.js';
import { PET_PERSONAS } from './personas.js';
import { discoverPetPacks } from './petRegistry.js';
import { PetStateMachine } from './stateMachine.js';
import { PET_STATES, type PetRuntimeSnapshot } from './types.js';

interface ParsedCliArgs {
  pluginRoot: string;
  dataDir: string;
  port: number;
  standalone: boolean;
}

function parseCliArgs(argv: string[]): ParsedCliArgs {
  let pluginRoot = resolve(process.cwd());
  let dataDir = join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-pet');
  let port = Number(process.env.AGY_PET_PORT || '19820');
  let standalone = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--standalone') {
      standalone = true;
    } else if (arg === '--plugin-root' && next) {
      pluginRoot = resolve(next);
      i++;
    } else if (arg === '--data-dir' && next) {
      dataDir = resolve(next);
      i++;
    } else if (arg === '--port' && next) {
      port = Number(next);
      i++;
    }
  }
  return { pluginRoot, dataDir, port, standalone };
}

async function fetchRemoteJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(2000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as T;
}

function registerMcpTools(mcp: McpServer, baseUrl: string): void {
  mcp.tool(
    'pet_status',
    'Inspect the active desktop pet skin, persona, animation state, level/EXP, and available Codex/Petdex skins.',
    {},
    async () => {
      const snap = await fetchRemoteJson<PetRuntimeSnapshot>(`${baseUrl}/api/state`);
      const summary = [
        `Active Pet: ${snap.activePet.displayName} (${snap.activePet.id}) [v${snap.activePet.spriteVersionNumber}, ${snap.activePet.source}]`,
        `Persona: ${snap.profile.persona} | State: ${snap.state} (row ${snap.stateRow}) | Bubble: ${snap.bubbleText || '(muted)'}`,
        `Scale: ${snap.profile.scalePreset}x | Gravity: ${snap.profile.gravityEnabled ? 'ON' : 'OFF'} | Fullscreen DND: ${snap.profile.autoHideFullscreen ? 'ON' : 'OFF'}`,
        `Level: Lv.${snap.profile.level} (EXP: ${snap.profile.exp}) | Completed Tasks: ${snap.profile.totalTasksCompleted}`,
        `Available Skins: ${snap.availablePets.map((p) => `${p.id} (${p.displayName})`).join(', ')}`,
      ].join('\n');
      return { content: [{ type: 'text', text: summary }] };
    },
  );

  mcp.tool(
    'pet_switch_skin',
    'Switch the desktop companion pet to another built-in or Codex Petdex skin.',
    { petId: z.string().min(1).describe('ID of the pet pack, e.g. cyber-bot, pixel-neko, anya') },
    async ({ petId }) => {
      const resp = await fetchRemoteJson<{ ok: boolean; snapshot: PetRuntimeSnapshot }>(
        `${baseUrl}/api/control`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'switch_skin', petId }),
        },
      );
      return {
        content: [{ type: 'text', text: `Switched desktop pet to ${resp.snapshot.activePet.displayName}.` }],
      };
    },
  );

  mcp.tool(
    'pet_switch_persona',
    'Switch the desktop pet speech bubble personality style (silent, geek, snarky, kawaii).',
    { persona: z.enum(PET_PERSONAS).describe('Speech bubble persona style') },
    async ({ persona }) => {
      const resp = await fetchRemoteJson<{ ok: boolean; snapshot: PetRuntimeSnapshot }>(
        `${baseUrl}/api/control`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'update_prefs', persona }),
        },
      );
      return {
        content: [{ type: 'text', text: `Switched pet persona to ${resp.snapshot.profile.persona}.` }],
      };
    },
  );

  mcp.tool(
    'pet_set_state',
    'Trigger a specific animation state and optional speech bubble on the desktop pet.',
    {
      state: z.enum(PET_STATES).describe('One of the 9 Codex animation states'),
      bubbleText: z.string().max(80).optional().describe('Short message shown above the pet'),
      durationMs: z.number().int().min(1000).max(30000).optional().describe('Duration before returning to idle'),
    },
    async ({ state, bubbleText, durationMs }) => {
      await fetchRemoteJson(`${baseUrl}/api/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set_state', state, bubbleText, durationMs }),
      });
      return { content: [{ type: 'text', text: `Updated pet state to ${state}.` }] };
    },
  );

  mcp.tool(
    'pet_window_control',
    'Show, hide, or relaunch the transparent desktop pet overlay window.',
    { action: z.enum(['show', 'hide', 'relaunch']) },
    async ({ action }) => {
      const resp = await fetchRemoteJson<{ ok: boolean; reason: string }>(`${baseUrl}/api/window`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      return { content: [{ type: 'text', text: resp.reason }] };
    },
  );
}

async function main(): Promise<void> {
  const { pluginRoot, dataDir, port, standalone } = parseCliArgs(process.argv.slice(2));
  const baseUrl = `http://127.0.0.1:${port}`;
  const initialPacks = discoverPetPacks(pluginRoot, dataDir, baseUrl);
  const machine = new PetStateMachine(initialPacks, dataDir);
  const launcher = new DesktopWindowLauncher(pluginRoot, port);

  const httpHandle = await startDaemonHttpServer({
    port,
    pluginRoot,
    dataDir,
    machine,
    launcher,
  });

  if (standalone && httpHandle.mode !== 'primary') {
    process.exit(0);
  }

  if (httpHandle.mode === 'primary' && process.env.AGY_PET_NO_WINDOW !== '1') {
    launcher.launch();
  }

  const cleanup = async (): Promise<void> => {
    machine.dispose();
    await httpHandle.close();
  };

  process.on('SIGINT', () => void cleanup().finally(() => process.exit(0)));
  process.on('SIGTERM', () => void cleanup().finally(() => process.exit(0)));

  if (standalone) {
    setInterval(() => undefined, 60000);
    return;
  }

  const mcp = new McpServer({ name: 'agy-pet-companion', version: '0.2.1' });
  registerMcpTools(mcp, httpHandle.baseUrl);
  registerPetHouseMcpApp(mcp, { pluginRoot, baseUrl: httpHandle.baseUrl });

  const transport = new StdioServerTransport();
  await mcp.connect(transport);
}

void main().catch((err) => {
  console.error('[AgyPetDaemon] Fatal startup error:', err);
  process.exit(1);
});
