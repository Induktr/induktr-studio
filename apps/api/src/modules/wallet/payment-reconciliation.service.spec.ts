import { ServiceUnavailableException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PurchaseResponse, WalletSummary } from '@induktr/contracts';
import type { EcommerceService } from '../ecommerce/ecommerce.service';
import type { PrismaService } from '../prisma/prisma.service';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import type { StripeService } from './stripe.service';
import type { WalletService } from './wallet.service';

const USER_ID = 'user-reconcile-1';

function makeWalletSummary(overrides: Partial<WalletSummary> = {}): WalletSummary {
  return {
    id: 'wallet-1',
    userId: USER_ID,
    balanceCents: 5000,
    balanceUsd: 50,
    lifetimeDepositedCents: 10000,
    lifetimeSpentCents: 5000,
    currency: 'USD',
    transactions: [],
    updatedAt: '2026-12-11T08:00:00.000Z',
    ...overrides,
  };
}

function makePurchase(overrides: Partial<PurchaseResponse> = {}): PurchaseResponse {
  return {
    id: 'pur-1',
    userId: USER_ID,
    productId: 'prod-1',
    amountUsd: 19.99,
    status: 'PAID',
    downloadUrl: 'https://cdn.induktr.test/dl/1',
    createdAt: '2026-12-11T08:00:00.000Z',
    product: {
      id: 'prod-1',
      slug: 'alpha-kit',
      title: 'Alpha Kit',
      type: 'UI_KIT',
      priceUsd: 19.99,
      description: 'UI Kit',
      tier: 'CORE',
      badge: 'STANDARD',
      version: '1.0.0',
      fileSize: null,
      componentCount: null,
      features: [],
      isActive: true,
      createdAt: '2026-12-11T08:00:00.000Z',
    },
    ...overrides,
  };
}

describe('PaymentReconciliationService', () => {
  let service: PaymentReconciliationService;
  let mockPrisma: {
    walletTransaction: {
      findMany: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
    purchase: {
      findMany: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
  };
  let mockStripeService: {
    retrieveCheckoutSession: ReturnType<typeof vi.fn>;
  };
  let mockWalletService: {
    creditWalletFromStripeWebhook: ReturnType<typeof vi.fn>;
    getOrCreateWallet: ReturnType<typeof vi.fn>;
  };
  let mockEcommerceService: {
    confirmDirectStripePurchase: ReturnType<typeof vi.fn>;
    getUserPurchases: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    mockPrisma = {
      walletTransaction: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      purchase: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockStripeService = {
      retrieveCheckoutSession: vi.fn(),
    };

    mockWalletService = {
      creditWalletFromStripeWebhook: vi.fn(),
      getOrCreateWallet: vi.fn().mockResolvedValue(makeWalletSummary()),
    };

    mockEcommerceService = {
      confirmDirectStripePurchase: vi.fn(),
      getUserPurchases: vi.fn().mockResolvedValue([]),
    };

    service = new PaymentReconciliationService(
      mockPrisma as unknown as PrismaService,
      mockStripeService as unknown as StripeService,
      mockWalletService as unknown as WalletService,
      mockEcommerceService as unknown as EcommerceService,
    );
  });

  it('settles PENDING Stripe deposit and direct purchase idempotently', async () => {
    mockPrisma.walletTransaction.findMany.mockResolvedValue([
      {
        id: 'tx-dep-1',
        walletId: 'wallet-1',
        type: 'DEPOSIT',
        status: 'PENDING',
        amountCents: 2500,
        stripeSessionId: 'cs_live_dep_1',
      },
      {
        id: 'tx-sandbox-ignored',
        walletId: 'wallet-1',
        type: 'DEPOSIT',
        status: 'PENDING',
        amountCents: 1000,
        stripeSessionId: 'cs_test_sandbox_tx_1',
      },
    ]);

    mockPrisma.purchase.findMany.mockResolvedValue([
      {
        id: 'pur-direct-1',
        userId: USER_ID,
        status: 'PENDING',
        amountUsd: 49.99,
        stripeSessionId: 'cs_live_pur_1',
      },
    ]);

    mockStripeService.retrieveCheckoutSession.mockImplementation(async (sessionId: string) => {
      if (sessionId === 'cs_live_dep_1') {
        return {
          id: 'cs_live_dep_1',
          url: 'https://checkout.stripe.com/dep',
          paymentStatus: 'paid',
          status: 'complete',
          amountTotal: 2500,
          currency: 'usd',
          paymentIntentId: 'pi_dep_1',
          metadata: { userId: USER_ID },
        };
      }
      return {
        id: 'cs_live_pur_1',
        url: 'https://checkout.stripe.com/pur',
        paymentStatus: 'paid',
        status: 'complete',
        amountTotal: 4999,
        currency: 'usd',
        paymentIntentId: 'pi_pur_1',
        metadata: { userId: USER_ID, purchaseId: 'pur-direct-1' },
      };
    });

    mockWalletService.getOrCreateWallet.mockResolvedValue(
      makeWalletSummary({
        balanceCents: 7500,
        balanceUsd: 75,
        lifetimeDepositedCents: 12500,
        lifetimeSpentCents: 5000,
      }),
    );

    mockEcommerceService.getUserPurchases.mockResolvedValue([
      makePurchase({
        id: 'pur-direct-1',
        amountUsd: 49.99,
        status: 'PAID',
      }),
    ]);

    const snapshot = await service.reconcileUserPaymentState(USER_ID, 9999);

    expect(mockStripeService.retrieveCheckoutSession).toHaveBeenCalledTimes(2);
    expect(mockStripeService.retrieveCheckoutSession).not.toHaveBeenCalledWith('cs_test_sandbox_tx_1');

    expect(mockWalletService.creditWalletFromStripeWebhook).toHaveBeenCalledWith({
      stripeSessionId: 'cs_live_dep_1',
      stripePaymentIntentId: 'pi_dep_1',
      amountTotalCents: 2500,
      currency: 'usd',
      walletTransactionId: 'tx-dep-1',
      expectedUserId: USER_ID,
    });

    expect(mockEcommerceService.confirmDirectStripePurchase).toHaveBeenCalledWith({
      purchaseId: 'pur-direct-1',
      stripeSessionId: 'cs_live_pur_1',
      stripePaymentIntentId: 'pi_pur_1',
      amountTotalCents: 4999,
      currency: 'usd',
      userId: USER_ID,
    });

    expect(snapshot.settledNowCount).toBe(2);
    expect(snapshot.pendingStripeSessionsCount).toBe(0);
    expect(snapshot.walletSpendCents).toBe(5000);
    expect(snapshot.directStripeSpendCents).toBe(4999);
    expect(snapshot.totalSettledSpendCents).toBe(9999);
    expect(snapshot.stripeSettledDepositsCents).toBe(12500);
    expect(snapshot.driftCents).toBe(0);
    expect(snapshot.isSynced).toBe(true);
    expect(snapshot.syncSource).toBe('STRIPE_LIVE_RECONCILED');
  });

  it('marks expired Stripe sessions as CANCELLED without settling', async () => {
    mockPrisma.walletTransaction.findMany.mockResolvedValue([
      {
        id: 'tx-exp-1',
        walletId: 'wallet-1',
        type: 'DEPOSIT',
        status: 'PENDING',
        amountCents: 3000,
        stripeSessionId: 'cs_live_exp_dep',
      },
    ]);
    mockPrisma.purchase.findMany.mockResolvedValue([
      {
        id: 'pur-exp-1',
        userId: USER_ID,
        status: 'PENDING',
        amountUsd: 29,
        stripeSessionId: 'cs_live_exp_pur',
      },
    ]);

    mockStripeService.retrieveCheckoutSession.mockResolvedValue({
      id: 'cs_live_exp',
      url: '',
      paymentStatus: 'unpaid',
      status: 'expired',
      amountTotal: null,
      currency: 'usd',
      paymentIntentId: null,
      metadata: {},
    });

    mockWalletService.getOrCreateWallet.mockResolvedValue(
      makeWalletSummary({ lifetimeSpentCents: 0, lifetimeDepositedCents: 0, balanceCents: 0, balanceUsd: 0 }),
    );
    mockEcommerceService.getUserPurchases.mockResolvedValue([
      makePurchase({ id: 'pur-exp-1', amountUsd: 29, status: 'CANCELLED' }),
    ]);

    const snapshot = await service.reconcileUserPaymentState(USER_ID);

    expect(mockPrisma.walletTransaction.updateMany).toHaveBeenCalledWith({
      where: { id: 'tx-exp-1', status: 'PENDING' },
      data: { status: 'CANCELLED' },
    });
    expect(mockPrisma.purchase.updateMany).toHaveBeenCalledWith({
      where: { id: 'pur-exp-1', status: 'PENDING' },
      data: { status: 'CANCELLED' },
    });
    expect(mockWalletService.creditWalletFromStripeWebhook).not.toHaveBeenCalled();
    expect(mockEcommerceService.confirmDirectStripePurchase).not.toHaveBeenCalled();

    expect(snapshot.settledNowCount).toBe(0);
    expect(snapshot.pendingStripeSessionsCount).toBe(0);
    expect(snapshot.totalSettledSpendCents).toBe(0);
    expect(snapshot.isSynced).toBe(true);
    expect(snapshot.syncSource).toBe('POSTGRES_LEDGER_VERIFIED');
  });

  it('computes canonical integer-cent spend excluding PENDING/CANCELLED and wallet-paid duplicates', async () => {
    mockWalletService.getOrCreateWallet.mockResolvedValue(
      makeWalletSummary({
        lifetimeSpentCents: 3499,
        lifetimeDepositedCents: 5000,
        transactions: [
          {
            id: 'wtx-1',
            walletId: 'wallet-1',
            type: 'PURCHASE',
            status: 'COMPLETED',
            amountCents: 3499,
            balanceAfterCents: 1501,
            provider: 'WALLET',
            stripeSessionId: null,
            stripePaymentIntentId: null,
            idempotencyKey: null,
            purchaseId: 'pur-wallet-1',
            description: 'Wallet purchase',
            createdAt: '2026-12-11T08:00:00.000Z',
          },
        ],
      }),
    );

    mockEcommerceService.getUserPurchases.mockResolvedValue([
      makePurchase({ id: 'pur-wallet-1', amountUsd: 34.99, status: 'PAID' }),
      makePurchase({ id: 'pur-direct-paid', amountUsd: 19.99, status: 'PAID' }),
      makePurchase({ id: 'pur-direct-delivered', amountUsd: 14.95, status: 'DELIVERED' }),
      makePurchase({ id: 'pur-pending', amountUsd: 99, status: 'PENDING' }),
      makePurchase({ id: 'pur-cancelled', amountUsd: 50, status: 'CANCELLED' }),
    ]);

    const snapshot = await service.reconcileUserPaymentState(USER_ID);

    expect(snapshot.walletSpendCents).toBe(3499);
    expect(snapshot.directStripeSpendCents).toBe(1999 + 1495);
    expect(snapshot.totalSettledSpendCents).toBe(3499 + 1999 + 1495);
    expect(snapshot.driftCents).toBe(0);
    expect(snapshot.isSynced).toBe(true);
  });

  it('detects clientKnownSpendCents drift and sets isSynced to false', async () => {
    mockWalletService.getOrCreateWallet.mockResolvedValue(
      makeWalletSummary({ lifetimeSpentCents: 2000 }),
    );
    mockEcommerceService.getUserPurchases.mockResolvedValue([
      makePurchase({ id: 'pur-direct-1', amountUsd: 15.5, status: 'PAID' }),
    ]);

    const snapshot = await service.reconcileUserPaymentState(USER_ID, 3000);

    expect(snapshot.totalSettledSpendCents).toBe(3550);
    expect(snapshot.driftCents).toBe(550);
    expect(snapshot.isSynced).toBe(false);
    expect(snapshot.syncSource).toBe('POSTGRES_LEDGER_VERIFIED');
  });

  it('falls back gracefully without throwing when Stripe API is unconfigured or unreachable', async () => {
    mockPrisma.walletTransaction.findMany.mockResolvedValue([
      {
        id: 'tx-open-1',
        walletId: 'wallet-1',
        type: 'DEPOSIT',
        status: 'PENDING',
        amountCents: 2000,
        stripeSessionId: 'cs_live_open_1',
      },
    ]);
    mockPrisma.purchase.findMany.mockResolvedValue([
      {
        id: 'pur-open-1',
        userId: USER_ID,
        status: 'PENDING',
        amountUsd: 10,
        stripeSessionId: 'cs_live_open_2',
      },
    ]);

    mockStripeService.retrieveCheckoutSession.mockRejectedValue(
      new ServiceUnavailableException('STRIPE_SECRET_KEY is not configured'),
    );

    mockWalletService.getOrCreateWallet.mockResolvedValue(
      makeWalletSummary({ lifetimeSpentCents: 1200 }),
    );
    mockEcommerceService.getUserPurchases.mockResolvedValue([]);

    const snapshot = await service.reconcileUserPaymentState(USER_ID, 1200);

    expect(snapshot.settledNowCount).toBe(0);
    expect(snapshot.pendingStripeSessionsCount).toBe(2);
    expect(snapshot.totalSettledSpendCents).toBe(1200);
    expect(snapshot.driftCents).toBe(0);
    expect(snapshot.isSynced).toBe(false);
    expect(snapshot.syncSource).toBe('POSTGRES_LEDGER_VERIFIED');
  });
});
