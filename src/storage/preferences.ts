// ============================================================
// 偏好设置（localStorage，小数据）
// 仍用 localStorage：数据量小、同步读取方便；带 schema 版本检查
// ============================================================
import { DEFAULT_PREFERENCES, type UserPreferences } from '@/core/types';
import { SCHEMA_VERSION } from '@/storage/schema';

const PREFS_KEY = 'rmg-v2_preferences';

// --- 加载偏好（schema 版本不匹配或解析失败均回退默认） ---
export function loadPreferences(): UserPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<UserPreferences> & { __schema?: number };
    // schema 版本不匹配或关键字段缺失时回退默认
    if (parsed.__schema !== SCHEMA_VERSION || !parsed.customBpm || !parsed.customSounds) {
      return { ...DEFAULT_PREFERENCES };
    }
    return { ...DEFAULT_PREFERENCES, ...parsed } as UserPreferences;
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

// --- 保存偏好（QuotaExceededError 等静默失败，小数据丢了可用默认） ---
export function savePreferences(p: UserPreferences): void {
  try {
    const payload = { ...p, __schema: SCHEMA_VERSION };
    localStorage.setItem(PREFS_KEY, JSON.stringify(payload));
  } catch {
    // 忽略配额异常，不影响主流程
  }
}
