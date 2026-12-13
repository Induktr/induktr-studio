import { createHmac } from 'crypto';
import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { AuthService } from '../auth/auth.service';
import { OptionalSessionGuard } from '../auth/optional-session.guard';
import type { PrismaService } from '../prisma/prisma.service';
import type { StripeService } from '../wallet/stripe.service';
import { WalletService } from '../wallet/wallet.service';
import { GqlOrderStatus, GqlPaymentProvider, GqlProductType } from './dto/ecommerce.dto';
import { EcommerceResolver } from './ecommerce.resolver';
import { EcommerceService } from './ecommerce.service';

describe('EcommerceResolver', () => {
  const mockEcommerceService = {
    getProducts: vi.fn(),
    getUserPurchases: vi.fn(),
    getUserOrders: vi.fn(),
    createCustomOrder: vi.fn(),
    initPurchase: vi.fn(),
    confirmPurchasePayment: vi.fn(),
    syncDirectStripePurchase: vi.fn(),
    generateDigitalDownloadUrl: vi.fn(),
    getSystemShowcases: vi.fn(),
  } as unknown as EcommerceService;

  const resolver = new EcommerceResolver(mockEcommerceService);

  it('delegates getProducts to EcommerceService', async () => {
    const mockList = [
      {
        id: 'p-1',
        slug: 'kit',
        title: 'Kit',
        type: GqlProductType.UI_KIT,
        priceUsd: 199,
        description: 'Test',
        createdAt: new Date().toISOString(),
      },
    ];
    vi.mocked(mockEcommerceService.getProducts).mockResolvedValue(mockList);

    const result = await resolver.getProducts();
    expect(result).toEqual(mockList);
    expect(mockEcommerceService.getProducts).toHaveBeenCalledTimes(1);
  });

  it('delegates getMyPurchases using authenticated user ID', async () => {
    vi.mocked(mockEcommerceService.getUserPurchases).mockResolvedValue([]);

    const result = await resolver.getMyPurchases({ id: 'user-777' });
    expect(result).toEqual([]);
    expect(mockEcommerceService.getUserPurchases).toHaveBeenCalledWith('user-777');
  });

  it('delegates createCustomOrder using authenticated user ID', async () => {
    const expected = {
      id: 'ord-1',
      userId: 'user-777',
      title: 'DevOps & CI/CD',
      budgetUsd: 5000,
      status: GqlOrderStatus.PENDING,
      milestones: [],
      createdAt: new Date().toISOString(),
    };
    vi.mocked(mockEcommerceService.createCustomOrder).mockResolvedValue(expected);

    const result = await resolver.createCustomOrder(
      { title: 'DevOps & CI/CD', budgetUsd: 5000 },
      { id: 'user-777' },
    );
    expect(result).toEqual(expected);
  });

  it('delegates getSystemShowcases to EcommerceService', async () => {
    const mockShowcases = [
      {
        id: 'sc-1',
        slug: 'autonomous-ai-swarm',
        number: '001',
        category: 'AGENTIC INFRASTRUCTURE',
        title: 'Autonomous AI Swarm',
        tagline: 'Complexity. Orchestrated.',
        description: 'Coordinated agent network',
        topology: '{}',
        metrics: '{}',
        recentLog: 'ok',
        sortOrder: 1,
        isActive: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    vi.mocked(mockEcommerceService.getSystemShowcases).mockResolvedValue(mockShowcases);

    const result = await resolver.getSystemShowcases();
    expect(result).toEqual(mockShowcases);
    expect(mockEcommerceService.getSystemShowcases).toHaveBeenCalledTimes(1);
  });

  it('delegates confirmPurchasePayment to EcommerceService', async () => {
    const expected = {
      id: 'pur-1',
      userId: 'user-777',
      productId: 'prod-1',
      amountUsd: 149,
      status: GqlOrderStatus.PAID,
      downloadUrl: 'https://cdn.induktr.studio/artifacts/kit.zip?token=xyz',
      createdAt: new Date().toISOString(),
    };
    vi.mocked(mockEcommerceService.confirmPurchasePayment).mockResolvedValue(expected);

    const input = {
      purchaseId: 'pur-1',
      transactionId: 'tx-123',
      provider: GqlPaymentProvider.STRIPE,
      signature: 'sig-abc',
    };
    const result = await resolver.confirmPurchasePayment(input);
    expect(result).toEqual(expected);
    expect(mockEcommerceService.confirmPurchasePayment).toHaveBeenCalledWith(input);
  });

  it('delegates syncDirectStripePurchase with optional purchaseId to EcommerceService', async () => {
    const expected = {
      id: 'pur-direct-1',
      userId: 'user-777',
      productId: 'prod-1',
      amountUsd: 249,
      status: GqlOrderStatus.PAID,
      downloadUrl: 'https://cdn.induktr.studio/artifacts/kit.zip?token=xyz',
      stripeSessionId: 'cs_test_sync_1',
      stripePaymentIntentId: 'pi_test_sync_1',
      createdAt: new Date().toISOString(),
    };
    vi.mocked(mockEcommerceService.syncDirectStripePurchase).mockResolvedValue(expected);

    const withoutPurchaseId = await resolver.syncDirectStripePurchase(
      'cs_test_sync_1',
      undefined,
      { id: 'user-777' },
    );
    expect(withoutPurchaseId).toEqual(expected);
    expect(mockEcommerceService.syncDirectStripePurchase).toHaveBeenCalledWith(
      'user-777',
      'cs_test_sync_1',
      undefined,
    );

    const withPurchaseId = await resolver.syncDirectStripePurchase(
      'cs_test_sync_1',
      'pur-direct-1',
      { id: 'user-777' },
    );
    expect(withPurchaseId).toEqual(expected);
    expect(mockEcommerceService.syncDirectStripePurchase).toHaveBeenCalledWith(
      'user-777',
      'cs_test_sync_1',
      'pur-direct-1',
    );
  });

  it('falls back to DEFAULT_FALLBACK_USER_ID (c3d79e60-9ff1-4a7b-a367-27b596dbcf41) when user is unauthenticated', async () => {
    vi.mocked(mockEcommerceService.getUserPurchases).mockResolvedValue([]);
    vi.mocked(mockEcommerceService.getUserOrders).mockResolvedValue([]);
    vi.mocked(mockEcommerceService.generateDigitalDownloadUrl).mockResolvedValue('https://cdn.example/dl');
    vi.mocked(mockEcommerceService.createCustomOrder).mockResolvedValue({
      id: 'ord-fallback',
      userId: 'c3d79e60-9ff1-4a7b-a367-27b596dbcf41',
      title: 'Fallback Order',
      budgetUsd: 1000,
      status: GqlOrderStatus.PENDING,
      milestones: [],
      createdAt: new Date().toISOString(),
    });
    vi.mocked(mockEcommerceService.initPurchase).mockResolvedValue({
      id: 'pur-fallback',
      userId: 'c3d79e60-9ff1-4a7b-a367-27b596dbcf41',
      productId: 'prod-1',
      amountUsd: 99,
      status: GqlOrderStatus.PENDING,
      createdAt: new Date().toISOString(),
    });

    await resolver.getMyPurchases(undefined);
    await resolver.getMyOrders(undefined);
    await resolver.getDigitalDownloadUrl('pur-1', undefined);
    await resolver.createCustomOrder({ title: 'Fallback Order', budgetUsd: 1000 }, undefined);
    await resolver.initPurchase({ productId: 'prod-1' }, undefined);

    expect(mockEcommerceService.getUserPurchases).toHaveBeenCalledWith('c3d79e60-9ff1-4a7b-a367-27b596dbcf41');
    expect(mockEcommerceService.getUserOrders).toHaveBeenCalledWith('c3d79e60-9ff1-4a7b-a367-27b596dbcf41');
    expect(mockEcommerceService.generateDigitalDownloadUrl).toHaveBeenCalledWith(
      'pur-1',
      'c3d79e60-9ff1-4a7b-a367-27b596dbcf41',
    );
    expect(mockEcommerceService.createCustomOrder).toHaveBeenCalledWith(
      'c3d79e60-9ff1-4a7b-a367-27b596dbcf41',
      { title: 'Fallback Order', budgetUsd: 1000 },
    );
    expect(mockEcommerceService.initPurchase).toHaveBeenCalledWith(
      'c3d79e60-9ff1-4a7b-a367-27b596dbcf41',
      'prod-1',
    );
  });

  it('resolves Bearer session into req.user and returns purchases created by WalletService.purchaseWithWallet', async () => {
    const SESSION_SECRET = 'integration-session-secret';
    const sessionToken = 'ind_session_wallet_buyer';
    const tokenHash = createHmac('sha256', SESSION_SECRET).update(sessionToken).digest('hex');
    const buyerId = 'c3d79e60-9ff1-4a7b-a367-27b596dbcf41';
    const now = new Date();

    const purchasesStore: Array<{
      id: string;
      userId: string;
      productId: string;
      amountUsd: number;
      status: string;
      downloadUrl: string | null;
      createdAt: Date;
    }> = [];

    const mockProduct = {
      id: 'prod-quantum-1',
      slug: 'quantum-ui-kit',
      title: 'Quantum UI Kit',
      type: 'UI_KIT',
      priceUsd: 149,
      description: 'Pro UI Kit',
      tier: 'PRO',
      badge: 'VERIFIED',
      version: '1.0.0',
      fileSize: '12 MB',
      componentCount: 120,
      features: ['Tokens'],
      artifactKey: 'artifacts/quantum-ui-kit.zip',
      isActive: true,
      createdAt: now,
    };

    const mockWallet = {
      id: 'wal-1',
      userId: buyerId,
      balanceCents: 50000,
      lifetimeDepositedCents: 50000,
      lifetimeSpentCents: 0,
      currency: 'USD',
      createdAt: now,
      updatedAt: now,
      transactions: [],
    };

    const mockPrisma = {
      session: {
        findUnique: vi.fn(async ({ where }: { where: { tokenHash: string } }) => {
          if (where.tokenHash !== tokenHash) return null;
          return {
            id: 'sess-wallet-1',
            tokenHash,
            expiresAt: new Date(Date.now() + 60_000),
            user: {
              id: buyerId,
              telegramId: '123456789',
              username: 'alexmorgan',
              firstName: 'Alex Morgan',
              role: 'CLIENT',
            },
          };
        }),
      },
      product: {
        findFirst: vi.fn().mockResolvedValue(mockProduct),
      },
      wallet: {
        findUnique: vi.fn().mockResolvedValue(mockWallet),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      walletTransaction: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'wtx-1',
          walletId: mockWallet.id,
          type: 'PURCHASE',
          amountCents: data.amountCents as number,
          status: 'COMPLETED',
          provider: 'VIRTUAL_WALLET',
          externalTxId: null,
          purchaseId: data.purchaseId as string,
          description: data.description as string,
          idempotencyKey: null,
          createdAt: now,
        })),
      },
      purchase: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const created = {
            id: 'pur-wallet-1',
            userId: data.userId as string,
            productId: data.productId as string,
            amountUsd: data.amountUsd as number,
            status: data.status as string,
            downloadUrl: (data.downloadUrl as string | null) ?? null,
            createdAt: now,
          };
          purchasesStore.push(created);
          return created;
        }),
        findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
          purchasesStore.filter((p) => p.userId === where.userId),
        ),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockPrisma)),
    } as unknown as PrismaService;

    const mockConfig = {
      get: vi.fn((key: string) => (key === 'SESSION_SECRET' ? SESSION_SECRET : undefined)),
    } as unknown as ConfigService;

    const authService = new AuthService(mockConfig, mockPrisma);
    const guard = new OptionalSessionGuard(authService);
    const ecommerceService = new EcommerceService(mockPrisma);
    const walletService = new WalletService(mockPrisma, {} as StripeService, ecommerceService);
    const realResolver = new EcommerceResolver(ecommerceService);

    const prevDownloadSecret = process.env.DOWNLOAD_SIGNING_SECRET;
    process.env.DOWNLOAD_SIGNING_SECRET = 'test-download-signing-secret';
    try {
      // 1. Purchase with Virtual Wallet as buyer
      const purchaseOutcome = await walletService.purchaseWithWallet(buyerId, {
        productId: mockProduct.id,
      });
      expect(purchaseOutcome.purchase.id).toBe('pur-wallet-1');

      // 2. Resolve Bearer session token via OptionalSessionGuard
      const req: { headers: Record<string, string>; user?: { id: string } } = {
        headers: { authorization: `Bearer ${sessionToken}` },
      };
      const ctx = {
        getType: () => 'graphql',
        getClass: () => EcommerceResolver,
        getHandler: () => ({}),
        getArgs: () => [undefined, undefined, { req }, undefined],
        getArgByIndex: (idx: number) => (idx === 2 ? { req } : undefined),
        switchToHttp: () => ({ getRequest: () => req }),
      } as unknown as ExecutionContext;

      const allowed = await guard.canActivate(ctx);
      expect(allowed).toBe(true);
      expect(req.user?.id).toBe(buyerId);

      // 3. Query myPurchases using resolved req.user
      const myPurchases = await realResolver.getMyPurchases(req.user);
      expect(myPurchases).toHaveLength(1);
      expect(myPurchases[0]?.id).toBe('pur-wallet-1');
      expect(myPurchases[0]?.userId).toBe(buyerId);
      expect(myPurchases[0]?.status).toBe(GqlOrderStatus.PAID);
    } finally {
      if (prevDownloadSecret === undefined) {
        delete process.env.DOWNLOAD_SIGNING_SECRET;
      } else {
        process.env.DOWNLOAD_SIGNING_SECRET = prevDownloadSecret;
      }
    }
  });
});
