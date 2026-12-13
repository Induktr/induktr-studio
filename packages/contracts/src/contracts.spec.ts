import { describe, it, expect } from 'vitest';
import {
  CreateLeadSchema,
  LeadStatusSchema,
  ProductTypeSchema,
  ProductResponseSchema,
  ProductCategorySchema,
  ProductItemSchema,
  CaseStudyCategorySchema,
  CaseStudyItemSchema,
  AffineMatrixSchema,
  PaymentProviderSchema,
  ConfirmPaymentSchema,
  TelegramInitDataUserSchema,
  WalletTxTypeSchema,
  WalletTxStatusSchema,
  WalletTransactionResponseSchema,
  WalletSummarySchema,
  CreateStripeTopUpSchema,
  StripeCheckoutSessionResponseSchema,
  CreateDirectStripeCheckoutSchema,
  DirectStripeCheckoutResponseSchema,
  PurchaseWithWalletSchema,
  WalletPurchaseOutcomeSchema,
  PaymentSyncSnapshotSchema,
} from './index';

describe('Contracts Verification Suite (IPO-Protocol Validation)', () => {
  it('validates a correct Lead creation payload', () => {
    const validLead = {
      name: 'Alexander Tech',
      contact: '@alex_founder',
      budget: '$5,000 - $10,000',
      description: 'High-performance trading dashboard refactoring to 60 FPS',
      serviceType: 'FULL_CYCLE_ENGINEERING',
    };

    const result = CreateLeadSchema.safeParse(validLead);
    expect(result.success).toBe(true);
  });

  it('rejects an invalid Lead with insufficient characters', () => {
    const invalidLead = {
      name: 'A',
      contact: 'x',
      budget: '',
      description: 'short',
    };

    const result = CreateLeadSchema.safeParse(invalidLead);
    expect(result.success).toBe(false);
  });

  it('validates a correct Lead creation payload with uuid or lead slug idempotencyKey', () => {
    const validLeadWithSlug = {
      name: 'Alexander Tech',
      contact: '@alex_founder',
      budget: '$5,000 - $10,000',
      description: 'High-performance trading dashboard refactoring to 60 FPS',
      serviceType: 'FULL_CYCLE_ENGINEERING',
      idempotencyKey: 'lead-a1b2c3d4',
    };
    expect(CreateLeadSchema.safeParse(validLeadWithSlug).success).toBe(true);

    const validLeadWithUuid = {
      ...validLeadWithSlug,
      idempotencyKey: '123e4567-e89b-12d3-a456-426614174000',
    };
    expect(CreateLeadSchema.safeParse(validLeadWithUuid).success).toBe(true);

    const invalidLeadKey = {
      ...validLeadWithSlug,
      idempotencyKey: 'invalid-key-format',
    };
    expect(CreateLeadSchema.safeParse(invalidLeadKey).success).toBe(false);
  });

  it('validates product taxonomy', () => {
    expect(ProductTypeSchema.options).toEqual([
      'UI_KIT',
      'APP_TEMPLATE',
      'DICTIONARY',
      'CHEATSHEET_HIGH_LEVEL',
      'CHEATSHEET_LOW_LEVEL',
      'CONSULTATION_AUDIT',
    ]);
    expect(ProductTypeSchema.safeParse('APP_TEMPLATE').success).toBe(true);
    expect(ProductTypeSchema.safeParse('DICTIONARY').success).toBe(true);
    expect(ProductTypeSchema.safeParse('UNKNOWN_TYPE').success).toBe(false);
    expect(
      ProductResponseSchema.safeParse({
        id: '4a9b2c3d-7777-4aaa-bbbb-000000000007',
        slug: 'architectural-dictionary',
        title: 'Induktr Architectural Dictionary',
        type: 'DICTIONARY',
        priceUsd: 39,
        description: 'Engineering terminology & patterns dictionary',
        createdAt: '2026-12-08T20:00:00.000Z',
      }).success,
    ).toBe(true);
    expect(LeadStatusSchema.options).toContain('NEW');
  });

  it('validates ProductCategorySchema values and rejects invalid categories', () => {
    const validCategories = ['ALL', 'APPS_TEMPLATES', 'UI_KITS', 'CHEATSHEETS', 'SERVICES'] as const;
    for (const cat of validCategories) {
      expect(ProductCategorySchema.safeParse(cat).success).toBe(true);
    }
    expect(ProductCategorySchema.safeParse('INVALID_CATEGORY').success).toBe(false);
    expect(ProductCategorySchema.safeParse(123).success).toBe(false);
  });

  it('validates ProductItemSchema with complete and minimal payloads', () => {
    const fullProduct = {
      id: 'prod-001',
      slug: 'sovereign-saas',
      title: 'Sovereign SaaS Starter Platform',
      type: 'APPS_TEMPLATES',
      priceUsd: 249,
      description: 'Turnkey full-stack application',
      tier: 'TIER 01',
      badge: 'PROD READY',
      version: 'v2.4',
      fileSize: '48.2 MB',
      componentCount: 52,
      features: ['Bun', 'Tailwind v4'],
      category: 'APPS_TEMPLATES' as const,
    };
    expect(ProductItemSchema.safeParse(fullProduct).success).toBe(true);

    const minimalProduct = {
      id: 'prod-002',
      slug: 'minimal-product',
      title: 'Minimal Product',
      type: 'SERVICES',
      priceUsd: 199,
      description: 'Audit session',
    };
    expect(ProductItemSchema.safeParse(minimalProduct).success).toBe(true);

    const invalidProduct = {
      id: 'prod-003',
    };
    expect(ProductItemSchema.safeParse(invalidProduct).success).toBe(false);
  });

  it('validates CaseStudyCategorySchema values and rejects invalid categories', () => {
    const validCategories = ['ALL', 'PRODUCTION_CASES', 'STUDIO_LIFE', 'RD_LAB'] as const;
    for (const cat of validCategories) {
      expect(CaseStudyCategorySchema.safeParse(cat).success).toBe(true);
    }
    expect(CaseStudyCategorySchema.safeParse('UNKNOWN').success).toBe(false);
  });

  it('validates CaseStudyItemSchema with all required and optional fields', () => {
    const fullCaseStudy = {
      id: 'case-01',
      slug: 'fintech-hft-gateway',
      title: 'Fintech High-Frequency Gateway',
      category: 'PRODUCTION_CASES' as const,
      badge: 'ENTERPRISE DEPLOYED',
      tagline: 'Sub-4ms p99 order execution gateway',
      date: 'OCT 2026',
      readingTime: '4 MIN READ',
      metrics: [
        { label: 'THROUGHPUT', value: '82,000 RPS', accent: 'cyan' as const },
        { label: 'P99 LATENCY', value: '< 3.8ms', accent: 'green' as const },
      ],
      technologies: ['Rust', 'Bun Elysia', 'Tailwind v4'],
      image: 'https://images.unsplash.com/photo-1558494949-ef010cbdcc31',
      blueprintTitle: 'SYS-ARCH // Low-Latency Order Matching & IPC Topology',
      challenge: 'High-frequency order processing without TCP head-of-line blocking',
      architecture: ['Shared memory ring buffers', 'Microsecond clock sync'],
      impact: '82k RPS with sub-4ms p99 latency',
    };
    expect(CaseStudyItemSchema.safeParse(fullCaseStudy).success).toBe(true);

    const invalidCaseStudy = {
      id: 'case-02',
      title: 'Incomplete Case Study',
    };
    expect(CaseStudyItemSchema.safeParse(invalidCaseStudy).success).toBe(false);
  });

  it('validates AffineMatrixSchema tuple of 6 finite numbers and rejects invalid matrices', () => {
    const identityMatrix = [1, 0, 0, 1, 0, 0];
    expect(AffineMatrixSchema.safeParse(identityMatrix).success).toBe(true);

    const transformedMatrix = [1.5, 0.2, -0.2, 1.5, 250.75, -120.5];
    expect(AffineMatrixSchema.safeParse(transformedMatrix).success).toBe(true);

    // Rejects non-finite numbers (NaN, Infinity)
    expect(AffineMatrixSchema.safeParse([1, 0, 0, 1, NaN, 0]).success).toBe(false);
    expect(AffineMatrixSchema.safeParse([1, 0, 0, 1, Infinity, 0]).success).toBe(false);
    expect(AffineMatrixSchema.safeParse([1, 0, 0, 1, -Infinity, 0]).success).toBe(false);

    // Rejects invalid lengths (5 or 7 numbers)
    expect(AffineMatrixSchema.safeParse([1, 0, 0, 1, 0]).success).toBe(false);
    expect(AffineMatrixSchema.safeParse([1, 0, 0, 1, 0, 0, 0]).success).toBe(false);

    // Rejects non-number elements
    expect(AffineMatrixSchema.safeParse([1, 0, 0, 1, '0', 0]).success).toBe(false);
  });

  it('validates ConfirmPaymentSchema with finite amountPaidUsd and PaymentProviderSchema', () => {
    expect(PaymentProviderSchema.options).toEqual(['STRIPE', 'WALLET', 'TELEGRAM_STAR', 'CRYPTO', 'MOCK']);
    expect(PaymentProviderSchema.safeParse('WALLET').success).toBe(true);

    expect(
      ConfirmPaymentSchema.safeParse({
        purchaseId: 'pur-1',
        transactionId: 'tx-1',
        provider: 'WALLET',
        signature: 'sig-1',
        amountPaidUsd: 149,
      }).success,
    ).toBe(true);

    // Rejects non-finite and non-positive amounts
    expect(
      ConfirmPaymentSchema.safeParse({
        purchaseId: 'pur-1',
        transactionId: 'tx-1',
        signature: 'sig-1',
        amountPaidUsd: Infinity,
      }).success,
    ).toBe(false);
    expect(
      ConfirmPaymentSchema.safeParse({
        purchaseId: 'pur-1',
        transactionId: 'tx-1',
        signature: 'sig-1',
        amountPaidUsd: 0,
      }).success,
    ).toBe(false);
  });

  it('validates TelegramInitDataUserSchema rejecting non-positive or unsafe integer IDs', () => {
    expect(TelegramInitDataUserSchema.safeParse({ id: 123456, first_name: 'Nikita' }).success).toBe(true);
    expect(TelegramInitDataUserSchema.safeParse({ id: -1, first_name: 'Bad' }).success).toBe(false);
    expect(TelegramInitDataUserSchema.safeParse({ id: 0, first_name: 'Bad' }).success).toBe(false);
    expect(TelegramInitDataUserSchema.safeParse({ id: 1.5, first_name: 'Bad' }).success).toBe(false);
  });

  it('validates WalletTxTypeSchema and WalletTxStatusSchema enums', () => {
    expect(WalletTxTypeSchema.options).toEqual(['DEPOSIT', 'PURCHASE', 'REFUND']);
    expect(WalletTxStatusSchema.options).toEqual(['PENDING', 'COMPLETED', 'FAILED', 'CANCELLED']);
    expect(WalletTxTypeSchema.safeParse('CHARGEBACK').success).toBe(false);
    expect(WalletTxStatusSchema.safeParse('UNKNOWN').success).toBe(false);
  });

  it('validates WalletTransactionResponseSchema and WalletSummarySchema', () => {
    const validTx = {
      id: 'wtx-001',
      walletId: 'wal-001',
      type: 'DEPOSIT' as const,
      status: 'COMPLETED' as const,
      amountCents: 10000,
      balanceAfterCents: 10000,
      provider: 'STRIPE' as const,
      stripeSessionId: 'cs_test_a1b2c3d4',
      stripePaymentIntentId: 'pi_test_a1b2c3d4',
      idempotencyKey: 'topup-key-12345678',
      purchaseId: null,
      description: 'Stripe wallet top-up ($100.00)',
      createdAt: '2026-12-08T20:00:00.000Z',
    };
    expect(WalletTransactionResponseSchema.safeParse(validTx).success).toBe(true);

    // Rejects non-positive or float amountCents
    expect(WalletTransactionResponseSchema.safeParse({ ...validTx, amountCents: 0 }).success).toBe(false);
    expect(WalletTransactionResponseSchema.safeParse({ ...validTx, amountCents: -500 }).success).toBe(false);
    expect(WalletTransactionResponseSchema.safeParse({ ...validTx, amountCents: 12.5 }).success).toBe(false);

    const parsedSummary = WalletSummarySchema.parse({
      id: 'wal-001',
      userId: 'c3d79e60-9ff1-4a7b-a367-27b596dbcf41',
      balanceCents: 0,
      balanceUsd: 0,
      lifetimeDepositedCents: 0,
      lifetimeSpentCents: 0,
      updatedAt: '2026-12-08T20:00:00.000Z',
    });
    expect(parsedSummary.currency).toBe('USD');
    expect(parsedSummary.transactions).toEqual([]);

    const summaryWithTx = WalletSummarySchema.safeParse({
      ...parsedSummary,
      balanceCents: 10000,
      balanceUsd: 100,
      lifetimeDepositedCents: 10000,
      transactions: [validTx],
    });
    expect(summaryWithTx.success).toBe(true);

    expect(
      WalletSummarySchema.safeParse({ ...parsedSummary, balanceCents: -1 }).success,
    ).toBe(false);
  });

  it('validates CreateStripeTopUpSchema bounds, URLs, and idempotencyKey', () => {
    expect(
      CreateStripeTopUpSchema.safeParse({
        amountUsd: 5,
        successUrl: 'https://induktr.studio/hub?topup=success',
        cancelUrl: 'https://induktr.studio/hub?topup=cancel',
        idempotencyKey: 'stripe-topup-12345678',
      }).success,
    ).toBe(true);

    expect(CreateStripeTopUpSchema.safeParse({ amountUsd: 10000 }).success).toBe(true);
    expect(CreateStripeTopUpSchema.safeParse({ amountUsd: 4.99 }).success).toBe(false);
    expect(CreateStripeTopUpSchema.safeParse({ amountUsd: 10000.01 }).success).toBe(false);
    expect(CreateStripeTopUpSchema.safeParse({ amountUsd: Infinity }).success).toBe(false);
    expect(CreateStripeTopUpSchema.safeParse({ amountUsd: NaN }).success).toBe(false);
    expect(
      CreateStripeTopUpSchema.safeParse({ amountUsd: 50, successUrl: 'not-a-url' }).success,
    ).toBe(false);
    expect(
      CreateStripeTopUpSchema.safeParse({ amountUsd: 50, idempotencyKey: 'short' }).success,
    ).toBe(false);
  });

  it('validates StripeCheckoutSessionResponseSchema, PurchaseWithWalletSchema, and WalletPurchaseOutcomeSchema', () => {
    const validSession = {
      sessionId: 'cs_test_session_01',
      checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_session_01',
      amountCents: 5000,
      currency: 'USD',
      transactionId: 'wtx-pending-01',
      status: 'PENDING' as const,
    };
    expect(StripeCheckoutSessionResponseSchema.safeParse(validSession).success).toBe(true);
    expect(
      StripeCheckoutSessionResponseSchema.safeParse({ ...validSession, amountCents: 0 }).success,
    ).toBe(false);

    expect(
      PurchaseWithWalletSchema.safeParse({
        productId: '4a9b2c3d-7777-4aaa-bbbb-000000000007',
        idempotencyKey: 'wallet-buy-00000001',
      }).success,
    ).toBe(true);
    expect(PurchaseWithWalletSchema.safeParse({ productId: '' }).success).toBe(false);
    expect(
      PurchaseWithWalletSchema.safeParse({ productId: 'prod-1', idempotencyKey: 'abc' }).success,
    ).toBe(false);

    const validOutcome = {
      purchase: {
        id: 'pur-001',
        userId: 'c3d79e60-9ff1-4a7b-a367-27b596dbcf41',
        productId: '4a9b2c3d-7777-4aaa-bbbb-000000000007',
        amountUsd: 39,
        status: 'PAID' as const,
        downloadUrl: 'https://cdn.induktr.studio/artifacts/architectural-dictionary.zip?token=abc',
        createdAt: '2026-12-08T20:05:00.000Z',
      },
      wallet: {
        id: 'wal-001',
        userId: 'c3d79e60-9ff1-4a7b-a367-27b596dbcf41',
        balanceCents: 6100,
        balanceUsd: 61,
        lifetimeDepositedCents: 10000,
        lifetimeSpentCents: 3900,
        currency: 'USD',
        transactions: [],
        updatedAt: '2026-12-08T20:05:00.000Z',
      },
      transaction: {
        id: 'wtx-002',
        walletId: 'wal-001',
        type: 'PURCHASE' as const,
        status: 'COMPLETED' as const,
        amountCents: 3900,
        balanceAfterCents: 6100,
        provider: 'WALLET' as const,
        purchaseId: 'pur-001',
        description: 'Purchase: Induktr Architectural Dictionary',
        createdAt: '2026-12-08T20:05:00.000Z',
      },
    };
    expect(WalletPurchaseOutcomeSchema.safeParse(validOutcome).success).toBe(true);
    expect(
      WalletPurchaseOutcomeSchema.safeParse({ ...validOutcome, transaction: undefined }).success,
    ).toBe(false);
  });

  it('validates CreateDirectStripeCheckoutSchema, DirectStripeCheckoutResponseSchema, and optional Stripe product/price IDs', () => {
    expect(
      ProductResponseSchema.safeParse({
        id: '4a9b2c3d-6666-4aaa-bbbb-000000000006',
        slug: 'sovereign-saas-platform',
        title: 'Sovereign SaaS Starter Platform',
        type: 'APP_TEMPLATE',
        priceUsd: 249,
        description: 'Turnkey full-stack application',
        stripeProductId: 'prod_VmQw0XsF2FV2dQ',
        stripePriceId: 'price_1Uks56AR44Rp25io0VbEcxBY',
        createdAt: '2026-12-08T20:00:00.000Z',
      }).success,
    ).toBe(true);

    expect(
      ProductItemSchema.safeParse({
        id: '4a9b2c3d-6666-4aaa-bbbb-000000000006',
        slug: 'sovereign-saas-platform',
        title: 'Sovereign SaaS Starter Platform',
        type: 'APP_TEMPLATE',
        priceUsd: 249,
        description: 'Turnkey full-stack application',
        stripeProductId: null,
        stripePriceId: null,
      }).success,
    ).toBe(true);

    expect(
      CreateDirectStripeCheckoutSchema.safeParse({
        productId: 'sovereign-saas-platform',
        successUrl: 'https://induktr.studio/?stripe_status=success',
        cancelUrl: 'https://induktr.studio/?stripe_status=cancelled',
        idempotencyKey: 'direct-checkout-12345678',
      }).success,
    ).toBe(true);

    expect(CreateDirectStripeCheckoutSchema.safeParse({ productId: '' }).success).toBe(false);
    expect(
      CreateDirectStripeCheckoutSchema.safeParse({ productId: 'prod-1', successUrl: 'not-a-url' }).success,
    ).toBe(false);
    expect(
      CreateDirectStripeCheckoutSchema.safeParse({ productId: 'prod-1', idempotencyKey: 'short' }).success,
    ).toBe(false);

    const validDirectResponse = {
      purchaseId: 'pur-direct-01',
      sessionId: 'cs_test_direct_01',
      checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_direct_01',
      amountCents: 24900,
      currency: 'USD',
      status: 'PENDING' as const,
    };
    expect(DirectStripeCheckoutResponseSchema.safeParse(validDirectResponse).success).toBe(true);
    expect(
      DirectStripeCheckoutResponseSchema.safeParse({ ...validDirectResponse, amountCents: 0 }).success,
    ).toBe(false);
  });

  it('validates PaymentSyncSnapshotSchema for valid and invalid payloads', () => {
    const validSnapshot = {
      wallet: {
        id: 'wal-001',
        userId: 'c3d79e60-9ff1-4a7b-a367-27b596dbcf41',
        balanceCents: 6100,
        balanceUsd: 61,
        lifetimeDepositedCents: 10000,
        lifetimeSpentCents: 3900,
        currency: 'USD',
        transactions: [],
        updatedAt: '2026-12-08T20:05:00.000Z',
      },
      purchases: [
        {
          id: 'pur-001',
          userId: 'c3d79e60-9ff1-4a7b-a367-27b596dbcf41',
          productId: '4a9b2c3d-7777-4aaa-bbbb-000000000007',
          amountUsd: 39,
          status: 'PAID' as const,
          createdAt: '2026-12-08T20:05:00.000Z',
        },
      ],
      totalSettledSpendCents: 28800,
      stripeSettledDepositsCents: 10000,
      directStripeSpendCents: 24900,
      walletSpendCents: 3900,
      pendingStripeSessionsCount: 0,
      settledNowCount: 1,
      driftCents: -100,
      isSynced: true,
      reconciledAt: '2026-12-08T20:10:00.000Z',
      syncSource: 'STRIPE_RECONCILE',
    };

    expect(PaymentSyncSnapshotSchema.safeParse(validSnapshot).success).toBe(true);

    // Rejects negative nonnegative counters
    expect(
      PaymentSyncSnapshotSchema.safeParse({ ...validSnapshot, totalSettledSpendCents: -1 }).success,
    ).toBe(false);
    expect(
      PaymentSyncSnapshotSchema.safeParse({ ...validSnapshot, pendingStripeSessionsCount: -1 }).success,
    ).toBe(false);

    // Rejects non-integer driftCents or counts
    expect(
      PaymentSyncSnapshotSchema.safeParse({ ...validSnapshot, driftCents: 1.5 }).success,
    ).toBe(false);
    expect(
      PaymentSyncSnapshotSchema.safeParse({ ...validSnapshot, walletSpendCents: 12.5 }).success,
    ).toBe(false);

    // Rejects invalid nested wallet or missing required fields
    expect(
      PaymentSyncSnapshotSchema.safeParse({ ...validSnapshot, isSynced: 'yes' }).success,
    ).toBe(false);
    expect(
      PaymentSyncSnapshotSchema.safeParse({ ...validSnapshot, purchases: [{ id: 'bad' }] }).success,
    ).toBe(false);
  });
});
