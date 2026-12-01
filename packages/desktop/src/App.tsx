import React, { useEffect, useRef, useState } from 'react';
import { CloneSquadLayer } from './components/CloneSquadLayer';
import { ContextMenu } from './components/ContextMenu';
import { PomodoroRing } from './components/PomodoroRing';
import { SpeechBubble } from './components/SpeechBubble';
import { playGentleChime } from './engine/soundSynth';
import { SpriteAnimator } from './engine/spriteAnimator';
import { useDaemonStream } from './hooks/useDaemonStream';
import {
  applyWindowScale,
  focusAntigravityHostWindow,
  hideWindowToTray,
  nudgeWindowHorizontally,
  resetWindowBottomRight,
  restoreWindowPosition,
  startWindowDrag,
  subscribeGazeSector,
  subscribePositionSettled,
  syncBubbleClickableState,
  syncEngineFlags,
  syncMenuOpenState,
} from './hooks/useTauriBridge';
import { CODEX_CELL_HEIGHT, CODEX_CELL_WIDTH } from './types/pet';

export const App: React.FC = () => {
  const {
    snapshot,
    connected,
    switchSkin,
    triggerState,
    togglePomodoro,
    dismissActionable,
    updatePrefs,
  } = useDaemonStream();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const animatorRef = useRef<SpriteAnimator>(new SpriteAnimator());
  const walkDirRef = useRef<1 | -1>(1);
  const restoredPosRef = useRef<boolean>(false);
  const lastSoundSeqRef = useRef<number | null>(null);
  const dragOriginRef = useRef<{ x: number; y: number; active: boolean }>({
    x: 0,
    y: 0,
    active: false,
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [walkOverrideRow, setWalkOverrideRow] = useState<number | null>(null);

  useEffect(() => {
    if (!connected || restoredPosRef.current) return;
    restoredPosRef.current = true;
    lastSoundSeqRef.current = snapshot.soundCueSeq ?? 0;
    void applyWindowScale(snapshot.profile.scalePreset).then(() =>
      restoreWindowPosition(snapshot.profile.savedX, snapshot.profile.savedY),
    );
  }, [
    connected,
    snapshot.profile.scalePreset,
    snapshot.profile.savedX,
    snapshot.profile.savedY,
    snapshot.soundCueSeq,
  ]);

  useEffect(() => {
    const seq = snapshot.soundCueSeq ?? 0;
    if (lastSoundSeqRef.current === null) {
      lastSoundSeqRef.current = seq;
      return;
    }
    if (seq > lastSoundSeqRef.current) {
      lastSoundSeqRef.current = seq;
      if (snapshot.profile.soundEnabled && snapshot.soundCueKind) {
        playGentleChime(snapshot.soundCueKind);
      }
    }
  }, [snapshot.soundCueSeq, snapshot.soundCueKind, snapshot.profile.soundEnabled]);

  useEffect(() => {
    if (!restoredPosRef.current) return;
    void applyWindowScale(snapshot.profile.scalePreset);
  }, [snapshot.profile.scalePreset]);

  useEffect(() => {
    void syncEngineFlags(
      snapshot.profile.gravityEnabled,
      snapshot.profile.autoHideFullscreen,
      snapshot.profile.titlebarPerchEnabled,
    );
  }, [
    snapshot.profile.gravityEnabled,
    snapshot.profile.autoHideFullscreen,
    snapshot.profile.titlebarPerchEnabled,
  ]);

  useEffect(() => {
    void syncBubbleClickableState(Boolean(snapshot.actionableBubble));
  }, [snapshot.actionableBubble]);

  useEffect(() => {
    void syncMenuOpenState(menuOpen);
  }, [menuOpen]);

  useEffect(() => {
    if (snapshot.activePet.spriteUrl) {
      void animatorRef.current.loadSheet(
        snapshot.activePet.spriteUrl,
        snapshot.activePet.spriteVersionNumber,
      );
    }
  }, [snapshot.activePet.spriteUrl, snapshot.activePet.spriteVersionNumber]);

  useEffect(() => {
    const effectiveRow = walkOverrideRow ?? snapshot.stateRow;
    animatorRef.current.setRow(effectiveRow);
  }, [snapshot.stateRow, walkOverrideRow]);

  useEffect(() => {
    let unlistenGaze: (() => void) | null = null;
    let unlistenPos: (() => void) | null = null;

    void subscribeGazeSector((sector) => {
      animatorRef.current.setGazeSector(sector);
    }).then((fn) => {
      unlistenGaze = fn;
    });

    void subscribePositionSettled((x, y) => {
      updatePrefs({ savedX: x, savedY: y });
    }).then((fn) => {
      unlistenPos = fn;
    });

    return () => {
      unlistenGaze?.();
      unlistenPos?.();
    };
  }, [updatePrefs]);

  useEffect(() => {
    let rafId = 0;
    const renderLoop = (ts: number) => {
      const ctx = canvasRef.current?.getContext('2d');
      if (ctx) {
        animatorRef.current.drawFrame(ctx, ts);
      }
      rafId = window.requestAnimationFrame(renderLoop);
    };
    rafId = window.requestAnimationFrame(renderLoop);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  useEffect(() => {
    if (snapshot.state !== 'idle' || snapshot.profile.pinnedPosition || menuOpen) {
      setWalkOverrideRow(null);
      return;
    }
    const timer = window.setInterval(async () => {
      if (Math.random() < 0.55) {
        setWalkOverrideRow(null);
        return;
      }
      const dir = walkDirRef.current;
      setWalkOverrideRow(dir === 1 ? 1 : 2);
      const hitEdge = await nudgeWindowHorizontally(dir * 8);
      if (hitEdge) {
        walkDirRef.current = dir === 1 ? -1 : 1;
      }
    }, 900);
    return () => window.clearInterval(timer);
  }, [snapshot.state, snapshot.profile.pinnedPosition, menuOpen]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || menuOpen) return;
    dragOriginRef.current = { x: e.clientX, y: e.clientY, active: true };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragOriginRef.current.active || (e.buttons & 1) === 0) {
      dragOriginRef.current.active = false;
      return;
    }
    const dist = Math.hypot(
      e.clientX - dragOriginRef.current.x,
      e.clientY - dragOriginRef.current.y,
    );
    if (dist >= 4) {
      dragOriginRef.current.active = false;
      void startWindowDrag();
    }
  };

  return (
    <div
      className="pet-stage"
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuOpen((prev) => !prev);
      }}
    >
      <SpeechBubble
        text={snapshot.bubbleText}
        level={snapshot.profile.level}
        actionable={Boolean(snapshot.actionableBubble)}
        onActivateHost={() => {
          dismissActionable();
          void focusAntigravityHostWindow();
        }}
      />

      {menuOpen && (
        <ContextMenu
          activePetId={snapshot.activePet.id}
          pets={snapshot.availablePets}
          profile={snapshot.profile}
          pomodoro={snapshot.pomodoro}
          onSelectPet={switchSkin}
          onTogglePomodoro={() => togglePomodoro(Boolean(snapshot.pomodoro?.active))}
          onUpdatePrefs={updatePrefs}
          onResetPosition={() => {
            void resetWindowBottomRight();
            updatePrefs({ savedX: null, savedY: null, titlebarPerchEnabled: false });
          }}
          onCloseMenu={() => setMenuOpen(false)}
          onHideToTray={() => void hideWindowToTray()}
        />
      )}

      <CloneSquadLayer
        clones={snapshot.activeClones ?? []}
        spriteUrl={snapshot.activePet.spriteUrl}
        spriteVersion={snapshot.activePet.spriteVersionNumber}
      />

      <PomodoroRing pomodoro={snapshot.pomodoro} />

      <canvas
        ref={canvasRef}
        width={CODEX_CELL_WIDTH}
        height={CODEX_CELL_HEIGHT}
        className="sprite-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={() => {
          dragOriginRef.current.active = false;
        }}
        onDoubleClick={() => {
          triggerState('jumping', `💖 ${snapshot.activePet.displayName} 充满干劲！`, 3000);
        }}
      />
    </div>
  );
};
