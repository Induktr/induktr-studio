import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EcommerceService } from '../ecommerce/ecommerce.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StripeService } from './stripe.service';
import { WalletService } from './wallet.service';

interface InMemoryWallet {
  id: string;
  userId: string;
  balanceCents: number;
  lifetimeDepositedCents: number;
  lifetimeSpentCents: number;
  currency: string;
  updatedAt: Date;
}

interface InMemoryWalletTx {
  id: string;
  walletId: string;
  type: 'DEPOSIT' | 'PURCHASE' | 'REFUND';
  status: 'PENDING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  amountCents: number;
  balanceAfterCents: number | null;
  provider: string;
  stripeSessionId: string | null;
  stripePaymentIntentId: string | null;
  idempotencyKey: string | null;
  purchaseId: string | null;
  description: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

interface InMemoryProduct {
  id: string;
  slug: string;
  title: string;
  type: string;
  priceUsd: number;
  description: string;
  tier: string;
  badge: string;
  version: string;
  fileSize: string | null;
  componentCount: number | null;
  features: string[];
  artifactKey: string;
  isActive: boolean;
  createdAt: Date;
}

interface InMemoryPurchase {
  id: string;
  userId: string;
  productId: string;
  amountUsd: number;
  status: string;
  downloadUrl: string | null;
  createdAt: Date;
}

describe('WalletService', () => {
  const userId = 'c3d79e60-9ff1-4a7b-a367-27b596dbcf41';
  const otherUserId = 'other-user-uuid-9999';
  let wallets: InMemoryWallet[];
  let transactions: InMemoryWalletTx[];
  let products: InMemoryProduct[];
  let purchases: InMemoryPurchase[];
  let notificationLogs: Array<Record<string, unknown>>;

  let mockStripeService: {
    createCheckoutSession: ReturnType<typeof vi.fn>;
    retrieveCheckoutSession: ReturnType<typeof vi.fn>;
  };
  let mockEcommerceService: {
    issueSignedDownloadUrl: ReturnType<typeof vi.fn>;
  };
  let service: WalletService;

  function buildMockPrisma(): PrismaService {
    const db = {
      wallet: {
        findUnique: vi.fn(async (args: { where: { userId?: string; id?: string }; include?: unknown }) => {
          const found = wallets.find(
            (w) =>
              (args.where.userId && w.userId === args.where.userId) ||
              (args.where.id && w.id === args.where.id),
          );
          if (!found) return null;
          const walletTxs = transactions
            .filter((t) => t.walletId === found.id)
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
          return { ...found, transactions: walletTxs };
        }),
        create: vi.fn(async (args: { data: { userId: string; balanceCents?: number; lifetimeDepositedCents?: number; lifetimeSpentCents?: number; currency?: string } }) => {
          const created: InMemoryWallet = {
            id: `wallet-${wallets.length + 1}`,
            userId: args.data.userId,
            balanceCents: args.data.balanceCents ?? 0,
            lifetimeDepositedCents: args.data.lifetimeDepositedCents ?? 0,
            lifetimeSpentCents: args.data.lifetimeSpentCents ?? 0,
            currency: args.data.currency ?? 'USD',
            updatedAt: new Date(),
          };
          wallets.push(created);
          return { ...created, transactions: [] };
        }),
        update: vi.fn(async (args: { where: { id: string }; data: { balanceCents?: { increment: number }; lifetimeDepositedCents?: { increment: number } } }) => {
          const found = wallets.find((w) => w.id === args.where.id);
          if (!found) throw new Error('Wallet not found');
          if (args.data.balanceCents?.increment) {
            found.balanceCents += args.data.balanceCents.increment;
          }
          if (args.data.lifetimeDepositedCents?.increment) {
            found.lifetimeDepositedCents += args.data.lifetimeDepositedCents.increment;
          }
          found.updatedAt = new Date();
          return { ...found };
        }),
        updateMany: vi.fn(async (args: { where: { id: string; balanceCents?: { gte: number } }; data: { balanceCents?: { decrement: number }; lifetimeSpentCents?: { increment: number } } }) => {
          const found = wallets.find((w) => w.id === args.where.id);
          if (!found) return { count: 0 };
          const minRequired = args.where.balanceCents?.gte ?? 0;
          if (found.balanceCents < minRequired) {
            return { count: 0 };
          }
          if (args.data.balanceCents?.decrement) {
            found.balanceCents -= args.data.balanceCents.decrement;
          }
          if (args.data.lifetimeSpentCents?.increment) {
            found.lifetimeSpentCents += args.data.lifetimeSpentCents.increment;
          }
          found.updatedAt = new Date();
          return { count: 1 };
        }),
      },
      walletTransaction: {
        findUnique: vi.fn(async (args: { where: { idempotencyKey?: string } }) => {
          const found = transactions.find(
            (t) => args.where.idempotencyKey && t.idempotencyKey === args.where.idempotencyKey,
          );
          if (!found) return null;
          const wallet = wallets.find((w) => w.id === found.walletId);
          return { ...found, wallet };
        }),
        findFirst: vi.fn(async (args: { where: { stripeSessionId?: string; OR?: Array<{ id?: string; stripeSessionId?: string }> } }) => {
          const found = transactions.find((t) => {
            if (args.where.stripeSessionId && t.stripeSessionId === args.where.stripeSessionId) {
              return true;
            }
            if (args.where.OR) {
              return args.where.OR.some(
                (cond) =>
                  (cond.id && t.id === cond.id) ||
                  (cond.stripeSessionId && t.stripeSessionId === cond.stripeSessionId),
              );
            }
            return false;
          });
          if (!found) return null;
          const wallet = wallets.find((w) => w.id === found.walletId);
          return { ...found, wallet };
        }),
        create: vi.fn(async (args: { data: Partial<InMemoryWalletTx> & { walletId: string; type: InMemoryWalletTx['type']; amountCents: number; description: string } }) => {
          const created: InMemoryWalletTx = {
            id: `tx-${transactions.length + 1}`,
            walletId: args.data.walletId,
            type: args.data.type,
            status: args.data.status ?? 'PENDING',
            amountCents: args.data.amountCents,
            balanceAfterCents: args.data.balanceAfterCents ?? null,
            provider: args.data.provider ?? 'WALLET',
            stripeSessionId: args.data.stripeSessionId ?? null,
            stripePaymentIntentId: args.data.stripePaymentIntentId ?? null,
            idempotencyKey: args.data.idempotencyKey ?? null,
            purchaseId: args.data.purchaseId ?? null,
            description: args.data.description,
            metadata: (args.data.metadata as Record<string, unknown>) ?? {},
            createdAt: new Date(),
          };
          transactions.push(created);
          return { ...created };
        }),
        update: vi.fn(async (args: { where: { id: string }; data: Partial<InMemoryWalletTx> }) => {
          const found = transactions.find((t) => t.id === args.where.id);
          if (!found) throw new Error('Tx not found');
          Object.assign(found, args.data);
          return { ...found };
        }),
        updateMany: vi.fn(async (args: { where: { id: string; status: InMemoryWalletTx['status'] }; data: Partial<InMemoryWalletTx> }) => {
          const found = transactions.find(
            (t) => t.id === args.where.id && t.status === args.where.status,
          );
          if (!found) return { count: 0 };
          Object.assign(found, args.data);
          return { count: 1 };
        }),
      },
      product: {
        findFirst: vi.fn(async (args: { where: { OR?: Array<{ id?: string; slug?: string }>; isActive?: boolean } }) => {
          return (
            products.find((p) => {
              if (args.where.isActive !== undefined && p.isActive !== args.where.isActive) {
                return false;
              }
              if (args.where.OR) {
                return args.where.OR.some(
                  (cond) => (cond.id && p.id === cond.id) || (cond.slug && p.slug === cond.slug),
                );
              }
              return true;
            }) ?? null
          );
        }),
      },
      purchase: {
        findUnique: vi.fn(async (args: { where: { id: string } }) => {
          const found = purchases.find((p) => p.id === args.where.id);
          if (!found) return null;
          const product = products.find((pr) => pr.id === found.productId) ?? null;
          return { ...found, product };
        }),
        create: vi.fn(async (args: { data: InMemoryPurchase }) => {
          const created: InMemoryPurchase = {
            ...args.data,
            createdAt: new Date(),
          };
          purchases.push(created);
          const product = products.find((pr) => pr.id === created.productId) ?? null;
          return { ...created, product };
        }),
      },
      notificationLog: {
        create: vi.fn(async (args: { data: Record<string, unknown> }) => {
          notificationLogs.push(args.data);
          return { id: `notif-${notificationLogs.length}` };
        }),
      },
      $transaction: vi.fn(async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
        return fn(db);
      }),
    };

    return db as unknown as PrismaService;
  }

  beforeEach(() => {
    wallets = [];
    transactions = [];
    purchases = [];
    notificationLogs = [];
    products = [
      {
        id: 'prod-cheatsheets-id',
        slug: 'architecture-cheatsheets',
        title: 'Architecture Cheatsheets',
        type: 'CHEATSHEET_HIGH_LEVEL',
        priceUsd: 69,
        description: 'High-level and low-level system design blueprints',
        tier: 'CORE',
        badge: 'PDF + MD',
        version: '2.0.0',
        fileSize: '18 MB',
        componentCount: 12,
        features: ['Zero-lock patterns'],
        artifactKey: 'architecture-cheatsheets.zip',
        isActive: true,
        createdAt: new Date('2026-12-01T00:00:00Z'),
      },
    ];

    mockStripeService = {
      createCheckoutSession: vi.fn(async (params: { walletTransactionId: string }) => ({
        id: `cs_test_${params.walletTransactionId}`,
        url: `https://checkout.stripe.com/c/pay/cs_test_${params.walletTransactionId}`,
        paymentStatus: 'unpaid',
        status: 'open',
        amountTotal: 10000,
        currency: 'usd',
        paymentIntentId: null,
        metadata: {
          userId,
          walletTransactionId: params.walletTransactionId,
        },
      })),
      retrieveCheckoutSession: vi.fn(),
    };

    mockEcommerceService = {
      issueSignedDownloadUrl: vi.fn(
        (purchaseId: string, uid: string, slug: string) =>
          `https://cdn.induktr.studio/artifacts/${slug}.zip?token=${purchaseId}.${uid}`,
      ),
    };

    service = new WalletService(
      buildMockPrisma(),
      mockStripeService as unknown as StripeService,
      mockEcommerceService as unknown as EcommerceService,
    );
  });

  it('creates a zero-balance wallet on first access and returns it', async () => {
    const wallet = await service.getOrCreateWallet(userId);
    expect(wallet.userId).toBe(userId);
    expect(wallet.balanceCents).toBe(0);
    expect(wallet.balanceUsd).toBe(0);
    expect(wallet.transactions).toEqual([]);
  });

  it('credits wallet idempotently on double-delivered Stripe webhook', async () => {
    const session = await service.createStripeTopUpSession(userId, {
      amountUsd: 100,
      idempotencyKey: 'topup-idem-12345678',
    });

    expect(session.amountCents).toBe(10000);
    expect(session.status).toBe('PENDING');

    const firstCredit = await service.creditWalletFromStripeWebhook({
      stripeSessionId: session.sessionId,
      stripePaymentIntentId: 'pi_test_1',
      amountTotalCents: 10000,
      currency: 'usd',
      walletTransactionId: session.transactionId,
      expectedUserId: userId,
    });

    expect(firstCredit.balanceCents).toBe(10000);
    expect(firstCredit.lifetimeDepositedCents).toBe(10000);

    // Second webhook delivery must be a no-op
    const secondCredit = await service.creditWalletFromStripeWebhook({
      stripeSessionId: session.sessionId,
      stripePaymentIntentId: 'pi_test_1',
      amountTotalCents: 10000,
      currency: 'usd',
      walletTransactionId: session.transactionId,
      expectedUserId: userId,
    });

    expect(secondCredit.balanceCents).toBe(10000);
    expect(secondCredit.lifetimeDepositedCents).toBe(10000);
    expect(notificationLogs).toHaveLength(1);
  });

  it('rejects underpaid Stripe webhook settlement', async () => {
    const session = await service.createStripeTopUpSession(userId, {
      amountUsd: 100,
    });

    await expect(
      service.creditWalletFromStripeWebhook({
        stripeSessionId: session.sessionId,
        amountTotalCents: 5000,
        currency: 'usd',
        walletTransactionId: session.transactionId,
        expectedUserId: userId,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('blocks cross-user Stripe session hijack during syncStripeTopUpSession', async () => {
    const session = await service.createStripeTopUpSession(userId, {
      amountUsd: 50,
    });

    mockStripeService.retrieveCheckoutSession.mockResolvedValue({
      id: session.sessionId,
      url: session.checkoutUrl,
      paymentStatus: 'paid',
      status: 'complete',
      amountTotal: 5000,
      currency: 'usd',
      paymentIntentId: 'pi_hijack',
      metadata: {
        userId,
        walletTransactionId: session.transactionId,
      },
    });

    await expect(
      service.syncStripeTopUpSession(otherUserId, session.sessionId),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('enforces atomic balance debit under 10x concurrent double-spend attempts ($100 balance buying $69 asset)', async () => {
    wallets.push({
      id: 'wallet-concurrent',
      userId,
      balanceCents: 10000,
      lifetimeDepositedCents: 10000,
      lifetimeSpentCents: 0,
      currency: 'USD',
      updatedAt: new Date(),
    });

    const attempts = Array.from({ length: 10 }, (_, idx) =>
      service.purchaseWithWallet(userId, {
        productId: 'architecture-cheatsheets',
        idempotencyKey: `concurrent-buy-${idx}-12345678`,
      }),
    );

    const results = await Promise.allSettled(attempts);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(9);

    for (const failure of rejected) {
      expect(failure.reason).toBeInstanceOf(BadRequestException);
    }

    const firstFulfilled = fulfilled[0];
    if (!firstFulfilled) {
      throw new Error('Expected exactly one fulfilled concurrent purchase');
    }
    const winner = firstFulfilled.value;
    expect(winner.purchase.status).toBe('PAID');
    expect(winner.purchase.downloadUrl).toContain('https://cdn.induktr.studio/artifacts/architecture-cheatsheets.zip');
    expect(winner.wallet.balanceCents).toBe(3100);
    expect(winner.wallet.balanceUsd).toBe(31);
    expect(winner.wallet.lifetimeSpentCents).toBe(6900);
    expect(purchases).toHaveLength(1);
  });
});
