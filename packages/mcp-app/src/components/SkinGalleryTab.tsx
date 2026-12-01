import React, { useRef, useState } from 'react';
import { petBridge } from '../mcpClient';
import type { PetPackInfo, PetProfileData, PomodoroStatus } from '../types';
import { FocusWellnessCard } from './FocusWellnessCard';
import { SpritePreviewCanvas } from './SpritePreviewCanvas';

interface SkinGalleryTabProps {
  activePetId: string;
  pets: PetPackInfo[];
  profile: PetProfileData;
  pomodoro?: PomodoroStatus;
  busy: boolean;
  onRunAction: (fn: () => Promise<unknown>) => void;
}

const SCALES = [0.75, 1, 1.25] as const;

export const SkinGalleryTab: React.FC<SkinGalleryTabProps> = ({
  activePetId,
  pets,
  profile,
  pomodoro,
  busy,
  onRunAction,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const handleZipFile = async (file: File | undefined) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.zip')) {
      setBanner({ kind: 'err', text: '请拖入 .zip 格式的 Petdex 宠物压缩包' });
      return;
    }
    setBanner(null);
    setUploadPct(5);
    try {
      const res = await petBridge.importZipArchive(file, (pct) => setUploadPct(pct));
      setBanner({ kind: 'ok', text: `🎉 已成功导入并换装「${res.importedName}」！` });
    } catch (err) {
      setBanner({
        kind: 'err',
        text: `导入失败：${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setUploadPct(null);
    }
  };

  return (
    <div className="tab-section">
      <div
        className={`dropzone ${dragging ? 'dragging' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void handleZipFile(e.dataTransfer.files[0]);
        }}
        onClick={() => fileInputRef.current?.click()}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".zip,application/zip"
          style={{ display: 'none' }}
          onChange={(e) => {
            void handleZipFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <div className="dropzone-icon">📦</div>
        <div className="dropzone-title">
          {uploadPct !== null ? `正在解压校验 (${uploadPct}%)...` : '拖拽 Petdex .zip 皮肤包到此处一键导入'}
        </div>
        <div className="dropzone-sub">
          支持包含 pet.json + spritesheet.webp / .png 的标准 Codex 宠物包（或点击选择文件）
        </div>
      </div>

      {banner && (
        <div className={`alert-banner ${banner.kind === 'ok' ? 'ok' : 'err'}`}>{banner.text}</div>
      )}

      <div className="section-title">宠物图鉴 ({pets.length})</div>
      <div className="skin-grid">
        {pets.map((pet) => {
          const isCurrent = pet.id === activePetId;
          return (
            <div key={pet.id} className={`skin-card ${isCurrent ? 'active' : ''}`}>
              <div className="skin-badges">
                <span className="mini-tag">
                  {pet.source === 'builtin' ? '内置' : 'Petdex'} · v{pet.spriteVersionNumber}
                </span>
                {isCurrent && <span className="mini-tag active-tag">出战中</span>}
              </div>
              <SpritePreviewCanvas petId={pet.id} fallbackUrl={pet.spriteUrl} active={isCurrent} />
              <div className="skin-name">{pet.displayName}</div>
              <div className="skin-desc">{pet.description}</div>
              <button
                type="button"
                disabled={busy || isCurrent}
                className={`primary-btn ${isCurrent ? 'ghost' : ''}`}
                onClick={() =>
                  onRunAction(() => petBridge.sendUpdate({ kind: 'switch_skin', petId: pet.id }))
                }
              >
                {isCurrent ? '当前陪伴中' : '立即换装'}
              </button>
            </div>
          );
        })}
      </div>

      <div className="section-title">专注番茄钟与健康关怀</div>
      <FocusWellnessCard
        profile={profile}
        pomodoro={pomodoro}
        busy={busy}
        onRunAction={onRunAction}
      />

      <div className="section-title">桌面悬浮窗与物理设置</div>
      <div className="settings-card">
        <div className="setting-row">
          <span>尺寸缩放</span>
          <div className="pill-group">
            {SCALES.map((sc) => (
              <button
                key={sc}
                type="button"
                className={`pill-btn ${Math.abs(profile.scalePreset - sc) < 0.05 ? 'active' : ''}`}
                onClick={() =>
                  onRunAction(() =>
                    petBridge.sendUpdate({ kind: 'update_prefs', scalePreset: sc }),
                  )
                }
              >
                {sc}x
              </button>
            ))}
          </div>
        </div>

        <div className="setting-row">
          <span>🪟 活动窗口标题栏巡逻</span>
          <button
            type="button"
            className={`toggle-btn ${profile.titlebarPerchEnabled ? 'on' : ''}`}
            onClick={() =>
              onRunAction(() =>
                petBridge.sendUpdate({
                  kind: 'update_prefs',
                  titlebarPerchEnabled: !profile.titlebarPerchEnabled,
                }),
              )
            }
          >
            {profile.titlebarPerchEnabled ? '已开启' : '已关闭'}
          </button>
        </div>

        <div className="setting-row">
          <span>🔔 收工 8-bit 轻提示音</span>
          <button
            type="button"
            className={`toggle-btn ${profile.soundEnabled ? 'on' : ''}`}
            onClick={() =>
              onRunAction(() =>
                petBridge.sendUpdate({
                  kind: 'update_prefs',
                  soundEnabled: !profile.soundEnabled,
                }),
              )
            }
          >
            {profile.soundEnabled ? '已开启' : '已静音'}
          </button>
        </div>

        <div className="setting-row">
          <span>🧲 重力落地吸附</span>
          <button
            type="button"
            className={`toggle-btn ${profile.gravityEnabled ? 'on' : ''}`}
            onClick={() =>
              onRunAction(() =>
                petBridge.sendUpdate({
                  kind: 'update_prefs',
                  gravityEnabled: !profile.gravityEnabled,
                }),
              )
            }
          >
            {profile.gravityEnabled ? '已开启' : '已关闭'}
          </button>
        </div>

        <div className="setting-row">
          <span>🚶 空闲边缘散步</span>
          <button
            type="button"
            className={`toggle-btn ${!profile.pinnedPosition ? 'on' : ''}`}
            onClick={() =>
              onRunAction(() =>
                petBridge.sendUpdate({
                  kind: 'update_prefs',
                  pinnedPosition: !profile.pinnedPosition,
                }),
              )
            }
          >
            {!profile.pinnedPosition ? '已开启' : '已固定'}
          </button>
        </div>

        <div className="setting-row">
          <span>🎬 全屏自动避让</span>
          <button
            type="button"
            className={`toggle-btn ${profile.autoHideFullscreen ? 'on' : ''}`}
            onClick={() =>
              onRunAction(() =>
                petBridge.sendUpdate({
                  kind: 'update_prefs',
                  autoHideFullscreen: !profile.autoHideFullscreen,
                }),
              )
            }
          >
            {profile.autoHideFullscreen ? '已开启' : '已关闭'}
          </button>
        </div>

        <div className="setting-actions">
          <button
            type="button"
            className="secondary-btn"
            onClick={() =>
              onRunAction(() => petBridge.sendUpdate({ kind: 'spawn_demo_clones' }))
            }
          >
            👥 影分身演练
          </button>
          <button
            type="button"
            className="secondary-btn"
            onClick={() =>
              onRunAction(() =>
                petBridge.sendUpdate({
                  kind: 'set_state',
                  state: 'jumping',
                  bubbleText: '🎉 来自宠物屋的召唤！',
                }),
              )
            }
          >
            ✨ 庆祝跳跃
          </button>
          <button
            type="button"
            className="secondary-btn"
            onClick={() =>
              onRunAction(() =>
                petBridge.sendUpdate({ kind: 'window', windowAction: 'relaunch' }),
              )
            }
          >
            🔄 唤回桌宠
          </button>
        </div>
      </div>
    </div>
  );
};
