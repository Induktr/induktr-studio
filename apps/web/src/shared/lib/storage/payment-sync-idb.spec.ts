import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PaymentSyncSnapshot } from '@induktr/contracts';
import {
  loadPaymentSyncSnapshot,
  PAYMENT_SYNC_DB_NAME,
  PAYMENT_SYNC_DB_VERSION,
  PAYMENT_SYNC_STORE_NAME,
  savePaymentSyncSnapshot,
} from './payment-sync-idb';

const SAMPLE_SNAPSHOT: PaymentSyncSnapshot = {
  wallet: {
    id: 'wal-1',
    userId: 'usr-1',
    balanceCents: 15000,
    balanceUsd: 150,
    lifetimeDepositedCents: 20000,
    lifetimeSpentCents: 5000,
    currency: 'USD',
    updatedAt: '2026-12-11T10:00:00.000Z',
    transactions: [],
  },
  purchases: [],
  totalSettledSpendCents: 5000,
  stripeSettledDepositsCents: 20000,
  directStripeSpendCents: 0,
  walletSpendCents: 5000,
  pendingStripeSessionsCount: 0,
  settledNowCount: 0,
  driftCents: 0,
  isSynced: true,
  reconciledAt: '2026-12-11T10:00:00.000Z',
  syncSource: 'POSTGRES_LEDGER_VERIFIED',
};

function createMockIndexedDb() {
  const storeMap = new Map<string, unknown>();
  const createdStores: Array<{ name: string; options: unknown }> = [];
  const openedWith: Array<{ name: string; version: number }> = [];

  const mockIdb = {
    open(name: string, version: number) {
      openedWith.push({ name, version });
      const request: Record<string, unknown> = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };

      const db = {
        objectStoreNames: {
          contains: (storeName: string) =>
            createdStores.some((s) => s.name === storeName),
        },
        createObjectStore: (storeName: string, options: unknown) => {
          createdStores.push({ name: storeName, options });
          return {};
        },
        close: vi.fn(),
        transaction: (_storeName: string, _mode: string) => {
          const tx: Record<string, unknown> = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            error: null,
            objectStore: () => ({
              get: (key: string) => {
                const getReq: Record<string, unknown> = {
                  result: storeMap.get(key),
                  error: null,
                  onsuccess: null,
                  onerror: null,
                };
                queueMicrotask(() => {
                  (getReq.onsuccess as (() => void) | null)?.();
                });
                return getReq;
              },
              put: (value: { userId: string }) => {
                storeMap.set(value.userId, value);
                queueMicrotask(() => {
                  (tx.oncomplete as (() => void) | null)?.();
                });
                return {};
              },
            }),
          };
          return tx;
        },
      };

      request.result = db;
      queueMicrotask(() => {
        (request.onupgradeneeded as (() => void) | null)?.();
        (request.onsuccess as (() => void) | null)?.();
      });

      return request;
    },
  };

  return { mockIdb, storeMap, createdStores, openedWith };
}

describe('payment-sync-idb', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('gracefully returns null and no-ops when indexedDB is undefined (SSR)', async () => {
    vi.stubGlobal('indexedDB', undefined);

    await expect(savePaymentSyncSnapshot('usr-1', SAMPLE_SNAPSHOT)).resolves.toBeUndefined();
    await expect(loadPaymentSyncSnapshot('usr-1')).resolves.toBeNull();
  });

  it('saves and loads a validated PaymentSyncSnapshot keyed by userId', async () => {
    const { mockIdb, createdStores, openedWith } = createMockIndexedDb();
    vi.stubGlobal('indexedDB', mockIdb);

    await savePaymentSyncSnapshot('usr-1', SAMPLE_SNAPSHOT);
    const loaded = await loadPaymentSyncSnapshot('usr-1');

    expect(openedWith[0]).toEqual({
      name: PAYMENT_SYNC_DB_NAME,
      version: PAYMENT_SYNC_DB_VERSION,
    });
    expect(createdStores).toContainEqual({
      name: PAYMENT_SYNC_STORE_NAME,
      options: { keyPath: 'userId' },
    });
    expect(loaded).toEqual(SAMPLE_SNAPSHOT);
  });

  it('returns null when stored snapshot fails schema validation', async () => {
    const { mockIdb, storeMap } = createMockIndexedDb();
    vi.stubGlobal('indexedDB', mockIdb);

    storeMap.set('usr-1', {
      userId: 'usr-1',
      snapshot: { broken: true },
      updatedAt: '2026-12-11T10:00:00.000Z',
    });

    const loaded = await loadPaymentSyncSnapshot('usr-1');
    expect(loaded).toBeNull();
  });

  it('gracefully handles SecurityError / QuotaExceededError without throwing', async () => {
    vi.stubGlobal('indexedDB', {
      open: () => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
    });

    await expect(savePaymentSyncSnapshot('usr-1', SAMPLE_SNAPSHOT)).resolves.toBeUndefined();
    await expect(loadPaymentSyncSnapshot('usr-1')).resolves.toBeNull();
  });
});
