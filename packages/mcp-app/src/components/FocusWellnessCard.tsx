import React, { useEffect, useState } from 'react';
import { petBridge } from '../mcpClient';
import type { PetProfileData, PomodoroStatus } from '../types';

interface FocusWellnessCardProps {
  profile: PetProfileData;
  pomodoro?: PomodoroStatus;
  busy: boolean;
  onRunAction: (fn: () => Promise<unknown>) => void;
}

const POMO_PRESETS = [15, 25, 45] as const;
const SEDENTARY_PRESETS = [45, 60, 90] as const;

function formatMmSs(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const FocusWellnessCard: React.FC<FocusWellnessCardProps> = ({
  profile,
  pomodoro,
  busy,
  onRunAction,
}) => {
  const [pomoInput, setPomoInput] = useState<string>(String(profile.pomodoroMinutes ?? 25));
  const [sedInput, setSedInput] = useState<string>(String(profile.sedentaryMinutes ?? 90));

  useEffect(() => {
    setPomoInput(String(profile.pomodoroMinutes ?? 25));
  }, [profile.pomodoroMinutes]);

  useEffect(() => {
    setSedInput(String(profile.sedentaryMinutes ?? 90));
  }, [profile.sedentaryMinutes]);

  const applyPomodoroMinutes = (val: number) => {
    const clamped = Math.max(1, Math.min(180, Math.round(val)));
    setPomoInput(String(clamped));
    onRunAction(() => petBridge.sendUpdate({ kind: 'update_prefs', pomodoroMinutes: clamped }));
  };

  const applySedentaryMinutes = (val: number) => {
    const clamped = Math.max(5, Math.min(360, Math.round(val)));
    setSedInput(String(clamped));
    onRunAction(() => petBridge.sendUpdate({ kind: 'update_prefs', sedentaryMinutes: clamped }));
  };

  const isRunning = Boolean(pomodoro?.active);

  return (
    <div className="settings-card">
      <div className="setting-row">
        <div>
          <div style={{ fontWeight: 700 }}>🍅 专注番茄钟</div>
          <div className="muted-hint">
            {isRunning && pomodoro
              ? `专注倒计时中：剩余 ${formatMmSs(pomodoro.remainingSec)}`
              : `完成后奖励 +25 EXP 并触发轻提示音`}
          </div>
        </div>
        <button
          type="button"
          disabled={busy}
          className={`toggle-btn ${isRunning ? 'on' : ''}`}
          onClick={() =>
            onRunAction(() =>
              petBridge.sendUpdate({
                kind: 'pomodoro',
                pomodoroMode: isRunning ? 'stop' : 'start',
                pomodoroMinutes: Number(pomoInput) || profile.pomodoroMinutes,
              }),
            )
          }
        >
          {isRunning ? '⏹ 结束专注' : `▶ 开始 ${profile.pomodoroMinutes}m`}
        </button>
      </div>

      <div className="setting-row">
        <span className="muted-hint">番茄钟时长（分钟）</span>
        <div className="pill-group">
          {POMO_PRESETS.map((m) => (
            <button
              key={m}
              type="button"
              className={`pill-btn ${profile.pomodoroMinutes === m ? 'active' : ''}`}
              onClick={() => applyPomodoroMinutes(m)}
            >
              {m}m
            </button>
          ))}
          <input
            type="number"
            min={1}
            max={180}
            value={pomoInput}
            className="num-input"
            onChange={(e) => setPomoInput(e.target.value)}
            onBlur={() => {
              const parsed = Number(pomoInput);
              if (Number.isFinite(parsed) && parsed !== profile.pomodoroMinutes) {
                applyPomodoroMinutes(parsed);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
          />
        </div>
      </div>

      <div style={{ height: 1, background: 'var(--border-col)' }} />

      <div className="setting-row">
        <div>
          <div style={{ fontWeight: 700 }}>☕ 久坐护眼与深夜提醒</div>
          <div className="muted-hint">
            当前连续活跃：{pomodoro?.continuousActiveMinutes ?? 0} 分钟 · 深夜 23:30 自动关怀
          </div>
        </div>
        <button
          type="button"
          disabled={busy}
          className={`toggle-btn ${profile.wellnessReminderEnabled ? 'on' : ''}`}
          onClick={() =>
            onRunAction(() =>
              petBridge.sendUpdate({
                kind: 'update_prefs',
                wellnessReminderEnabled: !profile.wellnessReminderEnabled,
              }),
            )
          }
        >
          {profile.wellnessReminderEnabled ? '已开启' : '已关闭'}
        </button>
      </div>

      <div className="setting-row">
        <span className="muted-hint">久坐提醒阈值（分钟）</span>
        <div className="pill-group">
          {SEDENTARY_PRESETS.map((m) => (
            <button
              key={m}
              type="button"
              className={`pill-btn ${profile.sedentaryMinutes === m ? 'active' : ''}`}
              onClick={() => applySedentaryMinutes(m)}
            >
              {m}m
            </button>
          ))}
          <input
            type="number"
            min={5}
            max={360}
            value={sedInput}
            className="num-input"
            onChange={(e) => setSedInput(e.target.value)}
            onBlur={() => {
              const parsed = Number(sedInput);
              if (Number.isFinite(parsed) && parsed !== profile.sedentaryMinutes) {
                applySedentaryMinutes(parsed);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
          />
        </div>
      </div>
    </div>
  );
};
