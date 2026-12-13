import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { PaymentSyncSnapshot } from '@induktr/contracts';

export type PaymentSyncStatus =
  | 'idle'
  | 'hydrating'
  | 'reconciling'
  | 'synced'
  | 'drift_detected'
  | 'error';

export type PaymentSyncSource = 'none' | 'indexeddb' | 'stripe_reconcile';

export interface PaymentSyncState {
  snapshot: PaymentSyncSnapshot | null;
  status: PaymentSyncStatus;
  lastSource: PaymentSyncSource;
  lastSyncedAt: string | null;
  driftCents: number;
  settledNowCount: number;
  error: string | null;
}

export const initialPaymentSyncState: PaymentSyncState = {
  snapshot: null,
  status: 'idle',
  lastSource: 'none',
  lastSyncedAt: null,
  driftCents: 0,
  settledNowCount: 0,
  error: null,
};

export const paymentSyncSlice = createSlice({
  name: 'paymentSync',
  initialState: initialPaymentSyncState,
  reducers: {
    hydrateFromIdb: (state, action: PayloadAction<PaymentSyncSnapshot | null>) => {
      const snapshot = action.payload;
      if (!snapshot) {
        if (state.status === 'hydrating') {
          state.status = 'idle';
        }
        return;
      }

      state.snapshot = snapshot;
      state.lastSource = 'indexeddb';
      state.lastSyncedAt = snapshot.reconciledAt;
      state.driftCents = snapshot.driftCents;
      state.settledNowCount = snapshot.settledNowCount;
      state.status = snapshot.isSynced ? 'synced' : 'drift_detected';
      state.error = null;
    },
    startReconcile: (state) => {
      state.status = 'reconciling';
      state.error = null;
    },
    reconcileSucceeded: (state, action: PayloadAction<PaymentSyncSnapshot>) => {
      const snapshot = action.payload;
      state.snapshot = snapshot;
      state.lastSource = 'stripe_reconcile';
      state.lastSyncedAt = snapshot.reconciledAt;
      state.driftCents = snapshot.driftCents;
      state.settledNowCount = snapshot.settledNowCount;
      state.status = snapshot.isSynced ? 'synced' : 'drift_detected';
      state.error = null;
    },
    reconcileFailed: (state, action: PayloadAction<string>) => {
      state.status = 'error';
      state.error = action.payload;
    },
    resetPaymentSync: () => initialPaymentSyncState,
  },
});

export const {
  hydrateFromIdb,
  startReconcile,
  reconcileSucceeded,
  reconcileFailed,
  resetPaymentSync,
} = paymentSyncSlice.actions;

export const paymentSyncReducer = paymentSyncSlice.reducer;
