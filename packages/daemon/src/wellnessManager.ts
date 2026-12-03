import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PomodoroStatus } from './types.js';

const SESSION_GAP_RESET_MS = 20 * 60 * 1000;
const REMINDER_COOLDOWN_MS = 60 * 60 * 1000;
const MONITOR_INTERVAL_MS = 30 * 1000;

interface PersistedWellnessState {
  streakStartedAt: number;
  lastActivityAt: number;
  lastSedentaryAlertAt: number;
  lastLateNightAlertAt: number;
}

export interface WellnessCallbacks {
  getSettings: () => { enabled: boolean; sedentaryMinutes: number };
  onTick: () => void;
  onPomodoroFinished: (minutesCompleted: number) => void;
  onWellnessReminder: (kind: 'sedentary' | 'late_night', continuousMinutes: number) => void;
}

export class WellnessAndPomodoroManager {
  private pomodoroActive = false;
  private pomodoroTotalSec = 25 * 60;
  private pomodoroEndAt = 0;
  private pomodoroTimer: NodeJS.Timeout | null = null;
  private monitorTimer: NodeJS.Timeout | null = null;

  private streakStartedAt = 0;
  private lastActivityAt = 0;
  private lastSedentaryAlertAt = 0;
  private lastLateNightAlertAt = 0;

  private readonly statePath: string;
  private readonly callbacks: WellnessCallbacks;

  constructor(dataDir: string, callbacks: WellnessCallbacks) {
    mkdirSync(dataDir, { recursive: true });
    this.statePath = join(dataDir, 'pet-wellness.json');
    this.callbacks = callbacks;
    this.loadPersistedState();

    this.monitorTimer = setInterval(() => {
      this.evaluateReminders(Date.now());
    }, MONITOR_INTERVAL_MS);
    this.monitorTimer.unref();
  }

  private loadPersistedState(): void {
    if (!existsSync(this.statePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.statePath, 'utf8')) as Partial<PersistedWellnessState>;
      this.streakStartedAt = typeof parsed.streakStartedAt === 'number' ? parsed.streakStartedAt : 0;
      this.lastActivityAt = typeof parsed.lastActivityAt === 'number' ? parsed.lastActivityAt : 0;
      this.lastSedentaryAlertAt =
        typeof parsed.lastSedentaryAlertAt === 'number' ? parsed.lastSedentaryAlertAt : 0;
      this.lastLateNightAlertAt =
        typeof parsed.lastLateNightAlertAt === 'number' ? parsed.lastLateNightAlertAt : 0;
    } catch (err) {
      console.error('[WellnessManager] Failed loading persisted wellness state:', err);
    }
  }

  private savePersistedState(): void {
    const payload: PersistedWellnessState = {
      streakStartedAt: this.streakStartedAt,
      lastActivityAt: this.lastActivityAt,
      lastSedentaryAlertAt: this.lastSedentaryAlertAt,
      lastLateNightAlertAt: this.lastLateNightAlertAt,
    };
    try {
      writeFileSync(this.statePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    } catch (err) {
      console.error('[WellnessManager] Failed saving wellness state:', err);
    }
  }

  public startPomodoro(durationMinutes: number): void {
    this.stopPomodoro(false);
    const safeMin = Math.max(1, Math.min(180, Math.round(durationMinutes)));
    this.pomodoroTotalSec = safeMin * 60;
    this.pomodoroEndAt = Date.now() + this.pomodoroTotalSec * 1000;
    this.pomodoroActive = true;

    this.pomodoroTimer = setInterval(() => {
      if (!this.pomodoroActive) return;
      const rem = Math.max(0, Math.ceil((this.pomodoroEndAt - Date.now()) / 1000));
      if (rem <= 0) {
        const completedMin = Math.round(this.pomodoroTotalSec / 60);
        this.stopPomodoro(false);
        this.callbacks.onPomodoroFinished(completedMin);
      } else {
        this.callbacks.onTick();
      }
    }, 1000);
    this.pomodoroTimer.unref();
    this.callbacks.onTick();
  }

  public stopPomodoro(notify = true): void {
    this.pomodoroActive = false;
    this.pomodoroEndAt = 0;
    if (this.pomodoroTimer) {
      clearInterval(this.pomodoroTimer);
      this.pomodoroTimer = null;
    }
    if (notify) {
      this.callbacks.onTick();
    }
  }

  public recordCodingActivity(opts: {
    enabled: boolean;
    sedentaryMinutes: number;
    nowMs?: number;
  }): void {
    const now = opts.nowMs ?? Date.now();
    if (
      this.lastActivityAt === 0 ||
      now < this.lastActivityAt ||
      now - this.lastActivityAt > SESSION_GAP_RESET_MS
    ) {
      this.streakStartedAt = now;
    }
    this.lastActivityAt = now;
    this.savePersistedState();
    this.evaluateReminders(now, opts.enabled, opts.sedentaryMinutes);
  }

  private evaluateReminders(now: number, enabledOverride?: boolean, sedentaryOverride?: number): void {
    const settings = this.callbacks.getSettings();
    const enabled = enabledOverride ?? settings.enabled;
    const sedentaryMinutes = sedentaryOverride ?? settings.sedentaryMinutes;
    if (!enabled) return;

    const inActiveStreak =
      this.streakStartedAt > 0 && now - this.lastActivityAt <= SESSION_GAP_RESET_MS;
    const continuousMs = inActiveStreak ? Math.max(0, now - this.streakStartedAt) : 0;
    const thresholdMs = Math.max(5, sedentaryMinutes) * 60 * 1000;

    if (
      inActiveStreak &&
      continuousMs >= thresholdMs &&
      now - this.lastSedentaryAlertAt >= REMINDER_COOLDOWN_MS
    ) {
      this.lastSedentaryAlertAt = now;
      this.savePersistedState();
      this.callbacks.onWellnessReminder('sedentary', Math.round(continuousMs / 60000));
      return;
    }

    const d = new Date(now);
    const hm = d.getHours() * 60 + d.getMinutes();
    const isLateNight = hm >= 23 * 60 + 30 || hm <= 4 * 60 + 30;
    if (isLateNight && now - this.lastLateNightAlertAt >= REMINDER_COOLDOWN_MS) {
      this.lastLateNightAlertAt = now;
      this.savePersistedState();
      this.callbacks.onWellnessReminder('late_night', Math.round(continuousMs / 60000));
    }
  }

  public getStatus(nowOverrideMs?: number): PomodoroStatus {
    const now = nowOverrideMs ?? Date.now();
    const remainingSec = this.pomodoroActive
      ? Math.max(0, Math.ceil((this.pomodoroEndAt - now) / 1000))
      : 0;
    const continuousActiveMinutes =
      this.streakStartedAt > 0 && now - this.lastActivityAt <= SESSION_GAP_RESET_MS
        ? Math.max(0, Math.floor((now - this.streakStartedAt) / 60000))
        : 0;

    return {
      active: this.pomodoroActive && remainingSec > 0,
      totalSec: this.pomodoroTotalSec,
      remainingSec,
      continuousActiveMinutes,
    };
  }

  public dispose(): void {
    this.stopPomodoro(false);
    if (this.monitorTimer) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }
  }
}
