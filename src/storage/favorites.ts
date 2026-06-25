// ============================================================
// 收藏编排（IndexedDB）
// ============================================================
import type { Favorite } from '@/core/types';
import { dbDelete, dbGetAll, dbPut } from '@/storage/db';

const STORE = 'favorites';

// --- 加载收藏（按 timestamp 降序） ---
export async function loadFavorites(): Promise<Favorite[]> {
  const all = await dbGetAll<Favorite>(STORE);
  all.sort((a, b) => b.timestamp - a.timestamp);
  return all;
}

// --- 保存收藏 ---
export async function saveFavorite(fav: Favorite): Promise<void> {
  await dbPut(STORE, fav);
}

// --- 移除收藏 ---
export async function removeFavorite(id: string): Promise<void> {
  await dbDelete(STORE, id);
}
