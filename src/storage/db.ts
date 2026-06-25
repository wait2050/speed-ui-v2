// ============================================================
// IndexedDB 轻量封装（无第三方依赖）
// 库名 rmg-v2，版本 1；object stores: history/favorites/snapAudio/meta
// ============================================================

const DB_NAME = 'rmg-v2';
const DB_VERSION = 1;

// 所有 object store 名称（keyPath 均为 id）
const STORES = ['history', 'favorites', 'snapAudio', 'meta'] as const;
export type StoreName = (typeof STORES)[number];

// --- 自定义错误：配额超限 ---
export class QuotaError extends Error {
  constructor(message = '存储空间不足（QuotaExceededError）') {
    super(message);
    this.name = 'QuotaError';
  }
}

// --- 自定义错误：IndexedDB 不可用（降级信号） ---
export class DBUnavailableError extends Error {
  constructor(message = '当前环境不支持 IndexedDB') {
    super(message);
    this.name = 'DBUnavailableError';
  }
}

// --- 检测 IndexedDB 是否可用 ---
function isIndexedDBAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

// --- 打开数据库（首次创建时建立 object stores） ---
export function openDB(): Promise<IDBDatabase> {
  if (!isIndexedDBAvailable()) {
    return Promise.reject(new DBUnavailableError());
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: 'id' });
        }
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('打开数据库失败'));
    request.onblocked = () => reject(new Error('数据库被阻塞，请关闭其他标签页后重试'));
  });
}

// --- 通用事务执行器：在事务完成时解析，确保写入已提交 ---
function runRequest<T>(
  store: string,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest,
): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        let result: unknown;
        const transaction = db.transaction(store, mode);
        const objectStore = transaction.objectStore(store);
        const request = fn(objectStore);
        request.onsuccess = () => {
          result = request.result;
        };
        request.onerror = () => reject(request.error);
        transaction.oncomplete = () => {
          db.close();
          resolve(result as T);
        };
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error ?? new Error('事务被中止'));
      }),
  );
}

// --- 读取单条记录 ---
export function dbGet<T>(store: string, key: IDBValidKey): Promise<T | undefined> {
  return runRequest<T | undefined>(store, 'readonly', (s) => s.get(key));
}

// --- 写入记录（QuotaExceededError 转为 QuotaError 抛出） ---
export async function dbPut(
  store: string,
  value: object,
  key?: IDBValidKey,
): Promise<void> {
  try {
    await runRequest<void>(store, 'readwrite', (s) =>
      key !== undefined ? s.put(value, key) : s.put(value),
    );
  } catch (e) {
    if (
      e instanceof DOMException &&
      (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED')
    ) {
      throw new QuotaError();
    }
    throw e;
  }
}

// --- 删除单条记录 ---
export function dbDelete(store: string, key: IDBValidKey): Promise<void> {
  return runRequest<void>(store, 'readwrite', (s) => s.delete(key));
}

// --- 读取全部记录 ---
export function dbGetAll<T>(store: string): Promise<T[]> {
  return runRequest<T[]>(store, 'readonly', (s) => s.getAll());
}

// --- 清空 store ---
export function dbClear(store: string): Promise<void> {
  return runRequest<void>(store, 'readwrite', (s) => s.clear());
}
