import { useCallback, useEffect, useRef } from 'react';
import { useMutation } from 'urql';
import type { PaymentSyncSnapshot } from '@induktr/contracts';
import { useAppDispatch, useAppSelector } from '@/app/store';
import {
  hydrateFromIdb,
  reconcileFailed,
  reconcileSucceeded,
  startReconcile,
  type PaymentSyncState,
  type PaymentSyncStatus,
} from '@/app/store/payment-sync-slice';
import { RECONCILE_PAYMENT_STATE_MUTATION } from '@/shared/api/operations';
import { useAbortController } from '@/shared/lib/async';
import {
  loadPaymentSyncSnapshot,
  savePaymentSyncSnapshot,
} from '@/shared/lib/storage/payment-sync-idb';

export interface ReconcileMutationResult {
  data?: {
    reconcilePaymentState?: PaymentSyncSnapshot | null;
  };
  error?: {
    message?: string;
  };
}

export interface RunPaymentSyncWorkflowParams {
  userId: string;
  clientKnownSpendCents?: number | null;
  signal: AbortSignal;
  hydrateFromCache?: boolean;
  dispatch: (action: unknown) => void;
  executeReconcile: (variables: {
    clientKnownSpendCents?: number | null;
  }) => Promise<ReconcileMutationResult>;
  onReconciled?: (snapshot: PaymentSyncSnapshot) => void;
}

/**
 * Executes the 3-way payment state reconciliation workflow:
 * IndexedDB cached snapshot -> Backend PostgreSQL Ledger -> Live Stripe Checkout Sessions.
 */
export async function runPaymentSyncWorkflow({
  userId,
  clientKnownSpendCents,
  signal,
  hydrateFromCache = false,
  dispatch,
  executeReconcile,
  onReconciled,
}: RunPaymentSyncWorkflowParams): Promise<PaymentSyncSnapshot | null> {
  const normalizedUserId = userId.trim();
  if (!normalizedUserId || signal.aborted) {
    return null;
  }

  let effectiveKnownSpend = clientKnownSpendCents ?? null;

  if (hydrateFromCache) {
    const cachedSnapshot = await loadPaymentSyncSnapshot(normalizedUserId);
    if (signal.aborted) {
      return null;
    }
    if (cachedSnapshot) {
      dispatch(hydrateFromIdb(cachedSnapshot));
      if (effectiveKnownSpend === null) {
        effectiveKnownSpend = cachedSnapshot.totalSettledSpendCents;
      }
    }
  }

  if (signal.aborted) {
    return null;
  }

  dispatch(startReconcile());

  try {
    const result = await executeReconcile({
      clientKnownSpendCents: effectiveKnownSpend,
    });

    if (signal.aborted) {
      return null;
    }

    const freshSnapshot = result.data?.reconcilePaymentState ?? null;
    if (result.error || !freshSnapshot) {
      const errorMessage =
        result.error?.message || 'Unable to reconcile payment state with Stripe and PostgreSQL.';
      dispatch(reconcileFailed(errorMessage));
      return null;
    }

    dispatch(reconcileSucceeded(freshSnapshot));
    await savePaymentSyncSnapshot(normalizedUserId, freshSnapshot);

    if (!signal.aborted) {
      onReconciled?.(freshSnapshot);
    }

    return freshSnapshot;
  } catch (err) {
    if (!signal.aborted) {
      dispatch(
        reconcileFailed(
          err instanceof Error ? err.message : 'Payment state reconciliation failed.',
        ),
      );
    }
    return null;
  }
}

export interface UsePaymentStateSyncOptions {
  userId?: string | null;
  enabled?: boolean;
  clientKnownSpendCents?: number | null;
  onReconciled?: (snapshot: PaymentSyncSnapshot) => void;
}

export interface UsePaymentStateSyncResult {
  snapshot: PaymentSyncSnapshot | null;
  syncStatus: PaymentSyncStatus;
  lastSyncedAt: string | null;
  driftCents: number;
  settledNowCount: number;
  syncNow: () => Promise<PaymentSyncSnapshot | null>;
}

export function usePaymentStateSync(
  options: UsePaymentStateSyncOptions = {},
): UsePaymentStateSyncResult {
  const { userId, enabled = Boolean(userId), clientKnownSpendCents, onReconciled } = options;

  const dispatch = useAppDispatch();
  // Read defensively so minimal test stores without paymentSync reducer never crash
  const paymentSync = useAppSelector(
    (state) => (state as { paymentSync?: PaymentSyncState }).paymentSync,
  );

  const [, executeReconcileMutation] = useMutation<{
    reconcilePaymentState: PaymentSyncSnapshot;
  }>(RECONCILE_PAYMENT_STATE_MUTATION);

  const knownSpend =
    clientKnownSpendCents ?? paymentSync?.snapshot?.totalSettledSpendCents ?? null;

  const abortController = useAbortController();
  const onReconciledRef = useRef(onReconciled);
  const knownSpendRef = useRef<number | null>(knownSpend);

  useEffect(() => {
    onReconciledRef.current = onReconciled;
  }, [onReconciled]);

  useEffect(() => {
    knownSpendRef.current = knownSpend;
  }, [knownSpend]);

  useEffect(() => {
    const normalizedUserId = userId?.trim() ?? '';
    if (!enabled || !normalizedUserId) {
      return undefined;
    }

    const controller = abortController.renew();

    void runPaymentSyncWorkflow({
      userId: normalizedUserId,
      clientKnownSpendCents: knownSpendRef.current,
      signal: controller.signal,
      hydrateFromCache: true,
      dispatch,
      executeReconcile: (variables) => executeReconcileMutation(variables),
      onReconciled: (fresh) => onReconciledRef.current?.(fresh),
    });

    return () => {
      controller.abort();
    };
  }, [abortController, dispatch, enabled, executeReconcileMutation, userId]);

  const syncNow = useCallback(async (): Promise<PaymentSyncSnapshot | null> => {
    const normalizedUserId = userId?.trim() ?? '';
    if (!enabled || !normalizedUserId) {
      return null;
    }

    const controller = abortController.renew();
    return runPaymentSyncWorkflow({
      userId: normalizedUserId,
      clientKnownSpendCents: knownSpendRef.current,
      signal: controller.signal,
      hydrateFromCache: false,
      dispatch,
      executeReconcile: (variables) => executeReconcileMutation(variables),
      onReconciled: (fresh) => onReconciledRef.current?.(fresh),
    });
  }, [abortController, dispatch, enabled, executeReconcileMutation, userId]);

  return {
    snapshot: paymentSync?.snapshot ?? null,
    syncStatus: paymentSync?.status ?? 'idle',
    lastSyncedAt: paymentSync?.lastSyncedAt ?? null,
    driftCents: paymentSync?.driftCents ?? 0,
    settledNowCount: paymentSync?.settledNowCount ?? 0,
    syncNow,
  };
}
