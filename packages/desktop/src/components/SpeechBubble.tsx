import React from 'react';

interface SpeechBubbleProps {
  text: string;
  level: number;
  actionable?: boolean;
  onActivateHost?: () => void;
}

export const SpeechBubble: React.FC<SpeechBubbleProps> = ({
  text,
  level,
  actionable = false,
  onActivateHost,
}) => {
  if (!text || text.trim().length === 0) {
    return null;
  }

  return (
    <div
      className={`speech-bubble ${actionable ? 'actionable' : ''}`}
      onClick={() => {
        if (actionable && onActivateHost) {
          onActivateHost();
        }
      }}
      title={actionable ? '点击切回 Antigravity 窗口' : undefined}
    >
      <span className="level-badge">Lv.{level}</span>
      <span>{text}</span>
      {actionable && <span className="focus-jump-tag">切回 ↗</span>}
    </div>
  );
};
