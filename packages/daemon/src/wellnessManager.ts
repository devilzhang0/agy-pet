import type { PomodoroStatus } from './types.js';

const SESSION_GAP_RESET_MS = 20 * 60 * 1000;
const REMINDER_COOLDOWN_MS = 60 * 60 * 1000;

export interface WellnessCallbacks {
  onTick: () => void;
  onPomodoroFinished: (minutesCompleted: number) => void;
  onWellnessReminder: (kind: 'sedentary' | 'late_night', continuousMinutes: number) => void;
}

export class WellnessAndPomodoroManager {
  private pomodoroActive = false;
  private pomodoroTotalSec = 25 * 60;
  private pomodoroEndAt = 0;
  private pomodoroTimer: NodeJS.Timeout | null = null;

  private streakStartedAt = 0;
  private lastActivityAt = 0;
  private lastSedentaryAlertAt = 0;
  private lastLateNightAlertAt = 0;

  private readonly callbacks: WellnessCallbacks;

  constructor(callbacks: WellnessCallbacks) {
    this.callbacks = callbacks;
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
    if (this.lastActivityAt === 0 || now - this.lastActivityAt > SESSION_GAP_RESET_MS) {
      this.streakStartedAt = now;
    }
    this.lastActivityAt = now;

    if (!opts.enabled) return;

    const thresholdMs = Math.max(5, opts.sedentaryMinutes) * 60 * 1000;
    const continuousMs = now - this.streakStartedAt;
    if (
      continuousMs >= thresholdMs &&
      now - this.lastSedentaryAlertAt >= REMINDER_COOLDOWN_MS
    ) {
      this.lastSedentaryAlertAt = now;
      this.callbacks.onWellnessReminder('sedentary', Math.round(continuousMs / 60000));
      return;
    }

    const d = new Date(now);
    const hm = d.getHours() * 60 + d.getMinutes();
    const isLateNight = hm >= 23 * 60 + 30 || hm <= 4 * 60 + 30;
    if (isLateNight && now - this.lastLateNightAlertAt >= REMINDER_COOLDOWN_MS) {
      this.lastLateNightAlertAt = now;
      this.callbacks.onWellnessReminder('late_night', Math.round(continuousMs / 60000));
    }
  }

  public getStatus(): PomodoroStatus {
    const now = Date.now();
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
  }
}
