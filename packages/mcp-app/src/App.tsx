import React, { useCallback, useEffect, useState } from 'react';
import { PersonaTab } from './components/PersonaTab';
import { SkinGalleryTab } from './components/SkinGalleryTab';
import { WeeklyReportTab } from './components/WeeklyReportTab';
import { petBridge } from './mcpClient';
import type { DashboardData, TabKey } from './types';

export const App: React.FC = () => {
  const [data, setData] = useState<DashboardData | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>('skins');
  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const unsub = petBridge.onDashboard((next) => {
      setData(next);
      if (next.initialTab) {
        setActiveTab(next.initialTab);
      }
      setErrorMsg(null);
    });

    void petBridge
      .fetchDashboard()
      .catch((err) => setErrorMsg(err instanceof Error ? err.message : String(err)));

    const poll = window.setInterval(() => {
      void petBridge.fetchDashboard().catch(() => undefined);
    }, 4500);

    return () => {
      unsub();
      window.clearInterval(poll);
    };
  }, []);

  const runAction = useCallback((fn: () => Promise<unknown>) => {
    setBusy(true);
    setErrorMsg(null);
    void fn()
      .catch((err) => setErrorMsg(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  }, []);

  if (!data) {
    return (
      <div className="house-shell">
        <div className="settings-card">
          {errorMsg ? `连接守护服务失败：${errorMsg}` : '🐾 正在加载宠物屋数据...'}
        </div>
      </div>
    );
  }

  const { snapshot, weeklyReport, personas } = data;

  return (
    <div className="house-shell">
      <div className="house-header">
        <div>
          <div className="header-title">🏠 宠物屋 · {snapshot.activePet.displayName}</div>
          <div className="header-sub">
            Lv.{snapshot.profile.level} ({snapshot.profile.exp} EXP) · 状态：{snapshot.state}
            {snapshot.activeClones && snapshot.activeClones.length > 0
              ? ` · 👥 分身 x${snapshot.activeClones.length}`
              : ''}
          </div>
        </div>
        <button
          type="button"
          className="pill-btn"
          disabled={busy}
          onClick={() => runAction(() => petBridge.fetchDashboard())}
        >
          刷新
        </button>
      </div>

      {errorMsg && <div className="alert-banner err">{errorMsg}</div>}

      <div className="nav-tabs">
        <button
          type="button"
          className={`nav-tab ${activeTab === 'skins' ? 'active' : ''}`}
          onClick={() => setActiveTab('skins')}
        >
          🐾 皮肤与导入
        </button>
        <button
          type="button"
          className={`nav-tab ${activeTab === 'report' ? 'active' : ''}`}
          onClick={() => setActiveTab('report')}
        >
          📊 陪伴周报
        </button>
        <button
          type="button"
          className={`nav-tab ${activeTab === 'persona' ? 'active' : ''}`}
          onClick={() => setActiveTab('persona')}
        >
          💬 台词性格
        </button>
      </div>

      {activeTab === 'skins' && (
        <SkinGalleryTab
          activePetId={snapshot.activePet.id}
          pets={snapshot.availablePets}
          profile={snapshot.profile}
          pomodoro={snapshot.pomodoro}
          busy={busy}
          onRunAction={runAction}
        />
      )}

      {activeTab === 'report' && (
        <WeeklyReportTab profile={snapshot.profile} report={weeklyReport} />
      )}

      {activeTab === 'persona' && (
        <PersonaTab
          personas={personas}
          profile={snapshot.profile}
          busy={busy}
          onRunAction={runAction}
        />
      )}
    </div>
  );
};
