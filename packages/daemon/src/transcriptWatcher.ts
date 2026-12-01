import {
  closeSync,
  existsSync,
  openSync,
  readSync,
  statSync,
  watch,
  type FSWatcher,
} from 'node:fs';

export interface ParsedToolStartEvent {
  conversationId: string;
  toolName: string;
  args: Record<string, unknown>;
}

export interface SubagentSpawnDetectedEvent {
  parentConversationId: string;
  subagentConversationId: string;
  label: string;
}

export interface TranscriptObserverCallbacks {
  onSubagentDetected: (conversationId: string, label?: string) => void;
  onSubagentSpawned: (evt: SubagentSpawnDetectedEvent) => void;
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

const MAX_WATCHED_FILES = 6;
const IDLE_TTL_MS = 10 * 60 * 1000;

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

function readFirstLine(filePath: string): string {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(1536);
    const bytesRead = readSync(fd, buf, 0, buf.length, 0);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    const nl = text.indexOf('\n');
    return nl >= 0 ? text.slice(0, nl) : text;
  } catch {
    return '';
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

export function detectSubagentFromFirstLine(firstLine: string): boolean {
  if (!firstLine.trim()) return false;
  try {
    const obj = JSON.parse(firstLine) as {
      step_index?: number;
      type?: string;
      content?: string;
    };
    return (
      obj.step_index === 0 &&
      obj.type === 'SYSTEM_MESSAGE' &&
      typeof obj.content === 'string' &&
      obj.content.includes('sender=')
    );
  } catch {
    return false;
  }
}

export class TranscriptTailWatcher {
  private readonly entries = new Map<string, WatchedTranscriptEntry>();
  private readonly callbacks: TranscriptObserverCallbacks;
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(callbacks: TranscriptObserverCallbacks) {
    this.callbacks = callbacks;
    this.sweepTimer = setInterval(() => this.evictStaleWatchers(), 60000);
    this.sweepTimer.unref();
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
    const firstLine = readFirstLine(transcriptPath);
    if (detectSubagentFromFirstLine(firstLine)) {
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

      if (record.type === 'PLANNER_RESPONSE' && Array.isArray(record.tool_calls)) {
        let bestCall: { toolName: string; args: Record<string, unknown>; score: number } | null =
          null;

        for (const call of record.tool_calls) {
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
      } else if (
        record.type === 'GENERIC' &&
        typeof record.content === 'string' &&
        record.content.includes('Created the following subagent:')
      ) {
        const match = /"conversationId"\s*:\s*"([0-9a-fA-F-]{16,})"/.exec(record.content);
        if (match?.[1]) {
          const role = entry.pendingRoles.shift() ?? 'subagent';
          this.callbacks.onSubagentSpawned({
            parentConversationId: entry.conversationId,
            subagentConversationId: match[1],
            label: role,
          });
        }
      }
    } catch {
      // Ignore malformed line
    }
  }

  public dispose(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    for (const key of Array.from(this.entries.keys())) {
      this.detach(key);
    }
  }
}
