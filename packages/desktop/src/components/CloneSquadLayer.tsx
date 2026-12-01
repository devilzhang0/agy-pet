import React, { useEffect, useRef } from 'react';
import { SpriteAnimator } from '../engine/spriteAnimator';
import {
  CODEX_CELL_HEIGHT,
  CODEX_CELL_WIDTH,
  type SubagentCloneSnapshot,
} from '../types/pet';

interface CloneItemProps {
  clone: SubagentCloneSnapshot;
  spriteUrl: string;
  spriteVersion: 1 | 2;
}

const SingleCloneSprite: React.FC<CloneItemProps> = ({
  clone,
  spriteUrl,
  spriteVersion,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const animatorRef = useRef<SpriteAnimator>(new SpriteAnimator());

  useEffect(() => {
    if (spriteUrl) {
      void animatorRef.current.loadSheet(spriteUrl, spriteVersion);
    }
  }, [spriteUrl, spriteVersion]);

  useEffect(() => {
    animatorRef.current.setRow(clone.stateRow);
  }, [clone.stateRow]);

  useEffect(() => {
    let raf = 0;
    const render = (ts: number) => {
      const ctx = canvasRef.current?.getContext('2d');
      if (ctx) {
        animatorRef.current.drawFrame(ctx, ts);
      }
      raf = window.requestAnimationFrame(render);
    };
    raf = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(raf);
  }, []);

  return (
    <div
      className={`clone-unit slot-${clone.slotIndex} ${clone.merging ? 'clone-merging' : ''}`}
    >
      <div className="clone-badge">
        {clone.merging ? '✨ 合体!' : `⚡ ${clone.label}`}
      </div>
      <canvas
        ref={canvasRef}
        width={CODEX_CELL_WIDTH}
        height={CODEX_CELL_HEIGHT}
        className="clone-canvas"
      />
    </div>
  );
};

interface CloneSquadLayerProps {
  clones: SubagentCloneSnapshot[];
  spriteUrl: string;
  spriteVersion: 1 | 2;
}

export const CloneSquadLayer: React.FC<CloneSquadLayerProps> = ({
  clones,
  spriteUrl,
  spriteVersion,
}) => {
  if (!clones || clones.length === 0) {
    return null;
  }

  return (
    <div className="clone-squad-layer">
      {clones.map((c) => (
        <SingleCloneSprite
          key={c.cloneId}
          clone={c}
          spriteUrl={spriteUrl}
          spriteVersion={spriteVersion}
        />
      ))}
    </div>
  );
};
