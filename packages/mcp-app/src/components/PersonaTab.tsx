import React from 'react';
import { petBridge } from '../mcpClient';
import type { PersonaMeta, PetPersonaId, PetProfileData } from '../types';

interface PersonaTabProps {
  personas: PersonaMeta[];
  profile: PetProfileData;
  busy: boolean;
  onRunAction: (fn: () => Promise<unknown>) => void;
}

export const PersonaTab: React.FC<PersonaTabProps> = ({
  personas,
  profile,
  busy,
  onRunAction,
}) => {
  const selectPersona = (id: PetPersonaId) => {
    onRunAction(() =>
      petBridge.sendUpdate({
        kind: 'update_prefs',
        persona: id,
        mutedBubbles: false,
      }),
    );
  };

  return (
    <div className="tab-section">
      <div className="settings-card">
        <div className="setting-row">
          <div>
            <div style={{ fontWeight: 600 }}>头顶状态气泡总开关</div>
            <div className="muted-hint">关闭后完全隐藏桌面宠物头顶的所有气泡弹窗</div>
          </div>
          <button
            type="button"
            disabled={busy}
            className={`toggle-btn ${!profile.mutedBubbles ? 'on' : ''}`}
            onClick={() =>
              onRunAction(() =>
                petBridge.sendUpdate({
                  kind: 'update_prefs',
                  mutedBubbles: !profile.mutedBubbles,
                }),
              )
            }
          >
            {!profile.mutedBubbles ? '显示中' : '已静音'}
          </button>
        </div>
      </div>

      <div className="section-title">切换气泡台词性格</div>
      <div className="persona-list">
        {personas.map((item) => {
          const isCurrent = profile.persona === item.id;
          return (
            <div key={item.id} className={`persona-card ${isCurrent ? 'active' : ''}`}>
              <div className="persona-head">
                <div>
                  <span className="persona-name">{item.name}</span>
                  <span className="mini-tag" style={{ marginLeft: 8 }}>
                    {item.badge}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busy || isCurrent}
                  className={`primary-btn compact ${isCurrent ? 'ghost' : ''}`}
                  onClick={() => selectPersona(item.id)}
                >
                  {isCurrent ? '使用中' : '切换'}
                </button>
              </div>
              <div className="persona-tagline">{item.tagline}</div>
              <div className="persona-sample">“{item.sampleLine}”</div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
