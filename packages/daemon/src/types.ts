import type { WeeklyReportSummary } from './analytics.js';
import type { PersonaMeta, PetPersonaId } from './personas.js';

export const PET_STATES = [
  'idle',
  'running-right',
  'running-left',
  'waving',
  'jumping',
  'failed',
  'waiting',
  'running',
  'review',
] as const;

export type PetAnimationState = (typeof PET_STATES)[number];

export type SoundCueKind = 'task_done' | 'pomodoro_done' | 'wellness';

export const STATE_ROW_MAP: Record<PetAnimationState, number> = {
  idle: 0,
  'running-right': 1,
  'running-left': 2,
  waving: 3,
  jumping: 4,
  failed: 5,
  waiting: 6,
  running: 7,
  review: 8,
};

export interface PetManifest {
  id: string;
  displayName: string;
  description: string;
  spritesheetPath: string;
  spriteVersionNumber: 1 | 2;
}

export interface PetPackInfo extends PetManifest {
  source: 'builtin' | 'codex' | 'custom';
  directoryPath: string;
  spriteUrl: string;
}

export interface SubagentCloneSnapshot {
  cloneId: string;
  slotIndex: 0 | 1 | 2;
  label: string;
  state: PetAnimationState;
  stateRow: number;
  merging: boolean;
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
  state: PetAnimationState;
  stateRow: number;
  bubbleText: string;
  actionableBubble: boolean;
  soundCueSeq: number;
  soundCueKind: SoundCueKind | null;
  pomodoro: PomodoroStatus;
  activeClones: SubagentCloneSnapshot[];
  updatedAt: number;
  profile: PetProfileData;
}

export interface PetHouseDashboardPayload {
  snapshot: PetRuntimeSnapshot;
  weeklyReport: WeeklyReportSummary;
  personas: PersonaMeta[];
}

export interface HookEventPayload {
  hookEventName: string;
  conversationId?: string;
  transcriptPath?: string;
  modelName?: string;
  lastUserInput?: string;
  terminationReason?: string;
  error?: string;
  toolCall?: {
    id?: string;
    name?: string;
    args?: Record<string, unknown>;
  };
}
