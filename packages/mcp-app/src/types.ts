export type PetPersonaId = 'kawaii' | 'geek' | 'snarky' | 'silent';
export type TabKey = 'skins' | 'report' | 'persona';

export interface PetPackInfo {
  id: string;
  displayName: string;
  description: string;
  spritesheetPath: string;
  spriteVersionNumber: 1 | 2;
  source: 'builtin' | 'codex' | 'custom';
  spriteUrl: string;
}

export interface PomodoroStatus {
  active: boolean;
  totalSec: number;
  remainingSec: number;
  continuousActiveMinutes: number;
}

export interface PetProfileData {
  activePetId: string;
  persona: PetPersonaId;
  exp: number;
  level: number;
  totalToolsRun: number;
  totalTasksCompleted: number;
  mutedBubbles: boolean;
  pinnedPosition: boolean;
  savedX: number | null;
  savedY: number | null;
  scalePreset: number;
  gravityEnabled: boolean;
  autoHideFullscreen: boolean;
  soundEnabled: boolean;
  titlebarPerchEnabled: boolean;
  wellnessReminderEnabled: boolean;
  pomodoroMinutes: number;
  sedentaryMinutes: number;
}

export interface PetRuntimeSnapshot {
  activePet: PetPackInfo;
  availablePets: PetPackInfo[];
  state: string;
  stateRow: number;
  bubbleText: string;
  pomodoro?: PomodoroStatus;
  activeClones?: Array<{
    cloneId: string;
    slotIndex: number;
    label: string;
    state: string;
    merging: boolean;
  }>;
  updatedAt: number;
  profile: PetProfileData;
}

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

export interface PersonaMeta {
  id: PetPersonaId;
  name: string;
  badge: string;
  tagline: string;
  sampleLine: string;
}

export interface DashboardData {
  initialTab?: TabKey;
  snapshot: PetRuntimeSnapshot;
  weeklyReport: WeeklyReportSummary;
  personas: PersonaMeta[];
}
