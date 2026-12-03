import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readSync,
  statSync,
  watch,
  type FSWatcher,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface ParsedToolStartEvent {
  conversationId: string;
  toolName: string;
  args: Record<string, unknown>;
}

export interface SubagentSpawnDetectedEvent {
  parentConversationId: string;
  subagentConversationId: string;
  label: string;
  isSwarm?: boolean;
}

export interface TranscriptObserverCallbacks {
  onSubagentDetected: (conversationId: string, label?: string) => void;
  onSubagentSpawned: (evt: SubagentSpawnDetectedEvent) => void;
  onSubagentKilled?: (label: string) => void;
  onSubagentIdle?: (conversationId: string) => void;
  onToolStarted: (evt: ParsedToolStartEvent) => void;
}

interface WatchedTranscriptEntry {
  conversationId: string;
  filePath: string;
  byteOffset: number;
  partialLine: string;
  pendingRoles: string[];
  watcher: FSWatcher | null;
  lastActiveAt: number;
}

const MAX_WATCHED_FILES = 10;
const IDLE_TTL_MS = 10 * 60 * 1000;
const BRAIN_SCAN_INTERVAL_MS = 15 * 1000;
const RECENT_SUBAGENT_WINDOW_MS = 45 * 1000;

export function unwrapTranscriptArgs(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {};
  const result: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (
        (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']'))
      ) {
        try {
          result[key] = JSON.parse(trimmed) as unknown;
          continue;
        } catch {
          result[key] = val;
          continue;
        }
      }
    }
    result[key] = val;
  }
  return result;
}

function readHeadSnippet(filePath: string, maxBytes = 6144): string {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function readTailSnippet(filePath: string, maxBytes = 8192): string {
  let fd: number | null = null;
  try {
    const size = statSync(filePath).size;
    const start = Math.max(0, size - maxBytes);
    const len = size - start;
    if (len <= 0) return '';
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(len);
    const bytesRead = readSync(fd, buf, 0, len, start);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function isTailSleepingOrFinished(tailText: string): boolean {
  const lines = tailText.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim();
    if (!line || !line.startsWith('{')) continue;
    try {
      const rec = JSON.parse(line) as { type?: string; tool_calls?: Array<{ name?: string }> };
      if (rec.type !== 'PLANNER_RESPONSE') continue;
      if (!Array.isArray(rec.tool_calls) || rec.tool_calls.length === 0) return true;
      return rec.tool_calls.some((c) => c.name === 'swarm_wait');
    } catch {
      continue;
    }
  }
  return false;
}

export function detectSubagentFromFirstLine(headText: string): boolean {
  if (!headText.trim()) return false;
  if (headText.includes('swarm_monitor') || headText.includes('swarm_narrator')) {
    return false;
  }
  const nl = headText.indexOf('\n');
  const firstLine = nl >= 0 ? headText.slice(0, nl) : headText;
  try {
    const obj = JSON.parse(firstLine) as {
      step_index?: number;
      type?: string;
      content?: string;
    };
    if (obj.step_index !== 0 || typeof obj.content !== 'string') return false;
    return (
      (obj.type === 'SYSTEM_MESSAGE' &&
        (obj.content.includes('sender=') || obj.content.includes('[swarm]'))) ||
      obj.content.includes('<swarm_worker>')
    );
  } catch {
    return false;
  }
}

export class TranscriptTailWatcher {
  private readonly entries = new Map<string, WatchedTranscriptEntry>();
  private readonly callbacks: TranscriptObserverCallbacks;
  private readonly brainDir: string | null;
  private sweepTimer: NodeJS.Timeout | null = null;
  private scanTimer: NodeJS.Timeout | null = null;

  constructor(callbacks: TranscriptObserverCallbacks, brainDir?: string | null) {
    this.callbacks = callbacks;
    this.brainDir =
      brainDir === undefined ? join(homedir(), '.gemini', 'antigravity', 'brain') : brainDir;
    this.sweepTimer = setInterval(() => this.evictStaleWatchers(), 60000);
    this.sweepTimer.unref();
    if (this.brainDir) {
      this.scanTimer = setInterval(() => this.scanActiveBrainSubagents(), BRAIN_SCAN_INTERVAL_MS);
      this.scanTimer.unref();
    }
  }

  public attach(conversationId: string, transcriptPath: string): void {
    if (!conversationId || !transcriptPath || !existsSync(transcriptPath)) return;

    const existing = this.entries.get(conversationId);
    if (existing) {
      existing.lastActiveAt = Date.now();
      this.drainAppendedLines(existing);
      return;
    }

    this.enforceCapacity();
    const headSnippet = readHeadSnippet(transcriptPath);
    if (detectSubagentFromFirstLine(headSnippet) && !isTailSleepingOrFinished(readTailSnippet(transcriptPath))) {
      this.callbacks.onSubagentDetected(conversationId);
    }

    const initialSize = statSync(transcriptPath).size;
    const entry: WatchedTranscriptEntry = {
      conversationId,
      filePath: transcriptPath,
      byteOffset: initialSize,
      partialLine: '',
      pendingRoles: [],
      watcher: null,
      lastActiveAt: Date.now(),
    };

    try {
      const watcher = watch(transcriptPath, { persistent: false }, (eventType) => {
        if (eventType === 'change') {
          entry.lastActiveAt = Date.now();
          this.drainAppendedLines(entry);
        }
      });
      watcher.on('error', () => this.detach(conversationId));
      entry.watcher = watcher;
      this.entries.set(conversationId, entry);
    } catch (err) {
      console.warn('[TranscriptWatcher] Failed watching file:', err);
    }
  }

  public drainNow(conversationId: string): void {
    const entry = this.entries.get(conversationId);
    if (entry) {
      this.drainAppendedLines(entry);
    }
  }

  public detach(conversationId: string): void {
    const entry = this.entries.get(conversationId);
    if (!entry) return;
    entry.watcher?.close();
    this.entries.delete(conversationId);
  }

  private enforceCapacity(): void {
    if (this.entries.size < MAX_WATCHED_FILES) return;
    let oldestKey = '';
    let oldestTs = Infinity;
    for (const [key, val] of this.entries.entries()) {
      if (val.lastActiveAt < oldestTs) {
        oldestTs = val.lastActiveAt;
        oldestKey = key;
      }
    }
    if (oldestKey) this.detach(oldestKey);
  }

  private evictStaleWatchers(): void {
    const now = Date.now();
    for (const [key, val] of this.entries.entries()) {
      if (now - val.lastActiveAt > IDLE_TTL_MS) {
        this.detach(key);
      }
    }
  }

  private drainAppendedLines(entry: WatchedTranscriptEntry): void {
    if (!existsSync(entry.filePath)) return;
    let fd: number | null = null;
    try {
      const size = statSync(entry.filePath).size;
      if (size < entry.byteOffset) {
        entry.byteOffset = size;
        entry.partialLine = '';
        return;
      }
      const delta = size - entry.byteOffset;
      if (delta <= 0) return;

      const capDelta = Math.min(delta, 256 * 1024);
      const readFrom = size - capDelta;
      const buf = Buffer.alloc(capDelta);
      fd = openSync(entry.filePath, 'r');
      const n = readSync(fd, buf, 0, capDelta, readFrom);
      entry.byteOffset = readFrom + n;

      const combined = entry.partialLine + buf.subarray(0, n).toString('utf8');
      const lines = combined.split('\n');
      entry.partialLine = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) this.processJsonLine(entry, trimmed);
      }
    } catch (err) {
      console.warn('[TranscriptWatcher] Error reading tail:', err);
    } finally {
      if (fd !== null) closeSync(fd);
    }
  }

  private scoreToolPriority(toolName: string): number {
    const lower = toolName.toLowerCase();
    if (lower === 'update_focus' || lower === 'update_steps') return -1;
    if (/run_command|command/.test(lower)) return 50;
    if (/edit|write|replace/.test(lower)) return 40;
    if (/invoke_subagent|swarm/.test(lower)) return 35;
    if (/read|view|grep|find|search|list/.test(lower)) return 20;
    return 10;
  }

  private processJsonLine(entry: WatchedTranscriptEntry, jsonText: string): void {
    try {
      const record = JSON.parse(jsonText) as {
        type?: string;
        content?: string;
        tool_calls?: Array<{ name?: string; args?: unknown }>;
      };

      if (record.type === 'PLANNER_RESPONSE') {
        const calls = Array.isArray(record.tool_calls) ? record.tool_calls : [];
        if (calls.length === 0 || calls.some((c) => c.name === 'swarm_wait')) {
          this.callbacks.onSubagentIdle?.(entry.conversationId);
          return;
        }
        let bestCall: { toolName: string; args: Record<string, unknown>; score: number } | null =
          null;

        for (const call of calls) {
          if (!call.name) continue;
          const args = unwrapTranscriptArgs(call.args);
          if (call.name === 'invoke_subagent') {
            const label = String(args.TypeName ?? args.Role ?? 'subagent').slice(0, 14);
            entry.pendingRoles.push(label);
          }
          const score = this.scoreToolPriority(call.name);
          if (score > 0 && (!bestCall || score >= bestCall.score)) {
            bestCall = { toolName: call.name, args, score };
          }
        }

        if (bestCall) {
          this.callbacks.onToolStarted({
            conversationId: entry.conversationId,
            toolName: bestCall.toolName,
            args: bestCall.args,
          });
        }
      } else if (record.type === 'GENERIC' && typeof record.content === 'string') {
        this.detectSubagentFromGenericOutput(entry, record.content);
      }
    } catch {
      // Ignore malformed line
    }
  }

  private attachSiblingSubagent(parentFilePath: string, subagentId: string): void {
    // parentFilePath: <brain>/<parentId>/.system_generated/logs/transcript.jsonl
    const brainRoot = dirname(dirname(dirname(dirname(parentFilePath))));
    const subPath = join(brainRoot, subagentId, '.system_generated', 'logs', 'transcript.jsonl');
    if (existsSync(subPath)) {
      this.attach(subagentId, subPath);
      return;
    }
    const retry = setTimeout(() => {
      if (existsSync(subPath)) {
        this.attach(subagentId, subPath);
      }
    }, 900);
    retry.unref();
  }

  public scanActiveBrainSubagents(): void {
    if (!this.brainDir || !existsSync(this.brainDir)) return;
    const now = Date.now();
    let dirs: string[] = [];
    try {
      dirs = readdirSync(this.brainDir);
    } catch {
      return;
    }
    for (const convId of dirs) {
      const logPath = join(this.brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
      if (!existsSync(logPath)) continue;
      let mtimeMs = 0;
      try {
        mtimeMs = statSync(logPath).mtimeMs;
      } catch {
        continue;
      }
      if (now - mtimeMs > RECENT_SUBAGENT_WINDOW_MS) continue;
      const headSnippet = readHeadSnippet(logPath);
      if (!detectSubagentFromFirstLine(headSnippet)) continue;
      if (isTailSleepingOrFinished(readTailSnippet(logPath))) {
        this.callbacks.onSubagentIdle?.(convId);
        continue;
      }
      const wasTracked = this.entries.has(convId);
      this.attach(convId, logPath);
      if (wasTracked) {
        this.callbacks.onSubagentDetected(convId, 'subagent');
      }
    }
  }

  private detectSubagentFromGenericOutput(entry: WatchedTranscriptEntry, content: string): void {
    if (content.includes('Created the following subagent:')) {
      const match = /"conversationId"\s*:\s*"([0-9a-fA-F-]{16,})"/.exec(content);
      if (match?.[1]) {
        const role = entry.pendingRoles.shift() ?? 'subagent';
        this.callbacks.onSubagentSpawned({
          parentConversationId: entry.conversationId,
          subagentConversationId: match[1],
          label: role,
        });
        this.attachSiblingSubagent(entry.filePath, match[1]);
      }
      return;
    }

    if (content.includes('"status":"added"') && content.includes('"conversation_id"')) {
      const idMatch = /"conversation_id"\s*:\s*"([0-9a-fA-F-]{16,})"/.exec(content);
      const nameMatch = /"name"\s*:\s*"([^"]+)"/.exec(content);
      const workerName = (nameMatch?.[1] ?? 'worker').trim();
      const lowerName = workerName.toLowerCase();
      // Skip background system utility roles so they do not occupy visible clone slots
      if (idMatch?.[1] && !lowerName.startsWith('monitor') && !lowerName.startsWith('narrator')) {
        this.callbacks.onSubagentSpawned({
          parentConversationId: entry.conversationId,
          subagentConversationId: idMatch[1],
          label: workerName.slice(0, 14),
          isSwarm: true,
        });
        this.attachSiblingSubagent(entry.filePath, idMatch[1]);
      }
      return;
    }

    if (content.includes('"status":"killed"')) {
      const nameMatch = /"name"\s*:\s*"([^"]+)"/.exec(content);
      if (nameMatch?.[1]) {
        this.callbacks.onSubagentKilled?.(nameMatch[1].trim());
      }
    }
  }

  public dispose(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    if (this.scanTimer) {
      clearInterval(this.scanTimer);
      this.scanTimer = null;
    }
    for (const key of Array.from(this.entries.keys())) {
      this.detach(key);
    }
  }
}
