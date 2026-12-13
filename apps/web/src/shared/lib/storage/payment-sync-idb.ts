import { type PaymentSyncSnapshot, PaymentSyncSnapshotSchema } from '@induktr/contracts';

export const PAYMENT_SYNC_DB_NAME = 'induktr_payment_sync_db';
export const PAYMENT_SYNC_DB_VERSION = 1;
export const PAYMENT_SYNC_STORE_NAME = 'sync_snapshots';

interface StoredPaymentSyncRecord {
  userId: string;
  snapshot: PaymentSyncSnapshot;
  updatedAt: string;
}

function getIndexedDbFactory(): IDBFactory | null {
  if (typeof indexedDB === 'undefined') {
    return null;
  }
  return indexedDB;
}

function openPaymentSyncDb(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    try {
      const request = idb.open(PAYMENT_SYNC_DB_NAME, PAYMENT_SYNC_DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(PAYMENT_SYNC_STORE_NAME)) {
          db.createObjectStore(PAYMENT_SYNC_STORE_NAME, { keyPath: 'userId' });
        }
      };

      request.onsuccess = () => {
        resolve(request.result);
      };

      request.onerror = () => {
        reject(request.error ?? new Error('Failed to open IndexedDB'));
      };

      request.onblocked = () => {
        reject(new Error('IndexedDB open request was blocked'));
      };
    } catch (err) {
      reject(err instanceof Error ? err : new Error('IndexedDB open threw'));
    }
  });
}

export async function loadPaymentSyncSnapshot(
  userId: string,
): Promise<PaymentSyncSnapshot | null> {
  const normalizedUserId = userId.trim();
  if (!normalizedUserId) return null;

  const idb = getIndexedDbFactory();
  if (!idb) return null;

  let db: IDBDatabase | null = null;
  try {
    db = await openPaymentSyncDb(idb);
    const database = db;

    const record = await new Promise<StoredPaymentSyncRecord | undefined>((resolve, reject) => {
      try {
        const tx = database.transaction(PAYMENT_SYNC_STORE_NAME, 'readonly');
        const store = tx.objectStore(PAYMENT_SYNC_STORE_NAME);
        const req = store.get(normalizedUserId);

        req.onsuccess = () => {
          resolve(req.result as StoredPaymentSyncRecord | undefined);
        };
        req.onerror = () => {
          reject(req.error ?? new Error('Failed to read payment sync snapshot'));
        };
        tx.onerror = () => {
          reject(tx.error ?? new Error('IndexedDB read transaction failed'));
        };
      } catch (err) {
        reject(err instanceof Error ? err : new Error('IndexedDB transaction threw'));
      }
    });

    if (!record?.snapshot) {
      return null;
    }

    const parsed = PaymentSyncSnapshotSchema.safeParse(record.snapshot);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export async function savePaymentSyncSnapshot(
  userId: string,
  snapshot: PaymentSyncSnapshot,
): Promise<void> {
  const normalizedUserId = userId.trim();
  if (!normalizedUserId) return;

  const idb = getIndexedDbFactory();
  if (!idb) return;

  let db: IDBDatabase | null = null;
  try {
    const clonedSnapshot =
      typeof structuredClone === 'function' ? structuredClone(snapshot) : snapshot;
    const record: StoredPaymentSyncRecord = {
      userId: normalizedUserId,
      snapshot: clonedSnapshot,
      updatedAt: new Date().toISOString(),
    };

    db = await openPaymentSyncDb(idb);
    const database = db;

    await new Promise<void>((resolve, reject) => {
      try {
        const tx = database.transaction(PAYMENT_SYNC_STORE_NAME, 'readwrite');
        const store = tx.objectStore(PAYMENT_SYNC_STORE_NAME);
        store.put(record);

        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write transaction failed'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write transaction aborted'));
      } catch (err) {
        reject(err instanceof Error ? err : new Error('IndexedDB write transaction threw'));
      }
    });
  } catch {
    // Gracefully ignore quota, security, or private-browsing IndexedDB errors
  } finally {
    db?.close();
  }
}
