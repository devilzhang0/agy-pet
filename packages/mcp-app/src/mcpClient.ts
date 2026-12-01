import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type { DashboardData, PetPersonaId } from './types';

const CHUNK_BYTE_SIZE = 360 * 1024;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function extractTextError(content: unknown): string {
  if (Array.isArray(content)) {
    const first = content[0] as { text?: string } | undefined;
    if (first?.text) return first.text;
  }
  return 'Request failed';
}

class PetHouseBridge {
  private readonly app: App;
  private connected = false;
  private connectPromise: Promise<void> | null = null;
  private readonly listeners = new Set<(data: DashboardData) => void>();
  private readonly spriteCache = new Map<string, string>();
  private spriteQueue: Promise<void> = Promise.resolve();

  constructor() {
    this.app = new App({ name: 'Antigravity Pet House', version: '0.2.0' }, {});

    this.app.ontoolinput = () => {
      // Handled when ontoolresult arrives
    };

    this.app.ontoolresult = (result) => {
      const sc = result.structuredContent as DashboardData | undefined;
      if (sc && sc.snapshot) {
        this.emitDashboard(sc);
      }
    };

    this.app.onhostcontextchanged = (ctx) => {
      if (ctx.theme) applyDocumentTheme(ctx.theme);
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    };
  }

  private emitDashboard(data: DashboardData): void {
    for (const fn of this.listeners) {
      fn(data);
    }
  }

  public onDashboard(fn: (data: DashboardData) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  public async ensureConnected(): Promise<void> {
    if (this.connected) return;
    if (!this.connectPromise) {
      this.connectPromise = this.app.connect().then(() => {
        this.connected = true;
        const ctx = this.app.getHostContext();
        if (ctx?.theme) applyDocumentTheme(ctx.theme);
        if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      });
    }
    await this.connectPromise;
  }

  public async fetchDashboard(): Promise<DashboardData> {
    await this.ensureConnected();
    const res = await this.app.callServerTool({
      name: 'pet_app_get_dashboard',
      arguments: {},
    });
    if (res.isError || !res.structuredContent) {
      throw new Error(extractTextError(res.content));
    }
    const data = res.structuredContent as unknown as DashboardData;
    this.emitDashboard(data);
    return data;
  }

  public getSpriteSrc(petId: string, fallbackUrl: string): Promise<string> {
    const cached = this.spriteCache.get(petId);
    if (cached) return Promise.resolve(cached);

    return new Promise((resolve) => {
      this.spriteQueue = this.spriteQueue.then(async () => {
        const hit = this.spriteCache.get(petId);
        if (hit) {
          resolve(hit);
          return;
        }
        try {
          await this.ensureConnected();
          const res = await this.app.callServerTool({
            name: 'pet_app_get_sprite',
            arguments: { petId },
          });
          const sc = res.structuredContent as { dataUri?: string } | undefined;
          const uri = sc?.dataUri || fallbackUrl;
          this.spriteCache.set(petId, uri);
          resolve(uri);
        } catch {
          resolve(fallbackUrl);
        }
      });
    });
  }

  public async sendUpdate(args: {
    kind: 'switch_skin' | 'update_prefs' | 'set_state' | 'window' | 'spawn_demo_clones' | 'pomodoro';
    petId?: string;
    persona?: PetPersonaId;
    scalePreset?: number;
    gravityEnabled?: boolean;
    autoHideFullscreen?: boolean;
    pinnedPosition?: boolean;
    mutedBubbles?: boolean;
    soundEnabled?: boolean;
    titlebarPerchEnabled?: boolean;
    wellnessReminderEnabled?: boolean;
    pomodoroMinutes?: number;
    sedentaryMinutes?: number;
    pomodoroMode?: 'start' | 'stop';
    state?: string;
    bubbleText?: string;
    windowAction?: 'show' | 'hide' | 'relaunch';
  }): Promise<DashboardData> {
    await this.ensureConnected();
    const res = await this.app.callServerTool({
      name: 'pet_app_update',
      arguments: args,
    });
    if (res.isError || !res.structuredContent) {
      throw new Error(extractTextError(res.content));
    }
    const data = res.structuredContent as unknown as DashboardData;
    this.emitDashboard(data);
    return data;
  }

  public async importZipArchive(
    file: File,
    onProgress: (percent: number) => void,
  ): Promise<{ importedName: string; dashboard: DashboardData }> {
    await this.ensureConnected();
    const buf = new Uint8Array(await file.arrayBuffer());
    if (buf.byteLength === 0) {
      throw new Error('所选 .zip 文件为空');
    }

    const totalChunks = Math.ceil(buf.byteLength / CHUNK_BYTE_SIZE);
    const uploadId = `zip_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    for (let idx = 0; idx < totalChunks; idx++) {
      const slice = buf.subarray(idx * CHUNK_BYTE_SIZE, (idx + 1) * CHUNK_BYTE_SIZE);
      const chunkRes = await this.app.callServerTool({
        name: 'pet_app_upload_zip_chunk',
        arguments: {
          uploadId,
          chunkIndex: idx,
          base64Data: bytesToBase64(slice),
        },
      });
      if (chunkRes.isError) {
        throw new Error(extractTextError(chunkRes.content));
      }
      onProgress(Math.round(((idx + 1) / (totalChunks + 1)) * 100));
    }

    const commitRes = await this.app.callServerTool({
      name: 'pet_app_commit_zip',
      arguments: { uploadId, totalChunks },
    });
    if (commitRes.isError || !commitRes.structuredContent) {
      throw new Error(extractTextError(commitRes.content));
    }

    onProgress(100);
    const payload = commitRes.structuredContent as unknown as {
      importedPet: { id: string; displayName: string };
      dashboard: DashboardData;
    };
    this.spriteCache.delete(payload.importedPet.id);
    this.emitDashboard(payload.dashboard);
    return {
      importedName: payload.importedPet.displayName,
      dashboard: payload.dashboard,
    };
  }
}

export const petBridge = new PetHouseBridge();
