import type { SoundCueKind } from '../engine/soundSynth';

export type PetAnimationState =
  | 'idle'
  | 'running-right'
  | 'running-left'
  | 'waving'
  | 'jumping'
  | 'failed'
  | 'waiting'
  | 'running'
  | 'review';

export interface PetPackInfo {
  id: string;
  displayName: string;
  description: string;
  spritesheetPath: string;
  spriteVersionNumber: 1 | 2;
  source: 'builtin' | 'codex' | 'custom';
  directoryPath: string;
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
  persona?: string;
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

export interface SubagentCloneSnapshot {
  cloneId: string;
  slotIndex: 0 | 1 | 2;
  label: string;
  state: PetAnimationState;
  stateRow: number;
  merging: boolean;
}

export interface PetRuntimeSnapshot {
  activePet: PetPackInfo;
  availablePets: PetPackInfo[];
  state: PetAnimationState;
  stateRow: number;
  bubbleText: string;
  actionableBubble?: boolean;
  soundCueSeq?: number;
  soundCueKind?: SoundCueKind | null;
  pomodoro?: PomodoroStatus;
  activeClones?: SubagentCloneSnapshot[];
  updatedAt: number;
  profile: PetProfileData;
}

export const CODEX_CELL_WIDTH = 192;
export const CODEX_CELL_HEIGHT = 208;
export const CODEX_COLUMNS = 8;

export const ROW_FRAME_CONFIG: Record<number, { frames: number; fps: number }> = {
  0: { frames: 6, fps: 5.5 },
  1: { frames: 8, fps: 7.5 },
  2: { frames: 8, fps: 7.5 },
  3: { frames: 4, fps: 6 },
  4: { frames: 5, fps: 6 },
  5: { frames: 8, fps: 6.5 },
  6: { frames: 6, fps: 6 },
  7: { frames: 6, fps: 7.5 },
  8: { frames: 6, fps: 6 },
};
