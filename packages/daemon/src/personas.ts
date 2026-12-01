export const PET_PERSONAS = ['kawaii', 'geek', 'snarky', 'silent'] as const;

export type PetPersonaId = (typeof PET_PERSONAS)[number];

export interface PersonaMeta {
  id: PetPersonaId;
  name: string;
  badge: string;
  tagline: string;
  sampleLine: string;
}

export const PERSONA_CATALOG: PersonaMeta[] = [
  {
    id: 'kawaii',
    name: '元气萌宠',
    badge: '🌸 治愈陪伴',
    tagline: '活泼软萌，每次完成任务都会元气满满地为你打气。',
    sampleLine: '🎉 搞定收工啦！今天也是超厉害的一天鸭~',
  },
  {
    id: 'geek',
    name: '严谨极客',
    badge: '⌨️ 终端极简',
    tagline: '克制干练的命令行日志风格，精准反馈关键步骤与退出态。',
    sampleLine: '[DONE] Pipeline exit 0 · Lv.13 (+12 EXP)',
  },
  {
    id: 'snarky',
    name: '毒舌社畜',
    badge: '☕ 打工嘴替',
    tagline: '带点傲娇吐槽的赛博工友，陪你一起对抗祖传代码与报错。',
    sampleLine: '终于跑通了！先喝口水，别又顺手改崩了啊喂~',
  },
  {
    id: 'silent',
    name: '极简静默',
    badge: '🔕 零打扰',
    tagline: '日常工具调用保持安静，仅在任务收工或报错时展示极简图标。',
    sampleLine: '✅ Lv.13',
  },
];

export type SpeechSlot =
  | 'idle'
  | 'session_start'
  | 'thinking'
  | 'read'
  | 'cmd'
  | 'edit'
  | 'other'
  | 'post_inv'
  | 'error'
  | 'stop_error'
  | 'canceled'
  | 'done'
  | 'level_up'
  | 'persona_switched'
  | 'pomodoro_start'
  | 'pomodoro_done'
  | 'sedentary'
  | 'late_night';

export function formatPersonaLine(
  persona: PetPersonaId,
  slot: SpeechSlot,
  ctx: { target?: string; level?: number; minutes?: number } = {},
): string {
  const t = ctx.target ?? '';
  const lv = ctx.level ?? 1;
  const mins = ctx.minutes ?? 25;

  if (persona === 'silent') {
    if (slot === 'error' || slot === 'stop_error') return '⚠️ Error';
    if (slot === 'done') return `✅ Lv.${lv}`;
    if (slot === 'level_up') return `🎉 Lv.${lv}`;
    if (slot === 'pomodoro_done') return `🍅 ${mins}m Done`;
    if (slot === 'sedentary') return `💧 ${mins}m 休息`;
    if (slot === 'late_night') return '🌙 夜深了';
    if (slot === 'persona_switched') return '🔕 静默模式';
    return '';
  }

  if (persona === 'geek') return formatGeekLine(slot, t, lv, mins);
  if (persona === 'snarky') return formatSnarkyLine(slot, t, lv, mins);
  return formatKawaiiLine(slot, t, lv, mins);
}

function formatGeekLine(slot: SpeechSlot, t: string, lv: number, mins: number): string {
  switch (slot) {
    case 'idle':
      return '[IDLE] Standing by.';
    case 'session_start':
      return '[INIT] Session attached.';
    case 'thinking':
      return '[PLAN] Reasoning...';
    case 'read':
      return t ? `[READ] ${t}` : '[READ] Scanning context';
    case 'cmd':
      return t ? `[EXEC] ${t}` : '[EXEC] Shell command';
    case 'edit':
      return t ? `[DIFF] Patching ${t}` : '[DIFF] Writing source';
    case 'other':
      return t ? `[CALL] ${t}` : '[CALL] Invoking tool';
    case 'post_inv':
      return '[SYNC] Aggregating output...';
    case 'error':
      return '[ERR!] Non-zero exit, diagnosing...';
    case 'stop_error':
      return '[HALT] Terminated on error.';
    case 'canceled':
      return '[SIGINT] Canceled by user.';
    case 'done':
      return `[OK] Completed · Lv.${lv}`;
    case 'level_up':
      return `[UPGRADE] Reached Lv.${lv}!`;
    case 'persona_switched':
      return '[MODE] Persona => GEEK';
    case 'pomodoro_start':
      return `[TIMER] Focus ${mins}m started.`;
    case 'pomodoro_done':
      return `[TIMER] ${mins}m sprint done (+25 EXP).`;
    case 'sedentary':
      return `[HEALTH] Uptime ${mins}m. Hydrate & stretch.`;
    case 'late_night':
      return '[WARN] Late night session. Consider sleep.';
  }
}

function formatSnarkyLine(slot: SpeechSlot, t: string, lv: number, mins: number): string {
  switch (slot) {
    case 'idle':
      return '☕ 摸鱼待命中，有活您说话~';
    case 'session_start':
      return '👀 又开新坑啦？行吧本宠陪你卷！';
    case 'thinking':
      return '🧠 CPU 狂转中，别催别催...';
    case 'read':
      return t ? `🧐 瞅瞅 ${t} 写了啥祖传逻辑` : '🧐 翻翻代码考古中...';
    case 'cmd':
      return t ? `🔨 正在跑 ${t}，祈祷一把过！` : '🔨 敲黑框命令中...';
    case 'edit':
      return t ? `✍️ 猛改 ${t}，发际线稳住！` : '✍️ 正在疯狂码字...';
    case 'other':
      return t ? `⚙️ 折腾 ${t} 工具中` : '⚙️ 工具人全力运转';
    case 'post_inv':
      return '📦 收拾战场汇总结果...';
    case 'error':
      return '💥 哟吼报错了！肯定是环境的锅，修一下！';
    case 'stop_error':
      return '🫠 卡壳停下了，快来看看咋回事';
    case 'canceled':
      return '🛑 急刹车成功！听你的~';
    case 'done':
      return `😎 搞定收工！点我回主窗口 (Lv.${lv})`;
    case 'level_up':
      return `🏆 升到 Lv.${lv} 啦！不愧是咱俩！`;
    case 'persona_switched':
      return '😏 毒舌打工人模式已上线，请多指教~';
    case 'pomodoro_start':
      return `🍅 计时 ${mins} 分钟开始，禁止刷手机摸鱼！`;
    case 'pomodoro_done':
      return `🍅 ${mins} 分钟到！快起来活动颈椎，别焊椅子上！`;
    case 'sedentary':
      return `💧 连肝 ${mins} 分钟了！快喝口水眺望远方！`;
    case 'late_night':
      return '🌙 都几点了还在修仙写代码？命要紧啊喂！';
  }
}

function formatKawaiiLine(slot: SpeechSlot, t: string, lv: number, mins: number): string {
  switch (slot) {
    case 'idle':
      return '✨ 随时待命鸭~';
    case 'session_start':
      return '👋 新会话开启，一起加油鸭！';
    case 'thinking':
      return '💭 正在认真构思方案...';
    case 'read':
      return t ? `📖 查阅 ${t}` : '📖 正在检索资料~';
    case 'cmd':
      return t ? `🔨 运行 ${t}` : '🔨 执行终端命令~';
    case 'edit':
      return t ? `✏️ 编写 ${t}` : '✏️ 修改代码文件~';
    case 'other':
      return t ? `⚡ 调用 ${t}` : '⚡ 施展魔法工具~';
    case 'post_inv':
      return '🔄 整理执行结果中...';
    case 'error':
      return '💥 呜哇工具报错了，正在努力自检修复！';
    case 'stop_error':
      return '⚠️ 遇到错误停下来啦，请检查一下哦';
    case 'canceled':
      return '⏸️ 已按你的指令乖乖停下啦~';
    case 'done':
      return `✅ 搞定收工啦！(Lv.${lv})`;
    case 'level_up':
      return `🎉 好耶！升级到 Lv.${lv} 啦！`;
    case 'persona_switched':
      return '🌸 元气萌宠模式开启，贴心陪伴你写代码~';
    case 'pomodoro_start':
      return `🍅 ${mins} 分钟专注开启，我会安静陪着你哦~`;
    case 'pomodoro_done':
      return `🎊 专注 ${mins} 分钟圆满达成！奖励 +25 EXP~`;
    case 'sedentary':
      return `💧 已经连续专注 ${mins} 分钟啦，喝口水眨眨眼吧~`;
    case 'late_night':
      return '🌙 夜深啦，早点保存代码好好休息哦~';
  }
}
