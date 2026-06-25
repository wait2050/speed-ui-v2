// ============================================================
// 播放进度持久化（sessionStorage，用于断点续播）
// 对应 v1 的 saveProgress / clearProgress
// ============================================================
import type { TimelineItem } from '@/core/types';

const PROGRESS_KEY = 'rmg-v2_playback_progress';

export interface PlaybackProgress {
  timeline: TimelineItem[];
  elapsed: number; // 毫秒
  savedAt: number; // Date.now()
}

// --- 定期保存进度（QuotaExceededError 静默失败，不影响播放） ---
export function saveProgress(timeline: TimelineItem[], elapsedMs: number): void {
  try {
    const data: PlaybackProgress = {
      timeline,
      elapsed: elapsedMs,
      savedAt: Date.now(),
    };
    sessionStorage.setItem(PROGRESS_KEY, JSON.stringify(data));
  } catch {
    // 配额不足或 sessionStorage 不可用，忽略
  }
}

// --- 清除进度（停止 / 播放结束时调用） ---
export function clearProgress(): void {
  try {
    sessionStorage.removeItem(PROGRESS_KEY);
  } catch {
    // 忽略
  }
}
