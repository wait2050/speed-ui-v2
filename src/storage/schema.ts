// ============================================================
// schema 版本与数据迁移
// 注：IDB 结构版本（db.ts 中 DB_VERSION=1）与数据 schema 版本互相独立
//     SCHEMA_VERSION 跟踪的是历史/偏好等数据的字段格式版本
// ============================================================

// 当前数据 schema 版本（v1→v2 字段格式转换）
export const SCHEMA_VERSION = 2;

export interface SchemaMeta {
  version: number;
  createdAt: number;
}

const META_KEY = 'schema';

/**
 * 数据迁移：v1→v2 格式转换。
 * 当前为空实现，仅保留接口供未来字段重构时填充。
 * @param db       当前 IDBDatabase（供迁移逻辑读写 store）
 * @param fromVersion 当前数据版本号
 */
export function migrate(db: IDBDatabase, fromVersion: number): void {
  // 1 → 2：暂无字段变更，预留扩展点
  if (fromVersion < 2) {
    void db; // TODO: v1 数据格式向 v2 转换逻辑
  }
}

// --- 读取 meta（schema 版本信息） ---
export function readMeta(db: IDBDatabase): Promise<SchemaMeta | undefined> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('meta', 'readonly');
    const request = transaction.objectStore('meta').get(META_KEY);
    request.onsuccess = () => resolve(request.result as SchemaMeta | undefined);
    request.onerror = () => reject(request.error);
  });
}

// --- 写入 meta ---
export function writeMeta(db: IDBDatabase, meta: SchemaMeta): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('meta', 'readwrite');
    transaction.objectStore('meta').put({ ...meta, id: META_KEY });
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error('写入 meta 被中止'));
  });
}
