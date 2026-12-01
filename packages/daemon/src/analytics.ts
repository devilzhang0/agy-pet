import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PetProfileData } from './types.js';

export type ToolCategory = 'read' | 'edit' | 'cmd' | 'other';

export interface DailyActivityRecord {
  date: string;
  sessions: number;
  invocations: number;
  readTools: number;
  editTools: number;
  cmdTools: number;
  otherTools: number;
  errors: number;
  tasksCompleted: number;
  expEarned: number;
}

export interface AchievementItem {
  id: string;
  icon: string;
  title: string;
  description: string;
  unlocked: boolean;
  progressText: string;
}

export interface WeeklyReportSummary {
  today: DailyActivityRecord;
  last7Days: DailyActivityRecord[];
  weekTotals: {
    invocations: number;
    tasksCompleted: number;
    totalTools: number;
    expEarned: number;
    readTools: number;
    editTools: number;
    cmdTools: number;
    otherTools: number;
    errors: number;
  };
  achievements: AchievementItem[];
}

interface StoredAnalyticsFile {
  days: Record<string, DailyActivityRecord>;
  totalErrorsHandled: number;
}

function formatLocalDay(dateObj: Date): string {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function emptyDayRecord(date: string): DailyActivityRecord {
  return {
    date,
    sessions: 0,
    invocations: 0,
    readTools: 0,
    editTools: 0,
    cmdTools: 0,
    otherTools: 0,
    errors: 0,
    tasksCompleted: 0,
    expEarned: 0,
  };
}

export class PetAnalyticsStore {
  private readonly filePath: string;
  private store: StoredAnalyticsFile;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.filePath = join(dataDir, 'pet-analytics.json');
    this.store = this.load();
  }

  private load(): StoredAnalyticsFile {
    const fallback: StoredAnalyticsFile = { days: {}, totalErrorsHandled: 0 };
    if (!existsSync(this.filePath)) return fallback;
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<StoredAnalyticsFile>;
      return {
        days: parsed.days ?? {},
        totalErrorsHandled: parsed.totalErrorsHandled ?? 0,
      };
    } catch (err) {
      console.error('[PetAnalytics] Failed loading analytics file:', err);
      return fallback;
    }
  }

  private save(): void {
    try {
      const sortedKeys = Object.keys(this.store.days).sort();
      if (sortedKeys.length > 21) {
        for (const oldKey of sortedKeys.slice(0, sortedKeys.length - 21)) {
          delete this.store.days[oldKey];
        }
      }
      writeFileSync(this.filePath, `${JSON.stringify(this.store, null, 2)}\n`, 'utf8');
    } catch (err) {
      console.error('[PetAnalytics] Failed saving analytics file:', err);
    }
  }

  private ensureToday(): DailyActivityRecord {
    const key = formatLocalDay(new Date());
    if (!this.store.days[key]) {
      this.store.days[key] = emptyDayRecord(key);
    }
    return this.store.days[key];
  }

  public recordSessionStart(): void {
    this.ensureToday().sessions += 1;
    this.save();
  }

  public recordInvocation(): void {
    this.ensureToday().invocations += 1;
    this.save();
  }

  public recordToolUse(category: ToolCategory, expGain: number, isError: boolean): void {
    const day = this.ensureToday();
    if (isError) {
      day.errors += 1;
      this.store.totalErrorsHandled += 1;
    } else {
      if (category === 'read') day.readTools += 1;
      else if (category === 'edit') day.editTools += 1;
      else if (category === 'cmd') day.cmdTools += 1;
      else day.otherTools += 1;
      day.expEarned += expGain;
    }
    this.save();
  }

  public recordTaskCompleted(expGain: number): void {
    const day = this.ensureToday();
    day.tasksCompleted += 1;
    day.expEarned += expGain;
    this.save();
  }

  public buildWeeklyReport(profile: PetProfileData, skinCount: number): WeeklyReportSummary {
    const now = new Date();
    const last7Days: DailyActivityRecord[] = [];
    for (let offset = 6; offset >= 0; offset--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
      const key = formatLocalDay(d);
      last7Days.push({ ...(this.store.days[key] ?? emptyDayRecord(key)) });
    }

    const today = last7Days[last7Days.length - 1] ?? emptyDayRecord(formatLocalDay(now));
    const weekTotals = last7Days.reduce(
      (acc, item) => {
        acc.invocations += item.invocations;
        acc.tasksCompleted += item.tasksCompleted;
        acc.readTools += item.readTools;
        acc.editTools += item.editTools;
        acc.cmdTools += item.cmdTools;
        acc.otherTools += item.otherTools;
        acc.errors += item.errors;
        acc.expEarned += item.expEarned;
        acc.totalTools += item.readTools + item.editTools + item.cmdTools + item.otherTools;
        return acc;
      },
      {
        invocations: 0,
        tasksCompleted: 0,
        totalTools: 0,
        expEarned: 0,
        readTools: 0,
        editTools: 0,
        cmdTools: 0,
        otherTools: 0,
        errors: 0,
      },
    );

    const achievements = computeAchievements(
      profile,
      skinCount,
      today,
      this.store.totalErrorsHandled,
    );
    return { today, last7Days, weekTotals, achievements };
  }
}

function computeAchievements(
  profile: PetProfileData,
  skinCount: number,
  today: DailyActivityRecord,
  totalErrors: number,
): AchievementItem[] {
  return [
    {
      id: 'first-bond',
      icon: '🌱',
      title: '初遇伙伴',
      description: '成功唤醒桌面宠物并完成首次任务协作',
      unlocked: profile.totalTasksCompleted >= 1 || profile.exp > 0,
      progressText: `${Math.min(1, profile.totalTasksCompleted)}/1`,
    },
    {
      id: 'focus-sprinter',
      icon: '🔥',
      title: '今日高产',
      description: '单日累计完成 8 次 Agent 协作任务',
      unlocked: today.tasksCompleted >= 8 || profile.totalTasksCompleted >= 15,
      progressText: `今日 ${today.tasksCompleted}/8`,
    },
    {
      id: 'tool-smith',
      icon: '🛠️',
      title: '百炼成钢',
      description: '累计驱动 Agent 执行 50 次工具调用',
      unlocked: profile.totalToolsRun >= 50,
      progressText: `${Math.min(50, profile.totalToolsRun)}/50`,
    },
    {
      id: 'bug-slayer',
      icon: '🐛',
      title: '排障达人',
      description: '经历并修复 3 次工具报错自检',
      unlocked: totalErrors >= 3,
      progressText: `${Math.min(3, totalErrors)}/3`,
    },
    {
      id: 'skin-collector',
      icon: '🎭',
      title: '百变星君',
      description: '图鉴内收集至少 3 款不同宠物皮肤',
      unlocked: skinCount >= 3,
      progressText: `${skinCount}/3`,
    },
    {
      id: 'elite-partner',
      icon: '👑',
      title: '黄金搭档',
      description: '将桌面宠物培养提升至 Lv.10',
      unlocked: profile.level >= 10,
      progressText: `Lv.${profile.level}/10`,
    },
  ];
}
