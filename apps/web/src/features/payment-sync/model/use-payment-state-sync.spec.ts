import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ComponentType, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { Provider as ReduxProvider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import type { PaymentSyncSnapshot } from '@induktr/contracts';
import { authReducer } from '@/app/store/auth-slice';
import {
  paymentSyncReducer,
  reconcileSucceeded,
  type PaymentSyncState,
} from '@/app/store/payment-sync-slice';
import * as idbStorage from '@/shared/lib/storage/payment-sync-idb';
import {
  runPaymentSyncWorkflow,
  usePaymentStateSync,
} from './use-payment-state-sync';

vi.mock('urql', async (importOriginal) => {
  const actual = await importOriginal<typeof import('urql')>();
  return {
    ...actual,
    useMutation: vi.fn(() => [{ fetching: false }, vi.fn()]),
  };
});

const TestReduxProvider = ReduxProvider as unknown as ComponentType<{
  store: unknown;
  children?: ReactNode;
}>;

const CACHED_SNAPSHOT: PaymentSyncSnapshot = {
  wallet: {
    id: 'wal-1',
    userId: 'usr-1',
    balanceCents: 10000,
    balanceUsd: 100,
    lifetimeDepositedCents: 15000,
    lifetimeSpentCents: 5000,
    currency: 'USD',
    updatedAt: '2026-12-11T09:00:00.000Z',
    transactions: [],
  },
  purchases: [],
  totalSettledSpendCents: 5000,
  stripeSettledDepositsCents: 15000,
  directStripeSpendCents: 0,
  walletSpendCents: 5000,
  pendingStripeSessionsCount: 1,
  settledNowCount: 0,
  driftCents: 0,
  isSynced: false,
  reconciledAt: '2026-12-11T09:00:00.000Z',
  syncSource: 'POSTGRES_LEDGER_VERIFIED',
};

const FRESH_SNAPSHOT: PaymentSyncSnapshot = {
  wallet: {
    id: 'wal-1',
    userId: 'usr-1',
    balanceCents: 20000,
    balanceUsd: 200,
    lifetimeDepositedCents: 25000,
    lifetimeSpentCents: 5000,
    currency: 'USD',
    updatedAt: '2026-12-11T10:00:00.000Z',
    transactions: [],
  },
  purchases: [],
  totalSettledSpendCents: 5000,
  stripeSettledDepositsCents: 25000,
  directStripeSpendCents: 0,
  walletSpendCents: 5000,
  pendingStripeSessionsCount: 0,
  settledNowCount: 1,
  driftCents: 0,
  isSynced: true,
  reconciledAt: '2026-12-11T10:00:00.000Z',
  syncSource: 'STRIPE_LIVE_RECONCILED',
};

describe('usePaymentStateSync & runPaymentSyncWorkflow', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hydrates Redux from IndexedDB, reconciles via GraphQL, and persists fresh snapshot', async () => {
    const store = configureStore({
      reducer: {
        auth: authReducer,
        paymentSync: paymentSyncReducer,
      },
    });

    const loadSpy = vi
      .spyOn(idbStorage, 'loadPaymentSyncSnapshot')
      .mockResolvedValue(CACHED_SNAPSHOT);
    const saveSpy = vi
      .spyOn(idbStorage, 'savePaymentSyncSnapshot')
      .mockResolvedValue(undefined);
    const executeReconcile = vi.fn().mockResolvedValue({
      data: { reconcilePaymentState: FRESH_SNAPSHOT },
    });
    const onReconciled = vi.fn();

    const controller = new AbortController();
    const result = await runPaymentSyncWorkflow({
      userId: 'usr-1',
      signal: controller.signal,
      hydrateFromCache: true,
      dispatch: store.dispatch,
      executeReconcile,
      onReconciled,
    });

    expect(loadSpy).toHaveBeenCalledWith('usr-1');
    expect(executeReconcile).toHaveBeenCalledWith({
      clientKnownSpendCents: CACHED_SNAPSHOT.totalSettledSpendCents,
    });
    expect(saveSpy).toHaveBeenCalledWith('usr-1', FRESH_SNAPSHOT);
    expect(onReconciled).toHaveBeenCalledWith(FRESH_SNAPSHOT);
    expect(result).toEqual(FRESH_SNAPSHOT);

    const state = store.getState().paymentSync;
    expect(state.status).toBe('synced');
    expect(state.lastSource).toBe('stripe_reconcile');
    expect(state.settledNowCount).toBe(1);
    expect(state.snapshot).toEqual(FRESH_SNAPSHOT);
  });

  it('marks status as drift_detected when backend reports non-zero drift or pending sessions', async () => {
    const store = configureStore({
      reducer: {
        paymentSync: paymentSyncReducer,
      },
    });

    const driftSnapshot: PaymentSyncSnapshot = {
      ...FRESH_SNAPSHOT,
      driftCents: 2900,
      isSynced: false,
      settledNowCount: 0,
    };

    vi.spyOn(idbStorage, 'loadPaymentSyncSnapshot').mockResolvedValue(null);
    vi.spyOn(idbStorage, 'savePaymentSyncSnapshot').mockResolvedValue(undefined);

    const controller = new AbortController();
    await runPaymentSyncWorkflow({
      userId: 'usr-1',
      clientKnownSpendCents: 2100,
      signal: controller.signal,
      hydrateFromCache: true,
      dispatch: store.dispatch,
      executeReconcile: vi.fn().mockResolvedValue({
        data: { reconcilePaymentState: driftSnapshot },
      }),
    });

    const state = store.getState().paymentSync;
    expect(state.status).toBe('drift_detected');
    expect(state.driftCents).toBe(2900);
  });

  it('handles GraphQL errors gracefully by setting error state without throwing', async () => {
    const store = configureStore({
      reducer: {
        paymentSync: paymentSyncReducer,
      },
    });

    vi.spyOn(idbStorage, 'loadPaymentSyncSnapshot').mockResolvedValue(null);
    const saveSpy = vi.spyOn(idbStorage, 'savePaymentSyncSnapshot');

    const controller = new AbortController();
    const result = await runPaymentSyncWorkflow({
      userId: 'usr-1',
      signal: controller.signal,
      hydrateFromCache: true,
      dispatch: store.dispatch,
      executeReconcile: vi.fn().mockResolvedValue({
        error: { message: 'Network unreachable' },
      }),
    });

    expect(result).toBeNull();
    expect(saveSpy).not.toHaveBeenCalled();
    expect(store.getState().paymentSync.status).toBe('error');
    expect(store.getState().paymentSync.error).toBe('Network unreachable');
  });

  it('aborts cleanly without dispatching stale updates when AbortController aborts mid-flight', async () => {
    const store = configureStore({
      reducer: {
        paymentSync: paymentSyncReducer,
      },
    });

    vi.spyOn(idbStorage, 'loadPaymentSyncSnapshot').mockResolvedValue(null);
    const saveSpy = vi.spyOn(idbStorage, 'savePaymentSyncSnapshot');

    const controller = new AbortController();
    const executeReconcile = vi.fn().mockImplementation(async () => {
      controller.abort();
      return { data: { reconcilePaymentState: FRESH_SNAPSHOT } };
    });

    const result = await runPaymentSyncWorkflow({
      userId: 'usr-1',
      signal: controller.signal,
      hydrateFromCache: true,
      dispatch: store.dispatch,
      executeReconcile,
    });

    expect(result).toBeNull();
    expect(saveSpy).not.toHaveBeenCalled();
    expect(store.getState().paymentSync.snapshot).toBeNull();
  });

  it('reads state.paymentSync defensively when minimal test store omits paymentSync reducer', () => {
    const minimalStore = configureStore({
      reducer: {
        auth: authReducer,
      },
    });

    const Probe = () => {
      const result = usePaymentStateSync({ userId: 'usr-1', enabled: true });
      return createElement('span', {
        'data-status': result.syncStatus,
        'data-has-snapshot': String(result.snapshot !== null),
        'data-drift': String(result.driftCents),
        'data-has-sync': String(typeof result.syncNow === 'function'),
      });
    };

    const html = renderToString(
      createElement(TestReduxProvider, { store: minimalStore }, createElement(Probe)),
    );

    expect(html).toContain('data-status="idle"');
    expect(html).toContain('data-has-snapshot="false"');
    expect(html).toContain('data-drift="0"');
    expect(html).toContain('data-has-sync="true"');
  });

  it('exposes populated paymentSync state from Redux store when reducer is registered', () => {
    const store = configureStore({
      reducer: {
        auth: authReducer,
        paymentSync: paymentSyncReducer,
      },
    });
    store.dispatch(reconcileSucceeded(FRESH_SNAPSHOT));

    const Probe = () => {
      const result = usePaymentStateSync({ userId: 'usr-1', enabled: true });
      return createElement('span', {
        'data-status': result.syncStatus,
        'data-spend': String(result.snapshot?.totalSettledSpendCents ?? 0),
        'data-settled': String(result.settledNowCount),
        'data-synced-at': result.lastSyncedAt ?? '',
      });
    };

    const html = renderToString(
      createElement(TestReduxProvider, { store }, createElement(Probe)),
    );

    const state = store.getState().paymentSync as PaymentSyncState;
    expect(state.status).toBe('synced');
    expect(html).toContain('data-status="synced"');
    expect(html).toContain('data-spend="5000"');
    expect(html).toContain('data-settled="1"');
    expect(html).toContain(`data-synced-at="${FRESH_SNAPSHOT.reconciledAt}"`);
  });
});
