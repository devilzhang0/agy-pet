import {
  STATE_ROW_MAP,
  type PetAnimationState,
  type SubagentCloneSnapshot,
} from './types.js';

const MAX_VISIBLE_CLONES = 3;
const MERGE_ANIMATION_MS = 2600;
const STALE_CLONE_MS = 5 * 60 * 1000;

interface InternalCloneEntry {
  cloneId: string;
  slotIndex: 0 | 1 | 2;
  label: string;
  state: PetAnimationState;
  merging: boolean;
  isSwarm: boolean;
  updatedAt: number;
  cleanupTimer: NodeJS.Timeout | null;
}

export class SubagentCloneManager {
  private readonly knownSubagentIds = new Map<string, string>();
  private readonly clones = new Map<string, InternalCloneEntry>();
  private primaryConversationId: string | null = null;
  private primaryActiveUntil = 0;
  private comboCount = 0;
  private lastMergeAt = 0;
  private readonly onChange: () => void;

  constructor(onChange: () => void) {
    this.onChange = onChange;
  }

  public markConversationActivity(conversationId: string, isStop = false): boolean {
    if (!conversationId) return false;

    if (this.knownSubagentIds.has(conversationId) || this.clones.has(conversationId)) {
      return true;
    }

    const now = Date.now();
    if (!this.primaryConversationId || now > this.primaryActiveUntil) {
      this.primaryConversationId = conversationId;
      this.primaryActiveUntil = isStop ? now + 2000 : now + 60000;
      return false;
    }

    if (this.primaryConversationId === conversationId) {
      this.primaryActiveUntil = isStop ? now + 2000 : now + 60000;
      return false;
    }

    // Another concurrent conversation while primary is actively running -> treat as parallel clone
    this.registerSubagent(conversationId, 'parallel');
    return true;
  }

  public registerSubagent(subagentId: string, label = 'subagent', isSwarm = false): void {
    if (!subagentId || subagentId === this.primaryConversationId) return;
    const cleanLabel = label.trim().slice(0, 14) || 'subagent';
    this.knownSubagentIds.set(subagentId, cleanLabel);
    this.upsertClone(subagentId, 'waving', cleanLabel, isSwarm);
  }

  public updateCloneState(subagentId: string, state: PetAnimationState, label?: string): void {
    const resolvedLabel = label ?? this.knownSubagentIds.get(subagentId) ?? 'subagent';
    this.knownSubagentIds.set(subagentId, resolvedLabel);
    this.upsertClone(subagentId, state, resolvedLabel);
  }

  private allocateSlot(): 0 | 1 | 2 | null {
    const used = new Set<number>();
    for (const c of this.clones.values()) {
      used.add(c.slotIndex);
    }
    for (const candidate of [0, 1, 2] as const) {
      if (!used.has(candidate)) return candidate;
    }
    return null;
  }

  private upsertClone(
    cloneId: string,
    state: PetAnimationState,
    label: string,
    isSwarm = false,
  ): void {
    this.evictStale();
    let entry = this.clones.get(cloneId);
    if (!entry) {
      const slot = this.allocateSlot();
      if (slot === null) return;
      entry = {
        cloneId,
        slotIndex: slot,
        label,
        state,
        merging: false,
        isSwarm,
        updatedAt: Date.now(),
        cleanupTimer: null,
      };
      this.clones.set(cloneId, entry);
    } else if (!entry.merging) {
      entry.state = state;
      entry.label = label || entry.label;
      if (isSwarm) entry.isSwarm = true;
      entry.updatedAt = Date.now();
    }
    this.scheduleStaleGuard(entry);
    this.onChange();
  }

  private scheduleStaleGuard(entry: InternalCloneEntry): void {
    if (entry.cleanupTimer && !entry.merging) {
      clearTimeout(entry.cleanupTimer);
    }
    if (entry.merging) return;
    entry.cleanupTimer = setTimeout(() => {
      this.removeClone(entry.cloneId);
    }, STALE_CLONE_MS);
    entry.cleanupTimer.unref();
  }

  public completeAndMergeClone(cloneId: string): { merged: boolean; bonusExp: number; combo: number } {
    const entry = this.clones.get(cloneId);
    if (!entry || entry.merging) {
      return { merged: false, bonusExp: 0, combo: this.comboCount };
    }

    if (entry.cleanupTimer) clearTimeout(entry.cleanupTimer);
    entry.merging = true;
    entry.state = 'jumping';
    entry.updatedAt = Date.now();

    const now = Date.now();
    this.comboCount = now - this.lastMergeAt <= 45000 ? Math.min(5, this.comboCount + 1) : 1;
    this.lastMergeAt = now;
    const bonusExp = 6 + this.comboCount * 4;

    entry.cleanupTimer = setTimeout(() => {
      this.removeClone(cloneId);
    }, MERGE_ANIMATION_MS);
    entry.cleanupTimer.unref();

    this.onChange();
    return { merged: true, bonusExp, combo: this.comboCount };
  }

  public spawnDemoSquad(onDemoMergeBonus: (bonusExp: number, combo: number) => void): void {
    const id1 = `demo_research_${Date.now()}`;
    const id2 = `demo_coder_${Date.now() + 1}`;
    this.upsertClone(id1, 'review', 'research');
    this.upsertClone(id2, 'running-right', 'coder');

    const t1 = setTimeout(() => {
      const r1 = this.completeAndMergeClone(id1);
      if (r1.merged) onDemoMergeBonus(r1.bonusExp, r1.combo);
    }, 3400);
    t1.unref();

    const t2 = setTimeout(() => {
      const r2 = this.completeAndMergeClone(id2);
      if (r2.merged) onDemoMergeBonus(r2.bonusExp, r2.combo);
    }, 4600);
    t2.unref();
  }

  public getActiveCount(): number {
    this.evictStale();
    let count = 0;
    for (const entry of this.clones.values()) {
      if (!entry.merging) count += 1;
    }
    return count;
  }

  public hasActiveSwarmWorkers(): boolean {
    this.evictStale();
    for (const entry of this.clones.values()) {
      if (!entry.merging && entry.isSwarm) return true;
    }
    return false;
  }

  public removeCloneByLabel(label: string): boolean {
    const target = label.trim().toLowerCase();
    if (!target) return false;
    let removed = false;
    for (const [id, entry] of Array.from(this.clones.entries())) {
      if (entry.label.toLowerCase() === target) {
        this.removeClone(id);
        removed = true;
      }
    }
    return removed;
  }

  private removeClone(cloneId: string): void {
    const entry = this.clones.get(cloneId);
    if (!entry) return;
    if (entry.cleanupTimer) clearTimeout(entry.cleanupTimer);
    this.clones.delete(cloneId);
    this.onChange();
  }

  private evictStale(): void {
    const now = Date.now();
    for (const [id, entry] of this.clones.entries()) {
      if (!entry.merging && now - entry.updatedAt > STALE_CLONE_MS) {
        if (entry.cleanupTimer) clearTimeout(entry.cleanupTimer);
        this.clones.delete(id);
      }
    }
  }

  public getSnapshots(): SubagentCloneSnapshot[] {
    return Array.from(this.clones.values())
      .slice(0, MAX_VISIBLE_CLONES)
      .sort((a, b) => a.slotIndex - b.slotIndex)
      .map((c) => ({
        cloneId: c.cloneId,
        slotIndex: c.slotIndex,
        label: c.label,
        state: c.state,
        stateRow: STATE_ROW_MAP[c.state],
        merging: c.merging,
      }));
  }

  public dispose(): void {
    for (const entry of this.clones.values()) {
      if (entry.cleanupTimer) clearTimeout(entry.cleanupTimer);
    }
    this.clones.clear();
    this.knownSubagentIds.clear();
  }
}
