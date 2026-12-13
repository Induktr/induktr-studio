import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { useMutation, useQuery } from 'urql';
import {
  CREATE_DIRECT_STRIPE_CHECKOUT_MUTATION,
  GET_MY_PURCHASES_QUERY,
  GET_PRODUCTS_QUERY,
  SYNC_DIRECT_STRIPE_PURCHASE_MUTATION,
} from '@/shared/api/operations';
import { StorefrontWidget } from './storefront-widget';

vi.mock('urql', async (importOriginal) => {
  const actual = await importOriginal<typeof import('urql')>();
  return {
    ...actual,
    useQuery: vi.fn(),
    useMutation: vi.fn(() => [{ fetching: false }, vi.fn()]),
  };
});

describe('StorefrontWidget Category Filters & Rich Fallbacks', () => {
  it('renders category filter tabs with dynamic counts and rich turnkey products', () => {
    vi.mocked(useQuery).mockReturnValue([
      {
        data: null,
        fetching: false,
        stale: false,
        hasNext: false,
      },
      vi.fn(),
    ] as unknown as ReturnType<typeof useQuery>);

    const html = renderToString(createElement(StorefrontWidget, {}));

    // Check Filter tabs & ARIA pressed state
    expect(html).toContain('<fieldset');
    expect(html).toContain('Product categories');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('ALL');
    expect(html).toContain('APPS &amp; SITES');
    expect(html).toContain('UI KITS');
    expect(html).toContain('CHEATSHEETS');
    expect(html).toContain('SERVICES');

    // Check Fallback Products (including Induktr Architectural Dictionary)
    expect(html).toContain('Sovereign SaaS Starter Platform');
    expect(html).toContain('High-Performance Headless Storefront');
    expect(html).toContain('Modular UI Kit v2.0');
    expect(html).toContain('Architecture Cheatsheets v1.4');
    expect(html).toContain('Induktr Architectural Dictionary');
    expect(html).toContain('Full-Cycle Architecture Audit &amp; Consultation');

    // Check Prepaid Store Credits HUD (zero-mock $0.00 empty fallback)
    expect(html).toContain('STUDIO CREDITS:');
    expect(html).toContain('$0.00');
    expect(html).toContain('Top Up Credits via Stripe');
    expect(html).toContain(
      'Non-transferable, non-withdrawable prepaid credits redeemable solely for Induktr Studio digital goods &amp; advisory.',
    );

    // Check CTAs
    expect(html).toContain('Telegram Checkout ✈');
    expect(html).toContain('Buy &amp; Customize ⚡');
    expect(html).toContain('Pay with Card 💳');
    expect(html).toContain('Top Up +$39 via Stripe');
  });

  it('renders Pay with Store Credits when credit balance covers asset price and Top Up for deficit', () => {
    vi.mocked(useQuery).mockReturnValue([
      {
        data: {
          products: null,
          myWallet: {
            id: 'wal-1',
            userId: 'usr-1',
            balanceCents: 15000,
            balanceUsd: 150,
            lifetimeDepositedCents: 15000,
            lifetimeSpentCents: 0,
            currency: 'USD',
            transactions: [],
            updatedAt: '2026-12-01T10:00:00Z',
          },
        },
        fetching: false,
        stale: false,
        hasNext: false,
      },
      vi.fn(),
    ] as unknown as ReturnType<typeof useQuery>);

    const html = renderToString(createElement(StorefrontWidget, {}));

    expect(html).toContain('$150.00');
    expect(html).toContain('Pay with Store Credits');
    expect(html).toContain('Pay with Store Credits (-$39)');
    // $249 Sovereign SaaS Platform - $150 balance = $99 deficit
    expect(html).toContain('Top Up +$99 via Stripe');
    // Direct Stripe CTAs remain available alongside Prepaid Store Credits without requiring balance
    expect(html).toContain('Buy &amp; Customize ⚡');
    expect(html).toContain('Book Direct ⚡');
    expect(html).toContain('Pay with Card 💳');
  });

  it('registers Direct Stripe Checkout and Prepaid Store Credits GraphQL operations', () => {
    expect(GET_PRODUCTS_QUERY).toContain('stripeProductId');
    expect(GET_PRODUCTS_QUERY).toContain('stripePriceId');
    expect(CREATE_DIRECT_STRIPE_CHECKOUT_MUTATION).toContain('createDirectStripeCheckout');
    expect(SYNC_DIRECT_STRIPE_PURCHASE_MUTATION).toContain('syncDirectStripePurchase');
    expect(SYNC_DIRECT_STRIPE_PURCHASE_MUTATION).toContain('$sessionId: String!, $purchaseId: ID');
    expect(SYNC_DIRECT_STRIPE_PURCHASE_MUTATION).toContain('stripeSessionId');
    expect(SYNC_DIRECT_STRIPE_PURCHASE_MUTATION).toContain('stripePaymentIntentId');
    expect(GET_MY_PURCHASES_QUERY).toContain('stripeSessionId');
    expect(GET_MY_PURCHASES_QUERY).toContain('stripePaymentIntentId');

    const mutationMock = vi.mocked(useMutation);
    mutationMock.mockClear();

    vi.mocked(useQuery).mockReturnValue([
      {
        data: null,
        fetching: false,
        stale: false,
        hasNext: false,
      },
      vi.fn(),
    ] as unknown as ReturnType<typeof useQuery>);

    renderToString(createElement(StorefrontWidget, {}));

    const registeredOperations = mutationMock.mock.calls.map(([op]) => String(op));
    expect(registeredOperations.some((op) => op.includes('createStripeTopUpSession'))).toBe(true);
    expect(registeredOperations.some((op) => op.includes('purchaseWithWallet'))).toBe(true);
    expect(registeredOperations.some((op) => op.includes('createDirectStripeCheckout'))).toBe(true);
    expect(registeredOperations.some((op) => op.includes('syncDirectStripePurchase'))).toBe(true);
  });
});
