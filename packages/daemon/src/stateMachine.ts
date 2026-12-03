import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { PetAnalyticsStore, type ToolCategory, type WeeklyReportSummary } from './analytics.js';
import { SubagentCloneManager } from './cloneManager.js';
import { formatPersonaLine, type SpeechSlot } from './personas.js';
import { TranscriptTailWatcher, type ParsedToolStartEvent } from './transcriptWatcher.js';
import {
  STATE_ROW_MAP,
  type HookEventPayload,
  type PetAnimationState,
  type PetPackInfo,
  type PetProfileData,
  type PetRuntimeSnapshot,
  type SoundCueKind,
} from './types.js';
import { WellnessAndPomodoroManager } from './wellnessManager.js';

const EXP_PER_LEVEL = 50;

export type PetPrefsPatch = Partial<
  Omit<PetProfileData, 'activePetId' | 'exp' | 'level' | 'totalToolsRun' | 'totalTasksCompleted'>
>;

function sanitizeShortLabel(value: unknown, maxLen = 24): string {
  if (typeof value !== 'string' || value.trim().length === 0) return '';
  const cleaned = value.trim().replace(/\s+/g, ' ');
  if (cleaned.includes('/') || cleaned.includes('\\')) {
    const base = basename(cleaned);
    return base.length > maxLen ? `${base.slice(0, maxLen - 1)}…` : base;
  }
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

export function classifyToolAction(toolName: string, args?: Record<string, unknown>): {
  category: ToolCategory;
  slot: SpeechSlot;
  state: PetAnimationState;
  target: string;
  expGain: number;
} {
  const lower = toolName.toLowerCase();
  if (/read|view|grep|find|search|list/.test(lower)) {
    return {
      category: 'read',
      slot: 'read',
      state: 'review',
      target: sanitizeShortLabel(args?.Path ?? args?.query ?? args?.SearchPath ?? ''),
      expGain: 3,
    };
  }
  if (/run_command|command/.test(lower)) {
    const cmdRaw = typeof args?.CommandLine === 'string' ? args.CommandLine.trim().split(/\s+/)[0] : '';
    return {
      category: 'cmd',
      slot: 'cmd',
      state: 'running-right',
      target: sanitizeShortLabel(cmdRaw || (args?.toolSummary ?? ''), 20),
      expGain: 5,
    };
  }
  if (/edit|write|replace/.test(lower)) {
    return {
      category: 'edit',
      slot: 'edit',
      state: 'running-left',
      target: sanitizeShortLabel(args?.Path ?? ''),
      expGain: 6,
    };
  }
  return {
    category: 'other',
    slot: 'other',
    state: 'running',
    target: sanitizeShortLabel(toolName, 18),
    expGain: 2,
  };
}

export class PetStateMachine {
  private packs: PetPackInfo[];
  private profile: PetProfileData;
  private state: PetAnimationState = 'idle';
  private bubbleText = '';
  private actionableBubble = false;
  private soundCueSeq = 0;
  private soundCueKind: SoundCueKind | null = null;
  private bubbleLockedUntil = 0;
  private updatedAt = Date.now();
  private revertTimer: NodeJS.Timeout | null = null;
  private readonly profilePath: string;
  private readonly analytics: PetAnalyticsStore;
  private readonly clones: SubagentCloneManager;
  private readonly transcriptWatcher: TranscriptTailWatcher;
  private readonly wellness: WellnessAndPomodoroManager;
  private readonly listeners = new Set<(snapshot: PetRuntimeSnapshot) => void>();

  constructor(packs: PetPackInfo[], dataDir: string) {
    this.packs = packs;
    mkdirSync(dataDir, { recursive: true });
    this.profilePath = join(dataDir, 'pet-profile.json');
    this.analytics = new PetAnalyticsStore(dataDir);
    this.profile = this.loadProfile();
    this.bubbleText = formatPersonaLine(this.profile.persona, 'idle', { level: this.profile.level });

    this.clones = new SubagentCloneManager(() => {
      if (
        this.clones.getActiveCount() === 0 &&
        this.state === 'waiting' &&
        this.bubbleText.includes('👥')
      ) {
        this.state = 'idle';
        this.bubbleText = formatPersonaLine(this.profile.persona, 'idle', {
          level: this.profile.level,
        });
      }
      this.updatedAt = Date.now();
      this.notifyListeners();
    });

    this.transcriptWatcher = new TranscriptTailWatcher({
      onSubagentDetected: (convId, label) => {
        this.clones.registerSubagent(convId, label ?? 'subagent');
        const active = this.clones.getActiveCount();
        if (this.state === 'idle' && active > 0) {
          this.transition('waiting', this.formatSwarmSupervisingLine(active), undefined, 'waiting', false, true);
        }
      },
      onSubagentSpawned: ({ subagentConversationId, label, isSwarm }) =>
        this.clones.registerSubagent(subagentConversationId, label, Boolean(isSwarm)),
      onSubagentKilled: (label) => this.handleSwarmWorkerKilled(label),
      onSubagentIdle: (convId) => {
        this.clones.completeAndMergeClone(convId);
      },
      onToolStarted: (evt) => this.handleLiveToolStart(evt),
    });

    this.wellness = new WellnessAndPomodoroManager(dataDir, {
      getSettings: () => ({
        enabled: this.profile.wellnessReminderEnabled,
        sedentaryMinutes: this.profile.sedentaryMinutes,
      }),
      onTick: () => this.notifyListeners(),
      onPomodoroFinished: (mins) => this.onPomodoroCompleted(mins),
      onWellnessReminder: (kind, mins) => this.onWellnessAlert(kind, mins),
    });
  }

  private loadProfile(): PetProfileData {
    const fallback: PetProfileData = {
      activePetId: this.packs[0]?.id ?? 'cyber-bot',
      persona: 'kawaii',
      exp: 0,
      level: 1,
      totalToolsRun: 0,
      totalTasksCompleted: 0,
      mutedBubbles: false,
      pinnedPosition: false,
      savedX: null,
      savedY: null,
      scalePreset: 1,
      gravityEnabled: true,
      autoHideFullscreen: true,
      soundEnabled: true,
      titlebarPerchEnabled: false,
      wellnessReminderEnabled: true,
      pomodoroMinutes: 25,
      sedentaryMinutes: 90,
    };
    if (!existsSync(this.profilePath)) return fallback;
    try {
      const parsed = JSON.parse(readFileSync(this.profilePath, 'utf8')) as Partial<PetProfileData>;
      return { ...fallback, ...parsed };
    } catch (err) {
      console.error('[PetStateMachine] Failed loading profile, using defaults:', err);
      return fallback;
    }
  }

  private saveProfile(): void {
    try {
      writeFileSync(this.profilePath, `${JSON.stringify(this.profile, null, 2)}\n`, 'utf8');
    } catch (err) {
      console.error('[PetStateMachine] Failed saving profile:', err);
    }
  }

  private addExp(amount: number): boolean {
    if (amount <= 0) return false;
    const prevLevel = this.profile.level;
    this.profile.exp += amount;
    this.profile.level = Math.floor(this.profile.exp / EXP_PER_LEVEL) + 1;
    this.saveProfile();
    return this.profile.level > prevLevel;
  }

  private emitSound(kind: SoundCueKind): void {
    if (!this.profile.soundEnabled) return;
    this.soundCueSeq += 1;
    this.soundCueKind = kind;
  }

  private onPomodoroCompleted(mins: number): void {
    this.analytics.recordTaskCompleted(25);
    this.addExp(25);
    this.emitSound('pomodoro_done');
    const line = formatPersonaLine(this.profile.persona, 'pomodoro_done', {
      minutes: mins,
      level: this.profile.level,
    });
    this.transition('jumping', line, 9000, 'idle', true);
  }

  private onWellnessAlert(kind: 'sedentary' | 'late_night', mins: number): void {
    this.emitSound('wellness');
    const line = formatPersonaLine(this.profile.persona, kind, { minutes: mins });
    // Lock bubble for 10s so regular tool updates don't immediately overwrite the reminder.
    this.bubbleLockedUntil = Date.now() + 10_000;
    this.transition('waving', line, 10_000, this.state, false, true);
  }

  public controlPomodoro(mode: 'start' | 'stop', customMinutes?: number): PetRuntimeSnapshot {
    if (mode === 'stop') {
      this.wellness.stopPomodoro(false);
      return this.transition('idle', formatPersonaLine(this.profile.persona, 'idle', { level: this.profile.level }));
    }
    if (typeof customMinutes === 'number' && customMinutes >= 1) {
      this.profile.pomodoroMinutes = customMinutes;
      this.saveProfile();
    }
    const mins = this.profile.pomodoroMinutes;
    this.wellness.startPomodoro(mins);
    return this.transition('waving', formatPersonaLine(this.profile.persona, 'pomodoro_start', { minutes: mins }), 3500, 'idle');
  }

  public dismissActionableBubble(): PetRuntimeSnapshot {
    this.actionableBubble = false;
    return this.transition('idle', formatPersonaLine(this.profile.persona, 'idle', { level: this.profile.level }));
  }

  public updatePacks(packs: PetPackInfo[]): void {
    if (packs.length > 0) this.packs = packs;
  }

  public getWeeklyReport(): WeeklyReportSummary {
    return this.analytics.buildWeeklyReport(this.profile, this.packs.length);
  }

  public subscribe(listener: (snapshot: PetRuntimeSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notifyListeners(): PetRuntimeSnapshot {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) listener(snap);
    return snap;
  }

  public getSnapshot(): PetRuntimeSnapshot {
    const activePet =
      this.packs.find((p) => p.id === this.profile.activePetId) ??
      this.packs[0] ?? {
        id: 'cyber-bot',
        displayName: 'Cyber Bot',
        description: 'Fallback companion',
        spritesheetPath: 'spritesheet.png',
        spriteVersionNumber: 2,
        source: 'builtin',
        directoryPath: '',
        spriteUrl: '',
      };

    return {
      activePet,
      availablePets: this.packs,
      state: this.state,
      stateRow: STATE_ROW_MAP[this.state],
      bubbleText: this.profile.mutedBubbles ? '' : this.bubbleText,
      actionableBubble: !this.profile.mutedBubbles && this.actionableBubble,
      soundCueSeq: this.soundCueSeq,
      soundCueKind: this.soundCueKind,
      pomodoro: this.wellness.getStatus(),
      activeClones: this.clones.getSnapshots(),
      updatedAt: this.updatedAt,
      profile: { ...this.profile },
    };
  }

  public transition(
    nextState: PetAnimationState,
    bubble: string,
    revertAfterMs?: number,
    revertTarget: PetAnimationState = 'idle',
    actionable = false,
    bypassBubbleLock = false,
  ): PetRuntimeSnapshot {
    const bubbleProtected = !bypassBubbleLock && !actionable && Date.now() < this.bubbleLockedUntil;
    if (this.revertTimer && !bubbleProtected) {
      clearTimeout(this.revertTimer);
      this.revertTimer = null;
    }
    this.state = nextState;
    if (!bubbleProtected) {
      this.bubbleText = bubble;
      this.actionableBubble = actionable;
    }
    this.updatedAt = Date.now();

    if (!bubbleProtected && revertAfterMs && revertAfterMs > 0) {
      this.revertTimer = setTimeout(() => {
        this.revertTimer = null;
        const activeClones = this.clones.getActiveCount();
        if (revertTarget === 'idle' && activeClones > 0) {
          this.transition('waiting', this.formatSwarmSupervisingLine(activeClones), undefined, 'waiting', false, true);
          return;
        }
        const idleMsg = formatPersonaLine(this.profile.persona, 'idle', { level: this.profile.level });
        this.transition(revertTarget, revertTarget === 'idle' ? idleMsg : this.bubbleText, undefined, 'idle', false, true);
      }, revertAfterMs);
      this.revertTimer.unref();
    }
    return this.notifyListeners();
  }

  private handleLiveToolStart(evt: ParsedToolStartEvent): void {
    if (evt.toolName === 'update_focus' || evt.toolName === 'update_steps') return;
    const info = classifyToolAction(evt.toolName, evt.args);
    const isClone = this.clones.markConversationActivity(evt.conversationId, false);
    if (isClone) {
      this.clones.updateCloneState(evt.conversationId, info.state);
      const active = this.clones.getActiveCount();
      if (this.state === 'idle' && active > 0) {
        this.transition('waiting', this.formatSwarmSupervisingLine(active), undefined, 'waiting', false, true);
      }
      return;
    }
    const line = formatPersonaLine(this.profile.persona, info.slot, {
      target: info.target,
      level: this.profile.level,
    });
    this.transition(info.state, line, 60000, 'running');
  }

  public handleHookEvent(event: HookEventPayload, nowOverrideMs?: number): PetRuntimeSnapshot {
    const convId = event.conversationId ?? '';
    if (convId && event.transcriptPath) {
      this.transcriptWatcher.attach(convId, event.transcriptPath);
    }

    const isStop = event.hookEventName === 'Stop';
    const isClone = convId ? this.clones.markConversationActivity(convId, isStop) : false;
    if (isClone && convId) {
      return this.handleCloneHookEvent(convId, event);
    }

    const p = this.profile.persona;
    const lv = this.profile.level;
    switch (event.hookEventName) {
      case 'SessionStart':
        this.analytics.recordSessionStart();
        this.transition('waving', formatPersonaLine(p, 'session_start', { level: lv }), 4000, 'idle');
        break;
      case 'PreInvocation':
        this.analytics.recordInvocation();
        this.transition('running', formatPersonaLine(p, 'thinking', { level: lv }), 45000, 'waiting');
        break;
      case 'PostToolUse':
        this.handlePostToolUse(event);
        break;
      case 'PostInvocation':
        this.transition('running', formatPersonaLine(p, 'post_inv', { level: lv }), 30000, 'idle');
        break;
      case 'Stop':
        if (convId) this.transcriptWatcher.detach(convId);
        this.handleStopEvent(event);
        break;
      default:
        break;
    }

    // Record & evaluate wellness reminders AFTER hook transition so reminders are not
    // immediately overwritten in the same tick.
    this.wellness.recordCodingActivity({
      enabled: this.profile.wellnessReminderEnabled,
      sedentaryMinutes: this.profile.sedentaryMinutes,
      nowMs: nowOverrideMs,
    });
    return this.getSnapshot();
  }

  private formatSwarmSupervisingLine(activeCount: number): string {
    return this.profile.persona === 'silent'
      ? `👥 x${activeCount}`
      : `👥 Swarm 分身协同干活中 (${activeCount})...`;
  }

  private handleSwarmWorkerKilled(label: string): void {
    const removed = this.clones.removeCloneByLabel(label);
    if (!removed) return;
    const remaining = this.clones.getActiveCount();
    if (remaining === 0 && this.state === 'waiting') {
      const idleMsg = formatPersonaLine(this.profile.persona, 'idle', { level: this.profile.level });
      this.transition('idle', idleMsg, undefined, 'idle', false, true);
    } else if (remaining > 0 && this.state === 'waiting') {
      this.transition('waiting', this.formatSwarmSupervisingLine(remaining), undefined, 'waiting', false, true);
    }
  }

  private handleCloneHookEvent(convId: string, event: HookEventPayload): PetRuntimeSnapshot {
    if (event.hookEventName === 'PreInvocation') {
      this.clones.updateCloneState(convId, 'running');
      return this.getSnapshot();
    }
    if (event.hookEventName === 'PostToolUse') {
      this.profile.totalToolsRun += 1;
      const info = classifyToolAction(event.toolCall?.name ?? 'tool', event.toolCall?.args);
      const hasErr = Boolean(event.error && event.error.trim().length > 0);
      this.analytics.recordToolUse(info.category, hasErr ? 0 : info.expGain, hasErr);
      if (!hasErr) this.addExp(info.expGain);
      else this.saveProfile();
      this.clones.updateCloneState(convId, hasErr ? 'failed' : info.state);
      return this.getSnapshot();
    }
    if (event.hookEventName === 'Stop') {
      this.transcriptWatcher.detach(convId);
      const { merged, bonusExp, combo } = this.clones.completeAndMergeClone(convId);
      if (merged && bonusExp > 0) {
        this.analytics.recordTaskCompleted(bonusExp);
        this.addExp(bonusExp);
        const msg =
          this.profile.persona === 'silent'
            ? `⚡ x${combo}`
            : `⚡ 分身合体 x${combo}！连击 +${bonusExp} EXP`;
        return this.transition('jumping', msg, 3200, this.state === 'idle' ? 'idle' : 'running');
      }
    }
    return this.getSnapshot();
  }

  private handlePostToolUse(event: HookEventPayload): PetRuntimeSnapshot {
    this.profile.totalToolsRun += 1;
    const p = this.profile.persona;
    const toolName = event.toolCall?.name ?? 'tool';
    const info = classifyToolAction(toolName, event.toolCall?.args);

    if (toolName === 'invoke_subagent' || (toolName === 'swarm' && event.toolCall?.args?.action === 'add')) {
      const label = sanitizeShortLabel(
        event.toolCall?.args?.name ?? event.toolCall?.args?.TypeName ?? event.toolCall?.args?.Role ?? 'subagent',
        12,
      );
      if (event.conversationId) this.transcriptWatcher.drainNow(event.conversationId);
      this.analytics.recordToolUse('other', 4, false);
      this.addExp(4);
      return this.transition('waving', `👥 召唤影分身 [${label}] 协同出击！`, 4000, 'running');
    }

    if (event.error && event.error.trim().length > 0) {
      this.analytics.recordToolUse(info.category, 0, true);
      this.saveProfile();
      return this.transition('failed', formatPersonaLine(p, 'error'), 4500, 'running');
    }

    this.analytics.recordToolUse(info.category, info.expGain, false);
    const leveledUp = this.addExp(info.expGain);
    const line = leveledUp
      ? formatPersonaLine(p, 'level_up', { level: this.profile.level })
      : formatPersonaLine(p, info.slot, { target: info.target, level: this.profile.level });
    return this.transition(info.state, line, 15000, 'running');
  }

  private handleStopEvent(event: HookEventPayload): PetRuntimeSnapshot {
    const reason = event.terminationReason ?? 'NO_TOOL_CALL';
    const p = this.profile.persona;
    if (reason === 'ERROR') {
      return this.transition('failed', formatPersonaLine(p, 'stop_error'), 5000, 'idle');
    }
    if (reason === 'USER_CANCELED') {
      return this.transition('waiting', formatPersonaLine(p, 'canceled'), 3500, 'idle');
    }
    if (this.clones.hasActiveSwarmWorkers()) {
      return this.transition(
        'waiting',
        this.formatSwarmSupervisingLine(this.clones.getActiveCount()),
        undefined,
        'waiting',
        false,
      );
    }
    this.profile.totalTasksCompleted += 1;
    this.analytics.recordTaskCompleted(12);
    const leveledUp = this.addExp(12);
    this.emitSound('task_done');
    const slot: SpeechSlot = leveledUp ? 'level_up' : 'done';
    return this.transition(
      'jumping',
      formatPersonaLine(p, slot, { level: this.profile.level }),
      11000,
      'idle',
      true,
    );
  }

  public triggerDemoClones(): PetRuntimeSnapshot {
    this.clones.spawnDemoSquad((bonusExp, combo) => {
      this.addExp(bonusExp);
      const msg =
        this.profile.persona === 'silent'
          ? `⚡ x${combo}`
          : `⚡ 分身合体 x${combo}！连击 +${bonusExp} EXP`;
      this.transition('jumping', msg, 2800, 'idle');
    });
    return this.transition('waving', '👥 影分身小队出击！协同加速中~', 3400, 'idle');
  }

  public switchSkin(petId: string): PetRuntimeSnapshot | null {
    const target = this.packs.find((p) => p.id === petId);
    if (!target) return null;
    this.profile.activePetId = target.id;
    this.saveProfile();
    return this.transition('waving', `✨ 已切换为 ${target.displayName}！`, 3000, 'idle');
  }

  public updatePrefs(prefs: PetPrefsPatch): PetRuntimeSnapshot {
    const personaChanged = prefs.persona && prefs.persona !== this.profile.persona;
    Object.assign(this.profile, prefs);
    this.updatedAt = Date.now();
    this.saveProfile();
    if (personaChanged) {
      return this.transition(
        'waving',
        formatPersonaLine(this.profile.persona, 'persona_switched', { level: this.profile.level }),
        3500,
        'idle',
      );
    }
    return this.notifyListeners();
  }

  public drainTranscriptForTest(conversationId: string): void {
    this.transcriptWatcher.drainNow(conversationId);
  }

  public dispose(): void {
    if (this.revertTimer) clearTimeout(this.revertTimer);
    this.revertTimer = null;
    this.wellness.dispose();
    this.transcriptWatcher.dispose();
    this.clones.dispose();
    this.listeners.clear();
  }
}
