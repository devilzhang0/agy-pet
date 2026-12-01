import React from 'react';
import type { PomodoroStatus } from '../types/pet';

interface PomodoroRingProps {
  pomodoro?: PomodoroStatus;
}

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const PomodoroRing: React.FC<PomodoroRingProps> = ({ pomodoro }) => {
  if (!pomodoro || !pomodoro.active || pomodoro.remainingSec <= 0) {
    return null;
  }

  const ratio = Math.max(
    0,
    Math.min(1, 1 - pomodoro.remainingSec / Math.max(1, pomodoro.totalSec)),
  );
  const radius = 8;
  const circum = 2 * Math.PI * radius;
  const dashOffset = circum * (1 - ratio);

  return (
    <div className="pomodoro-badge">
      <svg width="20" height="20" viewBox="0 0 22 22" className="pomodoro-svg">
        <circle
          cx="11"
          cy="11"
          r={radius}
          fill="none"
          stroke="rgba(148, 163, 184, 0.3)"
          strokeWidth="3"
        />
        <circle
          cx="11"
          cy="11"
          r={radius}
          fill="none"
          stroke="#f97316"
          strokeWidth="3"
          strokeDasharray={circum}
          strokeDashoffset={dashOffset}
          strokeLinecap="round"
          transform="rotate(-90 11 11)"
        />
      </svg>
      <span>{formatClock(pomodoro.remainingSec)}</span>
    </div>
  );
};
