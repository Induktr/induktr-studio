import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import type Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import type { EcommerceService } from '../ecommerce/ecommerce.service';
import { StripeWebhookController } from './stripe-webhook.controller';
import { StripeService } from './stripe.service';
import type { WalletService } from './wallet.service';

interface MockConfigMap {
  [key: string]: string | undefined;
}

function createMockConfigService(env: MockConfigMap): ConfigService {
  return {
    get: vi.fn((key: string) => env[key]),
  } as unknown as ConfigService;
}

describe('StripeService', () => {
  let mockPrisma: {
    notificationLog: {
      create: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    mockPrisma = {
      notificationLog: {
        create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
      },
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function signStripePayload(secret: string, timestamp: number, payload: string): string {
    const digest = createHmac('sha256', secret)
      .update(`${timestamp}.${payload}`)
      .digest('hex');
    return `t=${timestamp},v1=${digest}`;
  }

  it('verifies valid Stripe v1 webhook signature within 300s window', async () => {
    const secret = 'whsec_test_induktr_secret_123';
    const service = new StripeService(
      createMockConfigService({ STRIPE_WEBHOOK_SECRET: secret }),
      mockPrisma as unknown as PrismaService,
    );

    const payload = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' });
    const nowSec = Math.floor(Date.now() / 1000);
    const header = signStripePayload(secret, nowSec - 120, payload);

    await expect(service.verifyWebhookSignature(Buffer.from(payload), header)).resolves.toBe(true);
    expect(mockPrisma.notificationLog.create).not.toHaveBeenCalled();
  });

  it('accepts signature when multiple v1 entries exist and one matches', async () => {
    const secret = 'whsec_test_multi_v1';
    const service = new StripeService(
      createMockConfigService({ STRIPE_WEBHOOK_SECRET: secret }),
      mockPrisma as unknown as PrismaService,
    );

    const payload = '{"id":"evt_multi"}';
    const nowSec = Math.floor(Date.now() / 1000);
    const validHex = createHmac('sha256', secret).update(`${nowSec}.${payload}`).digest('hex');
    const badHex = '0'.repeat(64);
    const header = `t=${nowSec},v1=${badHex},v1=${validHex}`;

    await expect(service.verifyWebhookSignature(payload, header)).resolves.toBe(true);
  });

  it('rejects replayed Stripe webhook older than 300s and logs SECURITY_AUDIT', async () => {
    const secret = 'whsec_test_replay';
    const service = new StripeService(
      createMockConfigService({ STRIPE_WEBHOOK_SECRET: secret }),
      mockPrisma as unknown as PrismaService,
    );

    const payload = '{"id":"evt_old"}';
    const staleTs = Math.floor(Date.now() / 1000) - 301;
    const header = signStripePayload(secret, staleTs, payload);

    await expect(service.verifyWebhookSignature(payload, header)).resolves.toBe(false);
    expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          channel: 'SECURITY_AUDIT',
          errorMessage: expect.stringContaining('[SECURITY_AUDIT:STRIPE_REPLAY_DETECTED]'),
        }),
      }),
    );
  });

  it('rejects tampered webhook body and logs STRIPE_WEBHOOK_SIGNATURE_FAILURE', async () => {
    const secret = 'whsec_test_tamper';
    const service = new StripeService(
      createMockConfigService({ STRIPE_WEBHOOK_SECRET: secret }),
      mockPrisma as unknown as PrismaService,
    );

    const nowSec = Math.floor(Date.now() / 1000);
    const header = signStripePayload(secret, nowSec, '{"amount":1000}');

    await expect(service.verifyWebhookSignature('{"amount":999999}', header)).resolves.toBe(false);
    expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          channel: 'SECURITY_AUDIT',
          errorMessage: expect.stringContaining('[SECURITY_AUDIT:STRIPE_WEBHOOK_SIGNATURE_FAILURE]'),
        }),
      }),
    );
  });

  it('fails closed when STRIPE_WEBHOOK_SECRET is missing', async () => {
    const service = new StripeService(
      createMockConfigService({}),
      mockPrisma as unknown as PrismaService,
    );

    await expect(
      service.verifyWebhookSignature('{"id":"evt_1"}', `t=${Math.floor(Date.now() / 1000)},v1=${'a'.repeat(64)}`),
    ).resolves.toBe(false);
  });

  it('fails closed on createCheckoutSession when STRIPE_SECRET_KEY is missing in production', async () => {
    const service = new StripeService(
      createMockConfigService({ NODE_ENV: 'production' }),
      mockPrisma as unknown as PrismaService,
    );

    await expect(
      service.createCheckoutSession({
        amountCents: 10000,
        userId: 'user-1',
        walletId: 'wallet-1',
        walletTransactionId: 'tx-1',
      }),
    ).rejects.toThrow(
      new ServiceUnavailableException(
        'STRIPE_SECRET_KEY is not configured in apps/api/.env. Add sk_test_... or sk_live_... from Stripe Dashboard -> Developers -> API keys.',
      ),
    );
  });

  it('never allows silent sandbox mock in development even if ALLOW_MOCK_PAYMENT=true', async () => {
    const service = new StripeService(
      createMockConfigService({
        NODE_ENV: 'development',
        ALLOW_MOCK_PAYMENT: 'true',
      }),
      mockPrisma as unknown as PrismaService,
    );

    await expect(
      service.createCheckoutSession({
        amountCents: 23900,
        userId: 'user-1',
        walletId: 'wallet-1',
        walletTransactionId: 'tx-dev-1',
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    await expect(
      service.createDirectProductCheckoutSession({
        productId: 'prod-1',
        productTitle: 'Test Product',
        productSlug: 'test-product',
        productType: 'APP_TEMPLATE',
        priceCents: 23900,
        userId: 'user-1',
        purchaseId: 'pur-dev-1',
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    await expect(service.retrieveCheckoutSession('cs_test_sandbox_tx-dev-1')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('emits deterministic sandbox checkout URL in test mode when ALLOW_MOCK_PAYMENT=true', async () => {
    const service = new StripeService(
      createMockConfigService({
        NODE_ENV: 'test',
        ALLOW_MOCK_PAYMENT: 'true',
        FRONTEND_URL: 'http://localhost:5173',
      }),
      mockPrisma as unknown as PrismaService,
    );

    const session = await service.createCheckoutSession({
      amountCents: 10000,
      userId: 'user-1',
      walletId: 'wallet-1',
      walletTransactionId: 'tx-123',
    });

    expect(session.id).toBe('cs_test_sandbox_tx-123');
    expect(session.url).toContain('http://localhost:5173/?tab=client-hub&section=billing');
    expect(session.url).toContain('stripe_status=success');
    expect(session.url).toContain('session_id=cs_test_sandbox_tx-123');
  });

  it('calls official Stripe SDK checkout.sessions.create when STRIPE_SECRET_KEY is configured', async () => {
    const createMock = vi.fn().mockResolvedValue({
      id: 'cs_live_abc',
      url: 'https://checkout.stripe.com/c/pay/cs_live_abc',
      payment_status: 'unpaid',
      status: 'open',
      amount_total: 5000,
      currency: 'usd',
      payment_intent: 'pi_123',
      metadata: {
        userId: 'user-1',
        walletId: 'wallet-1',
        walletTransactionId: 'tx-1',
      },
    });

    const service = new StripeService(
      createMockConfigService({ STRIPE_SECRET_KEY: 'sk_test_induktr_123' }),
      mockPrisma as unknown as PrismaService,
    );
    const clientSpy = vi.spyOn(service, 'createStripeClient').mockReturnValue({
      checkout: { sessions: { create: createMock } },
    } as unknown as Stripe);

    const session = await service.createCheckoutSession({
      amountCents: 5000,
      userId: 'user-1',
      walletId: 'wallet-1',
      walletTransactionId: 'tx-1',
      idempotencyKey: 'idem-key-12345678',
    });

    expect(session.id).toBe('cs_live_abc');
    expect(session.url).toBe('https://checkout.stripe.com/c/pay/cs_live_abc');
    expect(clientSpy).toHaveBeenCalledWith('sk_test_induktr_123');
    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'payment',
        line_items: [
          {
            price_data: {
              currency: 'usd',
              unit_amount: 5000,
              product_data: { name: 'Induktr Studio Wallet Top-Up' },
            },
            quantity: 1,
          },
        ],
        metadata: {
          userId: 'user-1',
          walletId: 'wallet-1',
          walletTransactionId: 'tx-1',
        },
      }),
      { idempotencyKey: 'idem-key-12345678' },
    );
  });

  it('retrieves checkout session via official Stripe SDK with expanded payment_intent', async () => {
    const retrieveMock = vi.fn().mockResolvedValue({
      id: 'cs_test_retrieve_1',
      url: 'https://checkout.stripe.com/c/pay/cs_test_retrieve_1',
      payment_status: 'paid',
      status: 'complete',
      amount_total: 10000,
      currency: 'usd',
      payment_intent: { id: 'pi_expanded_999' },
      metadata: {
        walletTransactionId: 'wtx-999',
        userId: 'user-1',
      },
    });

    const service = new StripeService(
      createMockConfigService({ STRIPE_SECRET_KEY: 'sk_test_induktr_123' }),
      mockPrisma as unknown as PrismaService,
    );
    vi.spyOn(service, 'createStripeClient').mockReturnValue({
      checkout: { sessions: { retrieve: retrieveMock } },
    } as unknown as Stripe);

    const session = await service.retrieveCheckoutSession('cs_test_retrieve_1');

    expect(retrieveMock).toHaveBeenCalledWith('cs_test_retrieve_1', {
      expand: ['payment_intent'],
    });
    expect(session.id).toBe('cs_test_retrieve_1');
    expect(session.paymentIntentId).toBe('pi_expanded_999');
    expect(session.paymentStatus).toBe('paid');
  });

  it('creates direct product checkout session using stripePriceId when present and sets DIRECT_PURCHASE metadata', async () => {
    const createMock = vi.fn().mockResolvedValue({
      id: 'cs_test_direct_price_1',
      url: 'https://checkout.stripe.com/c/pay/cs_test_direct_price_1',
      payment_status: 'unpaid',
      status: 'open',
      amount_total: 24900,
      currency: 'usd',
      payment_intent: 'pi_direct_1',
      metadata: {
        flow: 'DIRECT_PURCHASE',
        purchaseId: 'pur-101',
        productId: 'prod-uuid-101',
        userId: 'user-1',
      },
    });

    const service = new StripeService(
      createMockConfigService({ STRIPE_SECRET_KEY: 'sk_test_induktr_123' }),
      mockPrisma as unknown as PrismaService,
    );
    vi.spyOn(service, 'createStripeClient').mockReturnValue({
      checkout: { sessions: { create: createMock } },
    } as unknown as Stripe);

    const session = await service.createDirectProductCheckoutSession({
      productId: 'prod-uuid-101',
      productTitle: 'Sovereign SaaS Starter Platform',
      productSlug: 'sovereign-saas-platform',
      productType: 'APP_TEMPLATE',
      priceCents: 24900,
      stripePriceId: 'price_1Uks56AR44Rp25io0VbEcxBY',
      userId: 'user-1',
      purchaseId: 'pur-101',
    });

    expect(session.id).toBe('cs_test_direct_price_1');
    expect(session.metadata.flow).toBe('DIRECT_PURCHASE');
    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        line_items: [{ price: 'price_1Uks56AR44Rp25io0VbEcxBY', quantity: 1 }],
        metadata: expect.objectContaining({
          flow: 'DIRECT_PURCHASE',
          purchaseId: 'pur-101',
        }),
      }),
      undefined,
    );
  });

  it('creates direct product checkout session using dynamic price_data when stripePriceId is absent', async () => {
    const createMock = vi.fn().mockResolvedValue({
      id: 'cs_test_direct_dyn_1',
      url: 'https://checkout.stripe.com/c/pay/cs_test_direct_dyn_1',
      payment_status: 'unpaid',
      status: 'open',
      amount_total: 3900,
      currency: 'usd',
      metadata: {
        flow: 'DIRECT_PURCHASE',
        purchaseId: 'pur-102',
        productId: 'prod-uuid-102',
        userId: 'user-1',
      },
    });

    const service = new StripeService(
      createMockConfigService({ STRIPE_SECRET_KEY: 'sk_test_induktr_123' }),
      mockPrisma as unknown as PrismaService,
    );
    vi.spyOn(service, 'createStripeClient').mockReturnValue({
      checkout: { sessions: { create: createMock } },
    } as unknown as Stripe);

    await service.createDirectProductCheckoutSession({
      productId: 'prod-uuid-102',
      productTitle: 'Induktr Architectural Dictionary',
      productSlug: 'architectural-dictionary',
      productType: 'DICTIONARY',
      priceCents: 3900,
      stripePriceId: null,
      userId: 'user-1',
      purchaseId: 'pur-102',
    });

    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        line_items: [
          {
            price_data: {
              currency: 'usd',
              unit_amount: 3900,
              product_data: { name: 'Induktr Architectural Dictionary' },
            },
            quantity: 1,
          },
        ],
      }),
      undefined,
    );
  });

  it('falls back to dynamic price_data when sk_live_ key receives a sandbox price_1Uks5 ID, and uses price for live price_1Uksx ID', async () => {
    const createMock = vi.fn().mockResolvedValue({
      id: 'cs_live_direct_guard',
      url: 'https://checkout.stripe.com/c/pay/cs_live_direct_guard',
      payment_status: 'unpaid',
      status: 'open',
      amount_total: 24900,
      currency: 'usd',
      metadata: {
        flow: 'DIRECT_PURCHASE',
        purchaseId: 'pur-live-1',
        productId: 'prod-uuid-101',
        userId: 'user-1',
      },
    });

    const service = new StripeService(
      createMockConfigService({ STRIPE_SECRET_KEY: 'sk_live_induktr_prod_123' }),
      mockPrisma as unknown as PrismaService,
    );
    vi.spyOn(service, 'createStripeClient').mockReturnValue({
      checkout: { sessions: { create: createMock } },
    } as unknown as Stripe);

    await service.createDirectProductCheckoutSession({
      productId: 'prod-uuid-101',
      productTitle: 'Sovereign SaaS Starter Platform',
      productSlug: 'sovereign-saas-platform',
      productType: 'APP_TEMPLATE',
      priceCents: 24900,
      stripePriceId: 'price_1Uks56AR44Rp25io0VbEcxBY',
      userId: 'user-1',
      purchaseId: 'pur-live-1',
    });

    expect(createMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        line_items: [
          {
            price_data: {
              currency: 'usd',
              unit_amount: 24900,
              product_data: { name: 'Sovereign SaaS Starter Platform' },
            },
            quantity: 1,
          },
        ],
      }),
      undefined,
    );

    await service.createDirectProductCheckoutSession({
      productId: 'prod-uuid-101',
      productTitle: 'Sovereign SaaS Starter Platform',
      productSlug: 'sovereign-saas-platform',
      productType: 'APP_TEMPLATE',
      priceCents: 24900,
      stripePriceId: 'price_1UksxNAO0QOuUrzTTmb94Twc',
      userId: 'user-1',
      purchaseId: 'pur-live-2',
    });

    expect(createMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        line_items: [{ price: 'price_1UksxNAO0QOuUrzTTmb94Twc', quantity: 1 }],
      }),
      undefined,
    );
  });

  it('routes StripeWebhookController DIRECT_PURCHASE events to EcommerceService without touching WalletService', async () => {
    const secret = 'whsec_test_routing';
    const stripeService = new StripeService(
      createMockConfigService({ STRIPE_WEBHOOK_SECRET: secret }),
      mockPrisma as unknown as PrismaService,
    );
    const walletService = {
      creditWalletFromStripeWebhook: vi.fn(),
      markStripeTopUpFailed: vi.fn(),
    } as unknown as WalletService;
    const ecommerceService = {
      confirmDirectStripePurchase: vi.fn().mockResolvedValue({ id: 'pur-direct-1', status: 'PAID' }),
    } as unknown as EcommerceService;

    const controller = new StripeWebhookController(stripeService, walletService, ecommerceService);

    const directPayload = JSON.stringify({
      id: 'evt_direct_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_direct_1',
          payment_intent: 'pi_direct_1',
          amount_total: 24900,
          currency: 'usd',
          payment_status: 'paid',
          metadata: {
            flow: 'DIRECT_PURCHASE',
            purchaseId: 'pur-direct-1',
            productId: 'prod-1',
            userId: 'user-1',
          },
        },
      },
    });
    const nowSec = Math.floor(Date.now() / 1000);
    const directSig = signStripePayload(secret, nowSec, directPayload);

    await expect(
      controller.handleWebhook({ rawBody: Buffer.from(directPayload) } as never, directSig),
    ).resolves.toEqual({ received: true });

    expect(ecommerceService.confirmDirectStripePurchase).toHaveBeenCalledWith({
      purchaseId: 'pur-direct-1',
      stripeSessionId: 'cs_direct_1',
      stripePaymentIntentId: 'pi_direct_1',
      amountTotalCents: 24900,
      currency: 'usd',
      userId: 'user-1',
    });
    expect(walletService.creditWalletFromStripeWebhook).not.toHaveBeenCalled();

    const walletPayload = JSON.stringify({
      id: 'evt_wallet_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_wallet_1',
          amount_total: 10000,
          currency: 'usd',
          payment_status: 'paid',
          payment_intent: 'pi_wallet_1',
          metadata: {
            walletTransactionId: 'wtx-1',
            userId: 'user-1',
          },
        },
      },
    });
    const walletSig = signStripePayload(secret, nowSec, walletPayload);

    await expect(
      controller.handleWebhook({ rawBody: Buffer.from(walletPayload) } as never, walletSig),
    ).resolves.toEqual({ received: true });

    expect(walletService.creditWalletFromStripeWebhook).toHaveBeenCalledWith({
      stripeSessionId: 'cs_wallet_1',
      stripePaymentIntentId: 'pi_wallet_1',
      amountTotalCents: 10000,
      currency: 'usd',
      walletTransactionId: 'wtx-1',
      expectedUserId: 'user-1',
    });
  });
});
