// ============================================================
// 历史记录（IndexedDB，上限 50 条）
// ============================================================
import type { HistoryEntry } from '@/core/types';
import { dbDelete, dbGetAll, dbPut } from '@/storage/db';

const STORE = 'history';
const HISTORY_LIMIT = 50;

// --- 加载历史（按 timestamp 降序，上限 50） ---
export async function loadHistory(): Promise<HistoryEntry[]> {
  const all = await dbGetAll<HistoryEntry>(STORE);
  all.sort((a, b) => b.timestamp - a.timestamp);
  if (all.length > HISTORY_LIMIT) all.length = HISTORY_LIMIT;
  return all;
}

// --- 保存历史（unshift 新条目，超上限删尾部） ---
export async function saveHistory(entry: HistoryEntry): Promise<void> {
  const all = await dbGetAll<HistoryEntry>(STORE);
  all.sort((a, b) => b.timestamp - a.timestamp);
  // 新条目占据最新位（索引0），故旧数据最多保留 HISTORY_LIMIT - 1 条
  const keep = HISTORY_LIMIT - 1;
  const overflow = all.length > keep ? all.slice(keep) : [];
  await dbPut(STORE, entry);
  for (const old of overflow) {
    await dbDelete(STORE, old.id);
  }
}

// --- 删除单条历史 ---
export async function deleteHistory(id: string): Promise<void> {
  await dbDelete(STORE, id);
}

// --- 模糊搜索（按动作名 / 时长分钟数 includes） ---
export async function searchHistory(query: string): Promise<HistoryEntry[]> {
  const q = query.trim().toLowerCase();
  if (!q) return loadHistory();
  const all = await loadHistory();
  return all.filter((entry) => {
    const hasAction = entry.sequence.timeline.some(
      (item) => item.type === 'action' && item.name.toLowerCase().includes(q),
    );
    const minutes = String(Math.round(entry.totalDuration / 60));
    return hasAction || minutes.includes(q);
  });
}
