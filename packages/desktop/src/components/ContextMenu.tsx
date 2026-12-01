import React from 'react';
import type { PrefsUpdatePayload } from '../hooks/useDaemonStream';
import type { PetPackInfo, PetProfileData, PomodoroStatus } from '../types/pet';

interface ContextMenuProps {
  activePetId: string;
  pets: PetPackInfo[];
  profile: PetProfileData;
  pomodoro?: PomodoroStatus;
  onSelectPet: (petId: string) => void;
  onTogglePomodoro: () => void;
  onUpdatePrefs: (prefs: PrefsUpdatePayload) => void;
  onResetPosition: () => void;
  onCloseMenu: () => void;
  onHideToTray: () => void;
}

const SCALE_OPTIONS = [0.75, 1, 1.25] as const;

export const ContextMenu: React.FC<ContextMenuProps> = ({
  activePetId,
  pets,
  profile,
  pomodoro,
  onSelectPet,
  onTogglePomodoro,
  onUpdatePrefs,
  onResetPosition,
  onCloseMenu,
  onHideToTray,
}) => {
  const pomoActive = Boolean(pomodoro?.active);

  return (
    <div className="context-menu" onMouseLeave={onCloseMenu}>
      <div className="context-menu-header">
        <span>Lv.{profile.level} ({profile.exp} EXP)</span>
        <span>✅ {profile.totalTasksCompleted}</span>
      </div>

      <button
        type="button"
        className="context-menu-item"
        onClick={() => {
          onTogglePomodoro();
          onCloseMenu();
        }}
      >
        <span>🍅 {pomoActive ? '结束专注番茄钟' : `开启 ${profile.pomodoroMinutes}m 番茄钟`}</span>
        <span>{pomoActive ? '运行中' : '▶'}</span>
      </button>

      <div className="context-divider" />

      {pets.map((pet) => (
        <button
          key={pet.id}
          type="button"
          className="context-menu-item"
          onClick={() => {
            onSelectPet(pet.id);
            onCloseMenu();
          }}
        >
          <span>🐾 {pet.displayName}</span>
          <span>{pet.id === activePetId ? '●' : ''}</span>
        </button>
      ))}

      <div className="context-divider" />

      <div className="scale-row">
        <span className="scale-label">缩放</span>
        <div className="scale-pills">
          {SCALE_OPTIONS.map((sc) => (
            <button
              key={sc}
              type="button"
              className={`scale-pill ${Math.abs(profile.scalePreset - sc) < 0.05 ? 'active' : ''}`}
              onClick={() => onUpdatePrefs({ scalePreset: sc })}
            >
              {sc}x
            </button>
          ))}
        </div>
      </div>

      <button
        type="button"
        className="context-menu-item"
        onClick={() =>
          onUpdatePrefs({ titlebarPerchEnabled: !profile.titlebarPerchEnabled })
        }
      >
        <span>🪟 窗口标题栏巡逻</span>
        <span>{profile.titlebarPerchEnabled ? '开' : '关'}</span>
      </button>

      <button
        type="button"
        className="context-menu-item"
        onClick={() => onUpdatePrefs({ gravityEnabled: !profile.gravityEnabled })}
      >
        <span>🧲 重力吸附地面</span>
        <span>{profile.gravityEnabled ? '开' : '关'}</span>
      </button>

      <button
        type="button"
        className="context-menu-item"
        onClick={() => onUpdatePrefs({ pinnedPosition: !profile.pinnedPosition })}
      >
        <span>🚶 空闲边缘散步</span>
        <span>{profile.pinnedPosition ? '关' : '开'}</span>
      </button>

      <button
        type="button"
        className="context-menu-item"
        onClick={() => onUpdatePrefs({ soundEnabled: !profile.soundEnabled })}
      >
        <span>🔔 8-bit 轻提示音</span>
        <span>{profile.soundEnabled ? '开' : '关'}</span>
      </button>

      <button
        type="button"
        className="context-menu-item"
        onClick={() => onUpdatePrefs({ autoHideFullscreen: !profile.autoHideFullscreen })}
      >
        <span>🎬 全屏勿扰避让</span>
        <span>{profile.autoHideFullscreen ? '开' : '关'}</span>
      </button>

      <button
        type="button"
        className="context-menu-item"
        onClick={() => {
          onResetPosition();
          onCloseMenu();
        }}
      >
        <span>↘️ 归位屏幕右下角</span>
      </button>

      <div className="context-divider" />

      <button
        type="button"
        className="context-menu-item danger"
        onClick={() => {
          onCloseMenu();
          onHideToTray();
        }}
      >
        <span>↘ 隐藏到系统托盘</span>
      </button>
    </div>
  );
};
