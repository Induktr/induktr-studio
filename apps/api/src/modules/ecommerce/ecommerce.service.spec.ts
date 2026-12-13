import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'crypto';
import { UnauthorizedException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import type { StripeService } from '../wallet/stripe.service';
import { GqlOrderStatus, GqlPaymentProvider, GqlProductType } from './dto/ecommerce.dto';
import { EcommerceService } from './ecommerce.service';

interface MockPrismaEcommerceClient {
  product: {
    findMany: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
    findFirst: ReturnType<typeof vi.fn>;
  };
  purchase: {
    findMany: ReturnType<typeof vi.fn>;
    findFirst: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  customOrder: {
    findMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
  systemShowcase: {
    findMany: ReturnType<typeof vi.fn>;
  };
  notificationLog: {
    create: ReturnType<typeof vi.fn>;
  };
}

describe('EcommerceService', () => {
  let mockPrisma: MockPrismaEcommerceClient;
  let service: EcommerceService;

  beforeEach(() => {
    mockPrisma = {
      product: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        findFirst: vi.fn(),
      },
      purchase: {
        findMany: vi.fn(),
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      customOrder: {
        findMany: vi.fn(),
        create: vi.fn(),
      },
      systemShowcase: {
        findMany: vi.fn(),
      },
      notificationLog: {
        create: vi.fn().mockResolvedValue({ id: 'notif-1' }),
      },
    };

    service = new EcommerceService(mockPrisma as unknown as PrismaService);
  });

  it('retrieves products ordered by creation date', async () => {
    const now = new Date('2026-10-23T12:00:00Z');
    mockPrisma.product.findMany.mockResolvedValue([
      {
        id: 'prod-1',
        slug: 'quantum-ui-kit',
        title: 'Quantum UI Kit',
        type: 'UI_KIT',
        priceUsd: 149.0,
        description: 'OKLCH vector-accelerated component library',
        tier: 'TIER 01 / INTERFACE ENGINEERING',
        badge: 'FIG + TSX',
        version: '1.0.0',
        fileSize: '12 MB',
        componentCount: 30,
        features: ['Token engine'],
        artifactKey: 'quantum-ui-kit.zip',
        isActive: true,
        createdAt: now,
      },
    ]);

    const products = await service.getProducts();
    expect(products).toHaveLength(1);
    expect(products[0]?.id).toBe('prod-1');
    expect(products[0]?.type).toBe(GqlProductType.UI_KIT);
    expect(products[0]?.priceUsd).toBe(149.0);
  });

  it('retrieves user purchases with associated product details', async () => {
    const now = new Date('2026-10-23T12:00:00Z');
    mockPrisma.purchase.findMany.mockResolvedValue([
      {
        id: 'pur-1',
        userId: 'user-uuid-1',
        productId: 'prod-1',
        amountUsd: 149.0,
        status: 'PAID',
        downloadUrl: 'https://cdn.induktr.studio/artifacts/quantum-ui-kit.zip',
        createdAt: now,
        product: {
          id: 'prod-1',
          slug: 'quantum-ui-kit',
          title: 'Quantum UI Kit',
          type: 'UI_KIT',
          priceUsd: 149.0,
          description: 'OKLCH vector-accelerated component library',
          tier: 'TIER 01 / INTERFACE ENGINEERING',
          badge: 'FIG + TSX',
          version: '1.0.0',
          fileSize: '12 MB',
          componentCount: 30,
          features: ['Token engine'],
          artifactKey: 'quantum-ui-kit.zip',
          isActive: true,
          createdAt: now,
        },
      },
    ]);

    const purchases = await service.getUserPurchases('user-uuid-1');
    expect(purchases).toHaveLength(1);
    expect(purchases[0]?.id).toBe('pur-1');
    expect(purchases[0]?.status).toBe(GqlOrderStatus.PAID);
    expect(purchases[0]?.product?.slug).toBe('quantum-ui-kit');
  });

  it('creates custom order with default milestones structure and CSPRNG order number', async () => {
    const now = new Date('2026-10-23T12:00:00Z');
    mockPrisma.customOrder.create.mockResolvedValue({
      id: 'order-1',
      orderNumber: 'IND-MOCK',
      userId: 'user-uuid-1',
      title: 'High Load Exchange MVP',
      budgetUsd: 12000,
      status: 'PENDING',
      milestones: [
        {
          id: 'm-1',
          orderId: 'order-1',
          step: 1,
          title: 'Intake & Architecture Specs',
          description: 'Intake and architecture specifications',
          status: 'IN_PROGRESS',
          completedAt: null,
          createdAt: now,
          updatedAt: now,
        },
      ],
      createdAt: now,
    });

    const order = await service.createCustomOrder('user-uuid-1', {
      title: 'High Load Exchange MVP',
      budgetUsd: 12000,
    });

    expect(order.id).toBe('order-1');
    expect(order.status).toBe(GqlOrderStatus.PENDING);
    expect(order.milestones).toHaveLength(1);
    expect(mockPrisma.customOrder.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'user-uuid-1',
          title: 'High Load Exchange MVP',
          budgetUsd: 12000,
          status: 'PENDING',
          orderNumber: expect.stringMatching(/^IND-[A-Z0-9]+-[A-Z0-9]{12}$/),
        }),
      }),
    );
  });

  it('initializes purchase with status PENDING and null downloadUrl (payment gating)', async () => {
    const now = new Date('2026-10-23T12:00:00Z');
    mockPrisma.product.findUnique.mockResolvedValue({
      id: 'prod-1',
      slug: 'quantum-ui-kit',
      title: 'Quantum UI Kit',
      type: 'UI_KIT',
      priceUsd: 149.0,
      description: 'Test product',
      tier: 'CORE',
      badge: 'STANDARD',
      version: '1.0.0',
      fileSize: '10MB',
      componentCount: 20,
      features: ['feature1'],
      artifactKey: 'prod-1.zip',
      isActive: true,
      createdAt: now,
    });

    mockPrisma.purchase.create.mockResolvedValue({
      id: 'pur-pending-1',
      userId: 'user-uuid-1',
      productId: 'prod-1',
      amountUsd: 149.0,
      status: 'PENDING',
      downloadUrl: null,
      createdAt: now,
    });

    const purchase = await service.initPurchase('user-uuid-1', 'prod-1');
    expect(purchase.id).toBe('pur-pending-1');
    expect(purchase.status).toBe('PENDING');
    expect(purchase.downloadUrl).toBeNull();
    expect(mockPrisma.purchase.create).toHaveBeenCalledWith({
      data: {
        userId: 'user-uuid-1',
        productId: 'prod-1',
        amountUsd: 149.0,
        status: 'PENDING',
        downloadUrl: null,
      },
      include: { product: true },
    });
  });

  it('generates digital download URL for paid purchases with HMAC signature', async () => {
    process.env.DOWNLOAD_SIGNING_SECRET = 'test_download_signing_secret_v2';
    mockPrisma.purchase.findFirst.mockResolvedValue({
      id: 'pur-1',
      userId: 'user-uuid-1',
      status: 'PAID',
      product: { slug: 'quantum-ui-kit' },
    });

    const url = await service.generateDigitalDownloadUrl('pur-1', 'user-uuid-1');
    expect(url).toContain('https://cdn.induktr.studio/artifacts/quantum-ui-kit.zip?token=');
    const tokenPart = url.split('token=')[1];
    expect(tokenPart).toBeDefined();
    const [payloadB64, signature] = (tokenPart ?? '').split('.');
    expect(payloadB64).toBeDefined();
    expect(signature).toBeDefined();
    expect(signature?.length).toBeGreaterThan(10);
  });

  it('throws ConfigurationError when DOWNLOAD_SIGNING_SECRET is missing', async () => {
    const original = process.env.DOWNLOAD_SIGNING_SECRET;
    delete process.env.DOWNLOAD_SIGNING_SECRET;
    mockPrisma.purchase.findFirst.mockResolvedValue({
      id: 'pur-1',
      userId: 'user-uuid-1',
      status: 'PAID',
      product: { slug: 'quantum-ui-kit' },
    });

    await expect(service.generateDigitalDownloadUrl('pur-1', 'user-uuid-1')).rejects.toThrow(
      'ConfigurationError: DOWNLOAD_SIGNING_SECRET is required',
    );

    process.env.DOWNLOAD_SIGNING_SECRET = original;
  });

  it('retrieves active system showcases sorted by sortOrder', async () => {
    const now = new Date('2026-10-23T12:00:00Z');
    mockPrisma.systemShowcase.findMany.mockResolvedValue([
      {
        id: 'sc-1',
        slug: 'autonomous-ai-swarm',
        number: '001',
        category: 'AGENTIC INFRASTRUCTURE',
        title: 'Autonomous AI Swarm',
        tagline: 'Complexity. Orchestrated.',
        description: 'A coordinated agent network',
        topology: { nodes: 4 },
        metrics: { fps: 60 },
        recentLog: '[14:32:08] task.complete',
        sortOrder: 1,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const showcases = await service.getSystemShowcases();
    expect(showcases).toHaveLength(1);
    expect(showcases[0]?.slug).toBe('autonomous-ai-swarm');
    expect(showcases[0]?.number).toBe('001');
    expect(showcases[0]?.topology).toBe(JSON.stringify({ nodes: 4 }));
  });

  describe('Payment Confirmation & Webhook Gateway (Anti-Fragile Monetization)', () => {
    const testSecret = 'test_payment_gateway_secret_key_123';
    const now = new Date('2026-10-23T12:00:00Z');

    const sampleProduct = {
      id: 'prod-ui-kit',
      slug: 'quantum-ui-kit',
      title: 'Quantum UI Kit',
      type: 'UI_KIT',
      priceUsd: 149.0,
      description: 'Production UI kit',
      tier: 'TIER 01',
      badge: 'PRO',
      version: '1.0.0',
      fileSize: '12 MB',
      componentCount: 30,
      features: ['tokens'],
      artifactKey: 'quantum-ui-kit.zip',
      isActive: true,
      createdAt: now,
    };

    const samplePendingPurchase = {
      id: 'pur-pending-123',
      userId: 'user-vip-1',
      productId: 'prod-ui-kit',
      amountUsd: 149.0,
      status: 'PENDING',
      downloadUrl: null,
      createdAt: now,
      product: sampleProduct,
    };

    beforeEach(() => {
      process.env.PAYMENT_WEBHOOK_SECRET = testSecret;
      process.env.DOWNLOAD_SIGNING_SECRET = testSecret;
    });

    it('confirms PENDING purchase to PAID with valid cryptographic gateway signature and generates signed download URL', async () => {
      mockPrisma.purchase.findUnique.mockResolvedValue(samplePendingPurchase);

      const txId = 'tx_stripe_999888777';
      const payload = `pur-pending-123:${txId}:149`;
      const signature = createHmac('sha256', testSecret).update(payload).digest('hex');

      mockPrisma.purchase.update.mockResolvedValue({
        ...samplePendingPurchase,
        status: 'PAID',
        downloadUrl: 'https://cdn.induktr.studio/artifacts/quantum-ui-kit.zip?token=simulated_token',
      });

      const confirmed = await service.confirmPurchasePayment({
        purchaseId: 'pur-pending-123',
        transactionId: txId,
        provider: GqlPaymentProvider.STRIPE,
        signature,
        amountPaidUsd: 149.0,
      });

      expect(confirmed.id).toBe('pur-pending-123');
      expect(confirmed.status).toBe(GqlOrderStatus.PAID);
      expect(confirmed.downloadUrl).toBeDefined();
      expect(confirmed.downloadUrl).toContain('https://cdn.induktr.studio/artifacts/quantum-ui-kit.zip?token=');
      expect(mockPrisma.purchase.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'pur-pending-123', status: 'PENDING' },
          data: expect.objectContaining({
            status: 'PAID',
            downloadUrl: expect.stringContaining('https://cdn.induktr.studio/artifacts/quantum-ui-kit.zip?token='),
          }),
        }),
      );
      // Ensure transactional audit record is written
      expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            channel: 'PAYMENT_GATEWAY',
            recipient: 'user-vip-1',
            delivered: true,
          }),
        }),
      );
    });

    it('idempotently returns already PAID purchase without re-verifying or erroring', async () => {
      const alreadyPaidPurchase = {
        ...samplePendingPurchase,
        status: 'PAID',
        downloadUrl: 'https://cdn.induktr.studio/artifacts/quantum-ui-kit.zip?token=existing_token',
      };
      mockPrisma.purchase.findUnique.mockResolvedValue(alreadyPaidPurchase);

      const confirmed = await service.confirmPurchasePayment({
        purchaseId: 'pur-pending-123',
        transactionId: 'tx_replay_123',
        provider: 'STRIPE',
        signature: 'any_signature',
      });

      expect(confirmed.id).toBe('pur-pending-123');
      expect(confirmed.status).toBe(GqlOrderStatus.PAID);
      expect(confirmed.downloadUrl).toBe('https://cdn.induktr.studio/artifacts/quantum-ui-kit.zip?token=existing_token');
      // Should not re-run database update
      expect(mockPrisma.purchase.update).not.toHaveBeenCalled();
    });

    it('rejects underpayment tampering when amountPaidUsd is less than purchase amount', async () => {
      mockPrisma.purchase.findUnique.mockResolvedValue(samplePendingPurchase);

      await expect(
        service.confirmPurchasePayment({
          purchaseId: 'pur-pending-123',
          transactionId: 'tx_tamper_1',
          provider: 'STRIPE',
          signature: 'dummy_sig',
          amountPaidUsd: 10.0, // Tampered price: $10 instead of $149
        }),
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrisma.purchase.update).not.toHaveBeenCalled();
    });

    it('rejects invalid gateway signatures with UnauthorizedException', async () => {
      mockPrisma.purchase.findUnique.mockResolvedValue(samplePendingPurchase);

      await expect(
        service.confirmPurchasePayment({
          purchaseId: 'pur-pending-123',
          transactionId: 'tx_forged_1',
          provider: 'STRIPE',
          signature: 'forged_deadbeef_signature_0000000000000000000000000000000000000000',
          amountPaidUsd: 149.0,
        }),
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrisma.purchase.update).not.toHaveBeenCalled();
    });

    it('recovers atomically via P2025 when two webhooks race to confirm the same PENDING purchase', async () => {
      const txId = 'tx_concurrent_1';
      const payload = `pur-pending-123:${txId}:149`;
      const signature = createHmac('sha256', testSecret).update(payload).digest('hex');

      const paidWinnerRecord = {
        ...samplePendingPurchase,
        status: 'PAID',
        downloadUrl: 'https://cdn.induktr.studio/artifacts/quantum-ui-kit.zip?token=winner_tok',
      };

      mockPrisma.purchase.findUnique
        .mockResolvedValueOnce(samplePendingPurchase)
        .mockResolvedValueOnce(paidWinnerRecord);

      class MockP2025Error extends Error {
        code = 'P2025';
      }
      mockPrisma.purchase.update.mockRejectedValueOnce(new MockP2025Error());

      const recovered = await service.confirmPurchasePayment({
        purchaseId: 'pur-pending-123',
        transactionId: txId,
        provider: 'STRIPE',
        signature,
        amountPaidUsd: 149.0,
      });

      expect(recovered.status).toBe(GqlOrderStatus.PAID);
      expect(recovered.downloadUrl).toBe(paidWinnerRecord.downloadUrl);
      expect(mockPrisma.notificationLog.create).not.toHaveBeenCalled();
    });

    it('rejects payment confirmation on CANCELLED purchases', async () => {
      mockPrisma.purchase.findUnique.mockResolvedValue({
        ...samplePendingPurchase,
        status: 'CANCELLED',
      });

      await expect(
        service.confirmPurchasePayment({
          purchaseId: 'pur-pending-123',
          transactionId: 'tx_cancelled_1',
          provider: 'STRIPE',
          signature: 'any',
        }),
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrisma.purchase.update).not.toHaveBeenCalled();
    });

    it('rejects cross-purchase payload replay when custom payload does not bind purchaseId and transactionId', async () => {
      mockPrisma.purchase.findUnique.mockResolvedValue(samplePendingPurchase);
      const foreignPayload = 'pur-cheap-1:tx_other:1';
      const validSigForForeign = createHmac('sha256', testSecret).update(foreignPayload).digest('hex');

      await expect(
        service.confirmPurchasePayment({
          purchaseId: 'pur-pending-123',
          transactionId: 'tx_replay_attempt',
          provider: 'STRIPE',
          payload: foreignPayload,
          signature: validSigForForeign,
        }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('fails closed when payment webhook signing secrets are completely unconfigured', async () => {
      const prevWebhook = process.env.PAYMENT_WEBHOOK_SECRET;
      const prevStripe = process.env.STRIPE_WEBHOOK_SECRET;
      const prevDownload = process.env.DOWNLOAD_SIGNING_SECRET;
      delete process.env.PAYMENT_WEBHOOK_SECRET;
      delete process.env.STRIPE_WEBHOOK_SECRET;
      delete process.env.DOWNLOAD_SIGNING_SECRET;

      try {
        mockPrisma.purchase.findUnique.mockResolvedValue(samplePendingPurchase);

        await expect(
          service.confirmPurchasePayment({
            purchaseId: 'pur-pending-123',
            transactionId: 'tx_no_secret',
            provider: 'STRIPE',
            signature: '0'.repeat(64),
          }),
        ).rejects.toThrow(UnauthorizedException);
      } finally {
        process.env.PAYMENT_WEBHOOK_SECRET = prevWebhook;
        process.env.STRIPE_WEBHOOK_SECRET = prevStripe;
        process.env.DOWNLOAD_SIGNING_SECRET = prevDownload;
      }
    });
  });

  describe('Direct Stripe Product Checkout (zero wallet interaction)', () => {
    const sampleProduct = {
      id: '4a9b2c3d-6666-4aaa-bbbb-000000000006',
      slug: 'sovereign-saas-platform',
      title: 'Sovereign SaaS Starter Platform',
      type: 'APP_TEMPLATE',
      priceUsd: 249.0,
      description: 'Turnkey SaaS platform',
      tier: 'TIER 01',
      badge: 'REPO + DEPLOY',
      version: 'v2.4',
      fileSize: '48.2 MB',
      componentCount: 52,
      features: ['Bun', 'Prisma'],
      artifactKey: 'sovereign-saas-platform.zip',
      isActive: true,
      stripeProductId: 'prod_VmQw0XsF2FV2dQ',
      stripePriceId: 'price_1Uks56AR44Rp25io0VbEcxBY',
      createdAt: new Date('2026-12-08T20:00:00Z'),
    };

    const sampleDirectPending = {
      id: 'pur-direct-001',
      userId: 'user-direct-1',
      productId: sampleProduct.id,
      amountUsd: 249.0,
      status: 'PENDING',
      downloadUrl: null,
      createdAt: new Date('2026-12-08T20:05:00Z'),
      product: sampleProduct,
    };

    it('creates a PENDING purchase and Stripe Checkout session for an active product', async () => {
      const mockStripeService = {
        createDirectProductCheckoutSession: vi.fn().mockResolvedValue({
          id: 'cs_test_direct_001',
          url: 'https://checkout.stripe.com/c/pay/cs_test_direct_001',
          paymentStatus: 'unpaid',
          status: 'open',
          amountTotal: 24900,
          currency: 'usd',
          paymentIntentId: null,
          metadata: {
            flow: 'DIRECT_PURCHASE',
            purchaseId: 'pur-direct-001',
          },
        }),
        retrieveCheckoutSession: vi.fn(),
      } as unknown as StripeService;

      const directService = new EcommerceService(
        mockPrisma as unknown as PrismaService,
        mockStripeService,
      );

      mockPrisma.product.findFirst.mockResolvedValue(sampleProduct);
      mockPrisma.purchase.create.mockResolvedValue(sampleDirectPending);

      const result = await directService.createDirectStripeCheckout('user-direct-1', {
        productId: 'sovereign-saas-platform',
        idempotencyKey: 'direct-idem-12345678',
      });

      expect(result).toEqual({
        purchaseId: 'pur-direct-001',
        sessionId: 'cs_test_direct_001',
        checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_direct_001',
        amountCents: 24900,
        currency: 'USD',
        status: 'PENDING',
      });
      expect(mockStripeService.createDirectProductCheckoutSession).toHaveBeenCalledWith(
        expect.objectContaining({
          productId: sampleProduct.id,
          stripePriceId: 'price_1Uks56AR44Rp25io0VbEcxBY',
          priceCents: 24900,
          userId: 'user-direct-1',
          purchaseId: 'pur-direct-001',
        }),
      );
    });

    it('confirms direct Stripe purchase, issues signed downloadUrl, and logs STRIPE_DIRECT_PURCHASE', async () => {
      process.env.DOWNLOAD_SIGNING_SECRET = 'test-direct-signing-secret';
      mockPrisma.purchase.findUnique.mockResolvedValue(sampleDirectPending);
      mockPrisma.purchase.update.mockImplementation(
        async ({
          data,
        }: {
          data: {
            downloadUrl: string;
            stripeSessionId?: string | null;
            stripePaymentIntentId?: string | null;
          };
        }) => ({
          ...sampleDirectPending,
          status: 'PAID',
          downloadUrl: data.downloadUrl,
          stripeSessionId: data.stripeSessionId ?? null,
          stripePaymentIntentId: data.stripePaymentIntentId ?? null,
        }),
      );

      const result = await service.confirmDirectStripePurchase({
        purchaseId: 'pur-direct-001',
        stripeSessionId: 'cs_test_direct_001',
        stripePaymentIntentId: 'pi_test_direct_001',
        amountTotalCents: 24900,
        currency: 'usd',
        userId: 'user-direct-1',
      });

      expect(result.status).toBe('PAID');
      expect(result.stripeSessionId).toBe('cs_test_direct_001');
      expect(result.stripePaymentIntentId).toBe('pi_test_direct_001');
      expect(result.downloadUrl).toContain('https://cdn.induktr.studio/artifacts/sovereign-saas-platform.zip?token=');
      expect(mockPrisma.purchase.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'PAID',
            stripeSessionId: 'cs_test_direct_001',
            stripePaymentIntentId: 'pi_test_direct_001',
          }),
        }),
      );
      expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            channel: 'STRIPE_DIRECT_PURCHASE',
            recipient: 'user-direct-1',
          }),
        }),
      );
    });

    it('rejects underpayment and user-hijack on confirmDirectStripePurchase', async () => {
      mockPrisma.purchase.findUnique.mockResolvedValue(sampleDirectPending);

      await expect(
        service.confirmDirectStripePurchase({
          purchaseId: 'pur-direct-001',
          stripeSessionId: 'cs_test_underpaid',
          amountTotalCents: 100,
          currency: 'usd',
          userId: 'user-direct-1',
        }),
      ).rejects.toThrow(UnauthorizedException);

      await expect(
        service.confirmDirectStripePurchase({
          purchaseId: 'pur-direct-001',
          stripeSessionId: 'cs_test_hijack',
          amountTotalCents: 24900,
          currency: 'usd',
          userId: 'attacker-user-999',
        }),
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrisma.purchase.update).not.toHaveBeenCalled();
    });

    it('recovers gracefully from P2025 race condition in confirmDirectStripePurchase', async () => {
      process.env.DOWNLOAD_SIGNING_SECRET = 'test-direct-signing-secret';
      const paidPurchase = {
        ...sampleDirectPending,
        status: 'PAID',
        downloadUrl: 'https://cdn.induktr.studio/artifacts/sovereign-saas-platform.zip?token=race_winner',
      };
      mockPrisma.purchase.findUnique
        .mockResolvedValueOnce(sampleDirectPending)
        .mockResolvedValueOnce(paidPurchase);
      mockPrisma.purchase.update.mockRejectedValue({ code: 'P2025' });

      const result = await service.confirmDirectStripePurchase({
        purchaseId: 'pur-direct-001',
        stripeSessionId: 'cs_test_race',
        amountTotalCents: 24900,
        currency: 'usd',
        userId: 'user-direct-1',
      });

      expect(result.status).toBe('PAID');
      expect(result.downloadUrl).toBe(paidPurchase.downloadUrl);
    });

    it('syncs direct Stripe purchase on return URL verification', async () => {
      process.env.DOWNLOAD_SIGNING_SECRET = 'test-direct-signing-secret';
      const mockStripeService = {
        createDirectProductCheckoutSession: vi.fn(),
        retrieveCheckoutSession: vi.fn().mockResolvedValue({
          id: 'cs_test_direct_sync',
          url: '',
          paymentStatus: 'paid',
          status: 'complete',
          amountTotal: 24900,
          currency: 'usd',
          paymentIntentId: 'pi_test_direct_sync',
          metadata: {
            flow: 'DIRECT_PURCHASE',
            purchaseId: 'pur-direct-001',
            userId: 'user-direct-1',
          },
        }),
      } as unknown as StripeService;

      const directService = new EcommerceService(
        mockPrisma as unknown as PrismaService,
        mockStripeService,
      );

      mockPrisma.purchase.findUnique.mockResolvedValue(sampleDirectPending);
      mockPrisma.purchase.update.mockImplementation(
        async ({
          data,
        }: {
          data: {
            downloadUrl: string;
            stripeSessionId?: string | null;
            stripePaymentIntentId?: string | null;
          };
        }) => ({
          ...sampleDirectPending,
          status: 'PAID',
          downloadUrl: data.downloadUrl,
          stripeSessionId: data.stripeSessionId ?? null,
          stripePaymentIntentId: data.stripePaymentIntentId ?? null,
        }),
      );

      const result = await directService.syncDirectStripePurchase(
        'user-direct-1',
        'cs_test_direct_sync',
        'pur-direct-001',
      );

      expect(result.status).toBe('PAID');
      expect(result.stripeSessionId).toBe('cs_test_direct_sync');
      expect(result.stripePaymentIntentId).toBe('pi_test_direct_sync');
      expect(mockStripeService.retrieveCheckoutSession).toHaveBeenCalledWith('cs_test_direct_sync');
    });

    it('syncs direct Stripe purchase without explicit purchaseId by resolving from session.metadata.purchaseId', async () => {
      process.env.DOWNLOAD_SIGNING_SECRET = 'test-direct-signing-secret';
      const mockStripeService = {
        createDirectProductCheckoutSession: vi.fn(),
        retrieveCheckoutSession: vi.fn().mockResolvedValue({
          id: 'cs_test_direct_sync_meta',
          url: '',
          paymentStatus: 'paid',
          status: 'complete',
          amountTotal: 24900,
          currency: 'usd',
          paymentIntentId: 'pi_test_direct_sync_meta',
          metadata: {
            flow: 'DIRECT_PURCHASE',
            purchaseId: 'pur-direct-001',
            userId: 'user-direct-1',
          },
        }),
      } as unknown as StripeService;

      const directService = new EcommerceService(
        mockPrisma as unknown as PrismaService,
        mockStripeService,
      );

      mockPrisma.purchase.findUnique.mockResolvedValue(sampleDirectPending);
      mockPrisma.purchase.update.mockImplementation(
        async ({
          data,
        }: {
          data: {
            downloadUrl: string;
            stripeSessionId?: string | null;
            stripePaymentIntentId?: string | null;
          };
        }) => ({
          ...sampleDirectPending,
          status: 'PAID',
          downloadUrl: data.downloadUrl,
          stripeSessionId: data.stripeSessionId ?? null,
          stripePaymentIntentId: data.stripePaymentIntentId ?? null,
        }),
      );

      const result = await directService.syncDirectStripePurchase(
        'user-direct-1',
        'cs_test_direct_sync_meta',
      );

      expect(result.status).toBe('PAID');
      expect(result.id).toBe('pur-direct-001');
      expect(result.stripeSessionId).toBe('cs_test_direct_sync_meta');
      expect(result.stripePaymentIntentId).toBe('pi_test_direct_sync_meta');
      expect(mockStripeService.retrieveCheckoutSession).toHaveBeenCalledWith('cs_test_direct_sync_meta');
    });

    it('rejects syncDirectStripePurchase when purchaseId is missing from both args and session metadata', async () => {
      const mockStripeService = {
        retrieveCheckoutSession: vi.fn().mockResolvedValue({
          id: 'cs_test_missing_pid',
          url: '',
          paymentStatus: 'paid',
          status: 'complete',
          amountTotal: 24900,
          currency: 'usd',
          paymentIntentId: 'pi_test_missing_pid',
          metadata: {
            flow: 'DIRECT_PURCHASE',
            userId: 'user-direct-1',
          },
        }),
      } as unknown as StripeService;

      const directService = new EcommerceService(
        mockPrisma as unknown as PrismaService,
        mockStripeService,
      );

      await expect(
        directService.syncDirectStripePurchase('user-direct-1', 'cs_test_missing_pid'),
      ).rejects.toThrow(UnauthorizedException);
    });
  });
});
