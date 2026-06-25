// ============================================================
// 全量导出 / 导入
// 修复 v1 bug：导入只取 sequence → v2 应用 preferences/history/favorites 全字段
// ============================================================
import type { Favorite, HistoryEntry, UserPreferences } from '@/core/types';
import { dbClear, dbPut } from '@/storage/db';
import { loadFavorites } from '@/storage/favorites';
import { loadHistory } from '@/storage/history';
import { loadPreferences, savePreferences } from '@/storage/preferences';

export interface ExportData {
  version: 2;
  exportedAt: number;
  preferences: UserPreferences;
  history: HistoryEntry[];
  favorites: Favorite[];
}

// --- 构建导出数据（从各存储拉全量） ---
export async function buildExportData(): Promise<ExportData> {
  const [history, favorites] = await Promise.all([loadHistory(), loadFavorites()]);
  return {
    version: 2,
    exportedAt: Date.now(),
    preferences: loadPreferences(),
    history,
    favorites,
  };
}

// --- 下载导出文件（Blob，文件名 rhythm-guide-export-YYYYMMDD.json） ---
export function downloadExport(data: ExportData): void {
  const json = JSON.stringify(data, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(
    d.getDate(),
  ).padStart(2, '0')}`;
  a.href = url;
  a.download = `rhythm-guide-export-${ymd}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// --- 校验时间线项（每个 item 必须有 type；action/rest 必须有 duration） ---
function isTimelineItem(item: unknown): boolean {
  if (typeof item !== 'object' || item === null) return false;
  const o = item as Record<string, unknown>;
  if (typeof o.type !== 'string') return false;
  if (o.type === 'action' || o.type === 'rest') {
    return typeof o.duration === 'number';
  }
  return o.type === 'transition' || o.type === 'end';
}

function isCompiledSequence(seq: unknown): boolean {
  if (typeof seq !== 'object' || seq === null) return false;
  const o = seq as Record<string, unknown>;
  if (!Array.isArray(o.timeline)) return false;
  return o.timeline.every(isTimelineItem);
}

function isPreferences(p: unknown): p is UserPreferences {
  if (typeof p !== 'object' || p === null) return false;
  const o = p as Record<string, unknown>;
  return (
    typeof o.defaultDuration === 'number' &&
    typeof o.customBpm === 'object' &&
    o.customBpm !== null &&
    typeof o.customSounds === 'object' &&
    o.customSounds !== null
  );
}

function isHistoryEntry(h: unknown): boolean {
  if (typeof h !== 'object' || h === null) return false;
  const o = h as Record<string, unknown>;
  return (
    typeof o.id === 'string' &&
    typeof o.timestamp === 'number' &&
    typeof o.totalDuration === 'number' &&
    isCompiledSequence(o.sequence)
  );
}

function isFavorite(f: unknown): boolean {
  if (typeof f !== 'object' || f === null) return false;
  const o = f as Record<string, unknown>;
  return (
    typeof o.id === 'string' &&
    typeof o.label === 'string' &&
    typeof o.timestamp === 'number' &&
    isCompiledSequence(o.sequence)
  );
}

// --- 校验导入数据（完整校验：版本/字段类型/timeline 合法性） ---
export function validateImport(
  json: unknown,
): { ok: true; data: ExportData } | { ok: false; error: string } {
  if (typeof json !== 'object' || json === null) {
    return { ok: false, error: '导入数据不是合法对象' };
  }
  const obj = json as Record<string, unknown>;
  if (obj.version !== 2) {
    return { ok: false, error: '版本不匹配，期望 version=2' };
  }
  if (typeof obj.exportedAt !== 'number') {
    return { ok: false, error: 'exportedAt 字段缺失或类型错误' };
  }
  if (!isPreferences(obj.preferences)) {
    return { ok: false, error: 'preferences 字段不合法' };
  }
  if (!Array.isArray(obj.history)) {
    return { ok: false, error: 'history 字段不是数组' };
  }
  for (const h of obj.history) {
    if (!isHistoryEntry(h)) {
      return { ok: false, error: 'history 中存在不合法的条目' };
    }
  }
  if (!Array.isArray(obj.favorites)) {
    return { ok: false, error: 'favorites 字段不是数组' };
  }
  for (const f of obj.favorites) {
    if (!isFavorite(f)) {
      return { ok: false, error: 'favorites 中存在不合法的条目' };
    }
  }
  return { ok: true, data: obj as unknown as ExportData };
}

// --- 应用导入数据（覆盖式，confirm 提示由 UI 层负责） ---
export async function applyImport(data: ExportData): Promise<void> {
  // 偏好覆盖
  savePreferences(data.preferences);
  // 历史覆盖式：清空后写入（修复 v1 仅导入 sequence 的 bug）
  await dbClear('history');
  for (const h of data.history) {
    await dbPut('history', h);
  }
  // 收藏覆盖式
  await dbClear('favorites');
  for (const f of data.favorites) {
    await dbPut('favorites', f);
  }
}
