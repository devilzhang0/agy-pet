import { useCallback, useEffect, useState } from 'react';
import type { PetAnimationState, PetProfileData, PetRuntimeSnapshot } from '../types/pet';
import { quitDesktopPet, resolveDaemonPort } from './useTauriBridge';

const FALLBACK_SNAPSHOT: PetRuntimeSnapshot = {
  activePet: {
    id: 'cyber-bot',
    displayName: 'Cyber Bot',
    description: 'Built-in pixel companion',
    spritesheetPath: 'spritesheet.png',
    spriteVersionNumber: 2,
    source: 'builtin',
    directoryPath: '',
    spriteUrl: '',
  },
  availablePets: [],
  state: 'idle',
  stateRow: 0,
  bubbleText: '🔌 正在连接 Antigravity...',
  actionableBubble: false,
  soundCueSeq: 0,
  soundCueKind: null,
  pomodoro: { active: false, totalSec: 1500, remainingSec: 0, continuousActiveMinutes: 0 },
  activeClones: [],
  updatedAt: Date.now(),
  profile: {
    activePetId: 'cyber-bot',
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
  },
};

export type PrefsUpdatePayload = Partial<
  Omit<PetProfileData, 'activePetId' | 'exp' | 'level' | 'totalToolsRun' | 'totalTasksCompleted'>
>;

export function useDaemonStream() {
  const [baseUrl, setBaseUrl] = useState<string>('');
  const [snapshot, setSnapshot] = useState<PetRuntimeSnapshot>(FALLBACK_SNAPSHOT);
  const [connected, setConnected] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    void resolveDaemonPort().then((port) => {
      if (active) setBaseUrl(`http://127.0.0.1:${port}`);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!baseUrl) return;
    let closed = false;
    let source: EventSource | null = null;
    let retryTimer: number | null = null;

    const connect = () => {
      if (closed) return;
      source = new EventSource(`${baseUrl}/api/events`);
      source.onopen = () => setConnected(true);
      source.addEventListener('shutdown', () => {
        closed = true;
        source?.close();
        void quitDesktopPet();
      });
      source.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(evt.data) as PetRuntimeSnapshot;
          setSnapshot(parsed);
        } catch (err) {
          console.warn('[DaemonStream] Invalid SSE JSON:', err);
        }
      };
      source.onerror = () => {
        setConnected(false);
        source?.close();
        if (!closed) {
          retryTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      source?.close();
    };
  }, [baseUrl]);

  const postControl = useCallback(
    async (payload: Record<string, unknown>) => {
      if (!baseUrl) return;
      try {
        const res = await fetch(`${baseUrl}/api/control`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (res.ok) {
          const data = (await res.json()) as { snapshot?: PetRuntimeSnapshot };
          if (data.snapshot) setSnapshot(data.snapshot);
        }
      } catch (err) {
        console.warn('[DaemonStream] Control request failed:', err);
      }
    },
    [baseUrl],
  );

  const switchSkin = useCallback(
    (petId: string) => void postControl({ action: 'switch_skin', petId }),
    [postControl],
  );

  const triggerState = useCallback(
    (state: PetAnimationState, bubbleText?: string, durationMs = 3000) =>
      void postControl({ action: 'set_state', state, bubbleText, durationMs }),
    [postControl],
  );

  const togglePomodoro = useCallback(
    (activeNow: boolean) =>
      void postControl({ action: 'pomodoro', mode: activeNow ? 'stop' : 'start' }),
    [postControl],
  );

  const dismissActionable = useCallback(
    () => void postControl({ action: 'dismiss_actionable' }),
    [postControl],
  );

  const updatePrefs = useCallback(
    (prefs: PrefsUpdatePayload) => void postControl({ action: 'update_prefs', ...prefs }),
    [postControl],
  );

  return {
    snapshot,
    connected,
    switchSkin,
    triggerState,
    togglePomodoro,
    dismissActionable,
    updatePrefs,
  };
}
