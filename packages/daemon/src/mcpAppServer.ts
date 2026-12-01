import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { PET_PERSONAS } from './personas.js';
import { PET_STATES, type PetHouseDashboardPayload, type PetManifest } from './types.js';

export const PET_HOUSE_URI = 'ui://agy-pet/panel.html';
const MCP_APP_MIME = 'text/html;profile=mcp-app';

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as T;
}

function loadPanelHtml(pluginRoot: string): string {
  const htmlPath = process.env.AGY_PET_APP_HTML || join(pluginRoot, 'dist', 'mcp-app', 'panel.html');
  if (!existsSync(htmlPath)) {
    return '<!doctype html><html><body><p>Pet House UI bundle missing. Run npm run build:mcp-app.</p></body></html>';
  }
  return readFileSync(htmlPath, 'utf8');
}

export function registerPetHouseMcpApp(
  mcp: McpServer,
  opts: { pluginRoot: string; baseUrl: string },
): void {
  const cspOrigin = new URL(opts.baseUrl).origin;
  const resourceMeta = {
    ui: {
      prefersBorder: false,
      csp: {
        resourceDomains: [cspOrigin],
        connectDomains: [cspOrigin],
      },
    },
  };

  mcp.registerResource(
    'Pet House Panel',
    PET_HOUSE_URI,
    {
      mimeType: MCP_APP_MIME,
      description: 'Interactive Antigravity Pet House management side-pane app.',
      _meta: resourceMeta,
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: MCP_APP_MIME,
          text: loadPanelHtml(opts.pluginRoot),
          _meta: resourceMeta,
        },
      ],
    }),
  );

  mcp.registerTool(
    'open_pet_house',
    {
      title: '宠物屋',
      description:
        '打开右侧栏可视化“宠物屋”面板（支持拖拽导入 Petdex .zip 皮肤包、查看编码陪伴周报与成就墙、切换气泡台词性格）。',
      inputSchema: {
        tab: z.enum(['skins', 'report', 'persona']).optional().describe('Initial tab to display'),
      },
      _meta: {
        ui: {
          resourceUri: PET_HOUSE_URI,
          visibility: ['model', 'app'],
        },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: '宠物屋' },
            { type: 'global', title: '宠物屋' },
          ],
        },
      },
    },
    async ({ tab }) => {
      const dashboard = await fetchJson<PetHouseDashboardPayload>(`${opts.baseUrl}/api/dashboard`);
      const snap = dashboard.snapshot;
      return {
        content: [
          {
            type: 'text',
            text: `Opened Pet House (Active: ${snap.activePet.displayName}, Lv.${snap.profile.level}, Persona: ${snap.profile.persona}).`,
          },
        ],
        structuredContent: {
          initialTab: tab ?? 'skins',
          ...dashboard,
        },
      };
    },
  );

  registerAppOnlyTools(mcp, opts);
}

function registerAppOnlyTools(mcp: McpServer, opts: { baseUrl: string }): void {
  const appOnlyMeta = { ui: { visibility: ['app'] } };

  mcp.registerTool(
    'pet_app_get_dashboard',
    {
      description: 'Fetch live Pet House dashboard data.',
      inputSchema: {},
      _meta: appOnlyMeta,
    },
    async () => {
      const dashboard = await fetchJson<PetHouseDashboardPayload>(`${opts.baseUrl}/api/dashboard`);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { ...dashboard },
      };
    },
  );

  mcp.registerTool(
    'pet_app_get_sprite',
    {
      description: 'Load sprite sheet data URI for animated card preview.',
      inputSchema: { petId: z.string().min(1) },
      _meta: appOnlyMeta,
    },
    async ({ petId }) => {
      const data = await fetchJson<{
        ok: boolean;
        petId: string;
        dataUri: string;
        httpUrl: string;
      }>(`${opts.baseUrl}/api/sprite-data?petId=${encodeURIComponent(petId)}`);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: data,
      };
    },
  );

  mcp.registerTool(
    'pet_app_update',
    {
      description: 'Update pet skin, persona, state, or window settings from the Pet House UI.',
      inputSchema: {
        kind: z.enum([
          'switch_skin',
          'update_prefs',
          'set_state',
          'window',
          'spawn_demo_clones',
          'pomodoro',
        ]),
        petId: z.string().optional(),
        persona: z.enum(PET_PERSONAS).optional(),
        scalePreset: z.number().min(0.5).max(2.0).optional(),
        gravityEnabled: z.boolean().optional(),
        autoHideFullscreen: z.boolean().optional(),
        pinnedPosition: z.boolean().optional(),
        mutedBubbles: z.boolean().optional(),
        soundEnabled: z.boolean().optional(),
        titlebarPerchEnabled: z.boolean().optional(),
        wellnessReminderEnabled: z.boolean().optional(),
        pomodoroMinutes: z.number().int().min(1).max(180).optional(),
        sedentaryMinutes: z.number().int().min(5).max(360).optional(),
        pomodoroMode: z.enum(['start', 'stop']).optional(),
        state: z.enum(PET_STATES).optional(),
        bubbleText: z.string().max(80).optional(),
        windowAction: z.enum(['show', 'hide', 'relaunch']).optional(),
      },
      _meta: appOnlyMeta,
    },
    async (args) => {
      if (args.kind === 'window' && args.windowAction) {
        const resp = await fetchJson<{ dashboard: PetHouseDashboardPayload }>(
          `${opts.baseUrl}/api/window`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: args.windowAction }),
          },
        );
        return { content: [{ type: 'text', text: 'ok' }], structuredContent: { ...resp.dashboard } };
      }

      const body =
        args.kind === 'switch_skin'
          ? { action: 'switch_skin', petId: args.petId }
          : args.kind === 'spawn_demo_clones'
            ? { action: 'spawn_demo_clones' }
            : args.kind === 'pomodoro'
              ? {
                  action: 'pomodoro',
                  mode: args.pomodoroMode ?? 'start',
                  minutes: args.pomodoroMinutes,
                }
              : args.kind === 'set_state'
                ? { action: 'set_state', state: args.state ?? 'jumping', bubbleText: args.bubbleText }
                : {
                    action: 'update_prefs',
                    persona: args.persona,
                    scalePreset: args.scalePreset,
                    gravityEnabled: args.gravityEnabled,
                    autoHideFullscreen: args.autoHideFullscreen,
                    pinnedPosition: args.pinnedPosition,
                    mutedBubbles: args.mutedBubbles,
                    soundEnabled: args.soundEnabled,
                    titlebarPerchEnabled: args.titlebarPerchEnabled,
                    wellnessReminderEnabled: args.wellnessReminderEnabled,
                    pomodoroMinutes: args.pomodoroMinutes,
                    sedentaryMinutes: args.sedentaryMinutes,
                  };

      const resp = await fetchJson<{ dashboard: PetHouseDashboardPayload }>(
        `${opts.baseUrl}/api/control`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { ...resp.dashboard },
      };
    },
  );

  mcp.registerTool(
    'pet_app_upload_zip_chunk',
    {
      description: 'Stage one base64 chunk of a dragged Petdex .zip archive.',
      inputSchema: {
        uploadId: z.string().min(4).max(80),
        chunkIndex: z.number().int().min(0).max(200),
        base64Data: z.string().min(1),
      },
      _meta: appOnlyMeta,
    },
    async (args) => {
      await fetchJson(`${opts.baseUrl}/api/zip/chunk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      });
      return { content: [{ type: 'text', text: 'chunk_ok' }], structuredContent: { ok: true } };
    },
  );

  mcp.registerTool(
    'pet_app_commit_zip',
    {
      description: 'Extract, validate, install, and activate a staged Petdex .zip archive.',
      inputSchema: {
        uploadId: z.string().min(4).max(80),
        totalChunks: z.number().int().min(1).max(200),
      },
      _meta: appOnlyMeta,
    },
    async (args) => {
      const resp = await fetchJson<{
        ok: boolean;
        importedPet: PetManifest;
        dashboard: PetHouseDashboardPayload;
      }>(`${opts.baseUrl}/api/zip/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      });
      return {
        content: [{ type: 'text', text: `Imported ${resp.importedPet.displayName}` }],
        structuredContent: resp,
      };
    },
  );
}
