import React from 'react';
import type { PetProfileData, WeeklyReportSummary } from '../types';

interface WeeklyReportTabProps {
  profile: PetProfileData;
  report: WeeklyReportSummary;
}

const EXP_PER_LEVEL = 50;

export const WeeklyReportTab: React.FC<WeeklyReportTabProps> = ({ profile, report }) => {
  const expInLevel = profile.exp % EXP_PER_LEVEL;
  const levelPct = Math.min(100, Math.round((expInLevel / EXP_PER_LEVEL) * 100));

  const maxDayScore = Math.max(
    1,
    ...report.last7Days.map(
      (d) => d.tasksCompleted * 3 + d.readTools + d.editTools + d.cmdTools + d.otherTools,
    ),
  );

  const distItems = [
    { label: '查阅检索', count: report.weekTotals.readTools, color: '#38bdf8' },
    { label: '编码修改', count: report.weekTotals.editTools, color: '#34d399' },
    { label: '终端命令', count: report.weekTotals.cmdTools, color: '#f59e0b' },
    { label: '其他工具', count: report.weekTotals.otherTools, color: '#a78bfa' },
  ];
  const distTotal = Math.max(1, report.weekTotals.totalTools);

  return (
    <div className="tab-section">
      <div className="level-hero">
        <div className="level-hero-top">
          <div>
            <div className="hero-lv">Lv.{profile.level}</div>
            <div className="hero-sub">累计获得 {profile.exp} EXP · 距离下一级还差 {EXP_PER_LEVEL - expInLevel} EXP</div>
          </div>
          <div className="hero-stat-pill">🏆 累计收工 {profile.totalTasksCompleted} 次</div>
        </div>
        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${levelPct}%` }} />
        </div>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-val">{report.today.tasksCompleted}</div>
          <div className="kpi-label">今日完成任务</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-val">{report.weekTotals.invocations}</div>
          <div className="kpi-label">近7日思考轮次</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-val">{profile.totalToolsRun}</div>
          <div className="kpi-label">累计工具协作</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-val">+{report.weekTotals.expEarned}</div>
          <div className="kpi-label">近7日成长 EXP</div>
        </div>
      </div>

      <div className="section-title">近 7 日编码陪伴活跃度</div>
      <div className="chart-card">
        <div className="bar-chart">
          {report.last7Days.map((day) => {
            const score =
              day.tasksCompleted * 3 + day.readTools + day.editTools + day.cmdTools + day.otherTools;
            const heightPct = Math.max(6, Math.round((score / maxDayScore) * 100));
            const shortDate = day.date.slice(5);
            return (
              <div key={day.date} className="bar-col" title={`${day.date}: 完成 ${day.tasksCompleted} 次, +${day.expEarned} EXP`}>
                <div className="bar-value">{score > 0 ? score : ''}</div>
                <div className="bar-track">
                  <div className="bar-fill" style={{ height: `${heightPct}%` }} />
                </div>
                <div className="bar-date">{shortDate}</div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="section-title">近 7 日工具使用分布</div>
      <div className="settings-card">
        {distItems.map((item) => {
          const pct = Math.round((item.count / distTotal) * 100);
          return (
            <div key={item.label} className="dist-row">
              <div className="dist-meta">
                <span>{item.label}</span>
                <span>
                  {item.count} 次 ({report.weekTotals.totalTools > 0 ? pct : 0}%)
                </span>
              </div>
              <div className="progress-track slim">
                <div
                  className="progress-fill"
                  style={{
                    width: `${report.weekTotals.totalTools > 0 ? pct : 0}%`,
                    background: item.color,
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>

      <div className="section-title">宠物成就徽章墙</div>
      <div className="badge-grid">
        {report.achievements.map((ach) => (
          <div key={ach.id} className={`badge-card ${ach.unlocked ? 'unlocked' : 'locked'}`}>
            <div className="badge-icon">{ach.icon}</div>
            <div className="badge-info">
              <div className="badge-title">
                <span>{ach.title}</span>
                <span className="badge-prog">{ach.unlocked ? '已点亮' : ach.progressText}</span>
              </div>
              <div className="badge-desc">{ach.description}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
