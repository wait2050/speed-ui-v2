// ============================================================
// 单一数据源 · 全局常量与时间格式化工具
// 收敛 v1 中散落在多处（PHASE_LABELS/SOUND_LABELS/动作名 等）的重复定义
// ============================================================
import type { Phase, SoundType, SpeedTier } from '@/core/types';
import { ACTION_POOLS } from '@/core/compiler/pools';

// --- 阶段顺序（编排从热身到着陆的完整链路） ---
export const PHASE_ORDER: Phase[] = [
  'warmup',
  'core',
  'sprint_start',
  'sprint_accel',
  'sprint_peak',
  'climax',
  'afterglow',
  'cooldown',
  'landing',
];

// --- 阶段中文标签（9 个阶段，单一数据源，补全 v1 遗漏的 landing） ---
export const PHASE_LABELS: Record<Phase, string> = {
  warmup: '热身',
  core: '核心',
  sprint_start: '起冲',
  sprint_accel: '加速',
  sprint_peak: '顶峰',
  climax: '冲刺',
  afterglow: '余韵',
  cooldown: '收尾',
  landing: '着陆',
};

// --- 阶段配色（梦幻粉浅色主题）
//     sprint 三段由浅到深粉；climax 暖黄；cooldown 薄荷绿；landing 灰
//     不沿用 v1 的暗黑色，适配浅色主题 ---
export const PHASE_COLORS: Record<Phase, string> = {
  warmup: '#c4a7ff', // 淡紫
  core: '#b388eb', // 紫
  sprint_start: '#ffc1d9', // 浅粉
  sprint_accel: '#ff8fb3', // 中粉
  sprint_peak: '#ff4d8d', // 深粉
  climax: '#ffd45e', // 暖黄
  afterglow: '#ffb088', // 桃粉
  cooldown: '#7eecc1', // 薄荷绿
  landing: '#b0bec5', // 灰
};

// --- 音色中文标签（6 种合成音色，单一数据源） ---
export const SOUND_LABELS: Record<SoundType, string> = {
  tick: '经典嗒音',
  woodblock: '木鱼',
  heartbeat: '心跳',
  waterdrop: '水滴',
  fingertap: '指尖敲击',
  bassdrum: '低音鼓点',
};

// --- 速度档位预设（slow/medium/fast/extreme 四档 BPM，含标签与滑块范围） ---
export const SPEED_PRESETS: Record<
  SpeedTier,
  { label: string; bpm: number; min: number; max: number }
> = {
  slow: { label: '慢速', bpm: 60, min: 40, max: 200 },
  medium: { label: '中速', bpm: 105, min: 40, max: 200 },
  fast: { label: '快速', bpm: 120, min: 40, max: 200 },
  extreme: { label: '极速', bpm: 135, min: 40, max: 200 },
};

// --- 动作强度档位标签（TOP/STRONG/BASIC/WARMUP） ---
export const ACTION_TIERS = [
  { key: 'top', label: '最强（可直接高潮）', intensity: 1 },
  { key: 'strong', label: '次强', intensity: 2 },
  { key: 'basic', label: '基础', intensity: 3 },
  { key: 'warmup', label: '热身专用', intensity: 3 },
] as const;

// --- 全部动作名（必须从 ACTION_POOLS 派生，去重保序，禁止硬编码） ---
function deriveActionNames(): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const pool of Object.values(ACTION_POOLS)) {
    for (const action of pool) {
      if (!seen.has(action.name)) {
        seen.add(action.name);
        names.push(action.name);
      }
    }
  }
  return names;
}
export const ALL_ACTION_NAMES: string[] = deriveActionNames();

// --- 时间格式化：mm:ss，>=1 小时自动转为 hh:mm:ss ---
export function formatMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${String(h).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
}

// --- 秒格式化（输入为秒，内部转毫秒复用 formatMs） ---
export function formatSec(sec: number): string {
  return formatMs(sec * 1000);
}
