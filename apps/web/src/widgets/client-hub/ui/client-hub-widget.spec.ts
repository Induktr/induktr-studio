import { describe, expect, it, vi } from 'vitest';
import { createElement, type ComponentType, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { Provider as ReduxProvider } from 'react-redux';
import { useQuery } from 'urql';
import { configureStore } from '@reduxjs/toolkit';
import { authReducer, type AuthState } from '@/app/store/auth-slice';
import { navigationReducer } from '@/app/store/navigation-slice';
import { useClientHubSectionQueryState } from '@/shared/lib/url';
import { ClientHubWidget } from './client-hub-widget';

vi.mock('urql', async (importOriginal) => {
  const actual = await importOriginal<typeof import('urql')>();
  return {
    ...actual,
    useQuery: vi.fn(),
    useMutation: vi.fn(() => [{ fetching: false }, vi.fn()]),
  };
});

vi.mock('@/shared/lib/url', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/lib/url')>();
  return {
    ...actual,
    useClientHubSectionQueryState: vi.fn(() => ['overview', vi.fn()]),
  };
});

// Type-safe Redux Provider wrapper for server-side React 19 test harness
const TestReduxProvider = ReduxProvider as unknown as ComponentType<{
  store: unknown;
  children?: ReactNode;
}>;

describe('ClientHubWidget & Zero-Mock SSG/PostgreSQL Separation', () => {
  const createMockStore = (user?: {
    firstName?: string;
    username?: string;
    role?: 'CLIENT' | 'ADMIN' | 'STUDIO_LEAD';
  }) => {
    const authState: AuthState = {
      isAuthenticated: Boolean(user),
      token: user ? 'mock-token' : null,
      user: user
        ? {
            id: 'usr-1',
            telegramId: '12345678',
            username: user.username ?? 'johndoe',
            firstName: user.firstName ?? 'John Doe',
            role: user.role ?? 'CLIENT',
            createdAt: '2026-10-18T10:00:00Z',
          }
        : null,
      status: 'succeeded',
      error: null,
      authMethod: 'telegram',
      userExistsInDb: Boolean(user),
      verifiedIdentifier: user?.username ?? null,
    };

    return configureStore({
      reducer: {
        auth: authReducer,
        navigation: navigationReducer,
      },
      preloadedState: {
        auth: authState,
        navigation: {
          activeTab: 'client-hub' as const,
        },
      },
    });
  };

  it('renders high-design empty states when user has 0 purchases and 0 orders (zero mock leak)', () => {
    const store = createMockStore({
      firstName: 'Elena Vance',
      username: 'elenavance',
      role: 'CLIENT',
    });

    vi.mocked(useClientHubSectionQueryState).mockReturnValue(['overview', vi.fn()]);

    vi.mocked(useQuery).mockReturnValue([
      {
        data: {
          myPurchases: [],
          myOrders: [],
        },
        fetching: false,
        stale: false,
        hasNext: false,
      },
      vi.fn(),
    ] as unknown as ReturnType<typeof useQuery>);

    const widget = createElement(ClientHubWidget, {});
    const html = renderToString(
      createElement(TestReduxProvider, { store }, widget),
    );

    // 1. Digital Assets Empty State rendered
    expect(html).toContain('NO DIGITAL ASSETS ACQUIRED YET');
    expect(html).toContain('Explore Storefront');

    // 2. Bespoke Pipeline Empty State rendered
    expect(html).toContain('NO ACTIVE BESPOKE CONTRACT');
    expect(html).toContain('Initiate Intake Protocol');

    // 3. Fallbacks should NOT leak
    expect(html).not.toContain('pur-ui-kit-demo');
    expect(html).not.toContain('pur-cheatsheets-demo');
    expect(html).not.toContain('Alex Morgan');
    expect(html).not.toContain('FOUNDER / ORBIT');

    // 4. Dynamic user header & initials
    expect(html).toContain('Elena Vance');
    expect(html).toContain('CLIENT · @elenavance');
    expect(html).toContain('EL'); // Elena -> EL

    // 5. Explicit Data Provenance badge
    expect(html).toContain('DATA SOURCE: LIVE POSTGRESQL (ZERO MOCK)');
  });

  it('renders default Studio Client when unauthenticated with no user profile', () => {
    const store = createMockStore();
    vi.mocked(useClientHubSectionQueryState).mockReturnValue(['overview', vi.fn()]);

    vi.mocked(useQuery).mockReturnValue([
      {
        data: {
          myPurchases: [],
          myOrders: [],
        },
        fetching: false,
        stale: false,
        hasNext: false,
      },
      vi.fn(),
    ] as unknown as ReturnType<typeof useQuery>);

    const widget = createElement(ClientHubWidget, {});
    const html = renderToString(
      createElement(TestReduxProvider, { store }, widget),
    );

    expect(html).toContain('Studio Client');
    expect(html).toContain('CLIENT · @unlinked');
    expect(html).toContain('SC'); // Studio Client -> SC
    expect(html).toContain('NO DIGITAL ASSETS ACQUIRED YET');
    expect(html).toContain('NO ACTIVE BESPOKE CONTRACT');
  });

  it('renders dedicated My Assets view when nuqs section is "assets"', () => {
    const store = createMockStore({
      firstName: 'Dmitry',
      username: 'dmitry_dev',
      role: 'CLIENT',
    });

    vi.mocked(useClientHubSectionQueryState).mockReturnValue(['assets', vi.fn()]);

    vi.mocked(useQuery).mockReturnValue([
      {
        data: {
          myPurchases: [
            {
              id: 'pur-101',
              userId: 'usr-1',
              productId: 'prod-1',
              amountUsd: 29,
              status: 'PAID',
              createdAt: '2026-11-01T12:00:00Z',
              product: {
                id: 'prod-1',
                slug: 'modular-ui-kit',
                title: 'Modular UI Kit',
                type: 'UI_KIT',
                priceUsd: 29,
                description: 'OKLCH Radix FSD',
                version: 'v2.0',
              },
            },
          ],
          myOrders: [],
        },
        fetching: false,
        stale: false,
        hasNext: false,
      },
      vi.fn(),
    ] as unknown as ReturnType<typeof useQuery>);

    const widget = createElement(ClientHubWidget, {});
    const html = renderToString(
      createElement(TestReduxProvider, { store }, widget),
    );

    expect(html).toContain('My Assets &amp; Deliverables');
    expect(html).toContain('Modular UI Kit');
    expect(html).toContain('DOWNLOAD ARTIFACT ⭳');
    expect(html).toContain('DM'); // Dmitry -> DM initials
  });

  it('renders dedicated Lab Support view when nuqs section is "support"', () => {
    const store = createMockStore({
      firstName: 'Alice',
      username: 'alice_arch',
      role: 'CLIENT',
    });

    vi.mocked(useClientHubSectionQueryState).mockReturnValue(['support', vi.fn()]);

    vi.mocked(useQuery).mockReturnValue([
      {
        data: { myPurchases: [], myOrders: [] },
        fetching: false,
        stale: false,
        hasNext: false,
      },
      vi.fn(),
    ] as unknown as ReturnType<typeof useQuery>);

    const widget = createElement(ClientHubWidget, {});
    const html = renderToString(
      createElement(TestReduxProvider, { store }, widget),
    );

    expect(html).toContain('Lab Support &amp; Technical Desk');
    expect(html).toContain('Telegram Lab Desk');
    expect(html).toContain('support@induktr.studio');
    expect(html).toContain('AL'); // Alice -> AL initials
  });

  it('renders Billing Prepaid Store Credits empty state with $0.00 zero-mock fallback when section is "billing"', () => {
    const store = createMockStore({
      firstName: 'Nadia',
      username: 'nadia_sys',
      role: 'CLIENT',
    });

    vi.mocked(useClientHubSectionQueryState).mockReturnValue(['billing', vi.fn()]);

    vi.mocked(useQuery).mockReturnValue([
      {
        data: { myPurchases: [], myOrders: [], myWallet: null },
        fetching: false,
        stale: false,
        hasNext: false,
      },
      vi.fn(),
    ] as unknown as ReturnType<typeof useQuery>);

    const widget = createElement(ClientHubWidget, {});
    const html = renderToString(
      createElement(TestReduxProvider, { store }, widget),
    );

    expect(html).toContain('Induktr Prepaid Store Credits &amp; Stripe Settlement');
    expect(html).toContain('PREPAID STORE CREDITS BALANCE');
    expect(html).toContain('Non-transferable, non-withdrawable prepaid credits');
    expect(html).toContain('TOTAL STRIPE DEPOSITS');
    expect(html).toContain('TOTAL ASSET SPEND');
    expect(html).toContain('$0.00');
    expect(html).toContain('DEPOSIT VIA STRIPE');
    expect(html).toContain('+$29');
    expect(html).toContain('+$100');
    expect(html).toContain('+$250');
    expect(html).toContain('No credit transactions recorded yet.');
    expect(html).toContain('DATA SOURCE: LIVE POSTGRESQL (ZERO MOCK)');
  });

  it('renders Billing Prepaid Store Credits live balance and DEPOSIT/PURCHASE ledger entries', () => {
    const store = createMockStore({
      firstName: 'Marcus',
      username: 'marcus_eng',
      role: 'CLIENT',
    });

    vi.mocked(useClientHubSectionQueryState).mockReturnValue(['billing', vi.fn()]);

    vi.mocked(useQuery).mockReturnValue([
      {
        data: {
          myPurchases: [],
          myOrders: [],
          myWallet: {
            id: 'wal-99',
            userId: 'usr-1',
            balanceCents: 6100,
            balanceUsd: 61,
            lifetimeDepositedCents: 10000,
            lifetimeSpentCents: 3900,
            currency: 'USD',
            updatedAt: '2026-12-05T10:00:00Z',
            transactions: [
              {
                id: 'tx-2',
                walletId: 'wal-99',
                type: 'PURCHASE',
                status: 'COMPLETED',
                amountCents: 3900,
                balanceAfterCents: 6100,
                provider: 'WALLET',
                stripeSessionId: null,
                stripePaymentIntentId: null,
                idempotencyKey: 'idemp-2',
                purchaseId: 'pur-39',
                description: 'Induktr Architectural Dictionary',
                createdAt: '2026-12-05T09:30:00Z',
              },
              {
                id: 'tx-1',
                walletId: 'wal-99',
                type: 'DEPOSIT',
                status: 'COMPLETED',
                amountCents: 10000,
                balanceAfterCents: 10000,
                provider: 'STRIPE',
                stripeSessionId: 'cs_test_123',
                stripePaymentIntentId: 'pi_123',
                idempotencyKey: 'idemp-1',
                purchaseId: null,
                description: 'Stripe Wallet Top-Up ($100.00)',
                createdAt: '2026-12-05T09:00:00Z',
              },
            ],
          },
        },
        fetching: false,
        stale: false,
        hasNext: false,
      },
      vi.fn(),
    ] as unknown as ReturnType<typeof useQuery>);

    const widget = createElement(ClientHubWidget, {});
    const html = renderToString(
      createElement(TestReduxProvider, { store }, widget),
    );

    expect(html).toContain('$61.00');
    expect(html).toContain('$100.00');
    expect(html).toContain('$39.00');
    expect(html).toContain('Stripe Wallet Top-Up ($100.00)');
    expect(html).toContain('Induktr Architectural Dictionary');
    expect(html).toContain('DEPOSIT · STRIPE');
    expect(html).toContain('PURCHASE · WALLET');
    expect(html).toContain('TX: pi_123');
    expect(html).toContain('https://dashboard.stripe.com/test/payments/pi_123');
    expect(html).toContain('Stripe Dashboard ↗');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('omits Stripe Dashboard deep-link for local sandbox session IDs', () => {
    const store = createMockStore({ firstName: 'Danylo', role: 'CLIENT' });
    vi.mocked(useClientHubSectionQueryState).mockReturnValue(['billing', vi.fn()]);

    vi.mocked(useQuery).mockReturnValue([
      {
        data: {
          myPurchases: [],
          myOrders: [],
          myWallet: {
            id: 'wal-sandbox',
            userId: 'usr-1',
            balanceCents: 2900,
            balanceUsd: 29,
            lifetimeDepositedCents: 2900,
            lifetimeSpentCents: 0,
            currency: 'USD',
            updatedAt: '2026-12-05T10:00:00Z',
            transactions: [
              {
                id: 'tx-sandbox',
                walletId: 'wal-sandbox',
                type: 'DEPOSIT',
                status: 'COMPLETED',
                amountCents: 2900,
                balanceAfterCents: 2900,
                provider: 'STRIPE',
                stripeSessionId: 'cs_test_sandbox_local123',
                stripePaymentIntentId: null,
                idempotencyKey: 'idemp-sandbox',
                purchaseId: null,
                description: 'Sandbox Wallet Top-Up ($29.00)',
                createdAt: '2026-12-05T09:00:00Z',
              },
            ],
          },
        },
        fetching: false,
        stale: false,
        hasNext: false,
      },
      vi.fn(),
    ] as unknown as ReturnType<typeof useQuery>);

    const widget = createElement(ClientHubWidget, {});
    const html = renderToString(
      createElement(TestReduxProvider, { store }, widget),
    );

    expect(html).toContain('TX: cs_test_sandbox_local123');
    expect(html).not.toContain('Stripe Dashboard ↗');
    expect(html).not.toContain('dashboard.stripe.com');
  });

  it('displays linked transaction and Stripe metadata on asset cards in the assets tab and uses cache-and-network', () => {
    const store = createMockStore({
      firstName: 'Soren',
      username: 'soren_arch',
      role: 'CLIENT',
    });

    vi.mocked(useClientHubSectionQueryState).mockReturnValue(['assets', vi.fn()]);
    const useQueryMock = vi.mocked(useQuery);
    useQueryMock.mockClear();

    useQueryMock.mockReturnValue([
      {
        data: {
          myPurchases: [
            {
              id: 'pur-stripe-1',
              userId: 'usr-1',
              productId: 'prod-1',
              amountUsd: 49,
              status: 'PAID',
              createdAt: '2026-12-06T12:00:00Z',
              product: {
                id: 'prod-1',
                slug: 'architecture-cheatsheets',
                title: 'Architecture Cheatsheets v1.4',
                type: 'CHEATSHEET',
                priceUsd: 49,
                description: 'Systems architecture blueprints',
                version: 'v1.4',
              },
            },
            {
              id: 'pur-wallet-2',
              userId: 'usr-1',
              productId: 'prod-2',
              amountUsd: 39,
              status: 'PAID',
              createdAt: '2026-12-06T12:05:00Z',
              product: {
                id: 'prod-2',
                slug: 'induktr-dictionary',
                title: 'Induktr Architectural Dictionary',
                type: 'CHEATSHEET',
                priceUsd: 39,
                description: 'Architectural glossary',
                version: 'v1.0',
              },
            },
          ],
          myOrders: [],
          myWallet: {
            id: 'wal-assets',
            userId: 'usr-1',
            balanceCents: 6100,
            balanceUsd: 61,
            lifetimeDepositedCents: 10000,
            lifetimeSpentCents: 3900,
            currency: 'USD',
            updatedAt: '2026-12-06T12:05:00Z',
            transactions: [
              {
                id: 'tx-stripe-asset',
                walletId: 'wal-assets',
                type: 'PURCHASE',
                status: 'COMPLETED',
                amountCents: 4900,
                balanceAfterCents: 6100,
                provider: 'STRIPE',
                stripeSessionId: 'cs_test_asset_123',
                stripePaymentIntentId: 'pi_asset_987',
                idempotencyKey: 'idemp-stripe-asset',
                purchaseId: 'pur-stripe-1',
                description: 'Architecture Cheatsheets v1.4',
                createdAt: '2026-12-06T12:00:00Z',
              },
              {
                id: 'tx-wallet-asset',
                walletId: 'wal-assets',
                type: 'PURCHASE',
                status: 'COMPLETED',
                amountCents: 3900,
                balanceAfterCents: 6100,
                provider: 'WALLET',
                stripeSessionId: null,
                stripePaymentIntentId: null,
                idempotencyKey: 'idemp-wallet-asset',
                purchaseId: 'pur-wallet-2',
                description: 'Induktr Architectural Dictionary',
                createdAt: '2026-12-06T12:05:00Z',
              },
            ],
          },
        },
        fetching: false,
        stale: false,
        hasNext: false,
      },
      vi.fn(),
    ] as unknown as ReturnType<typeof useQuery>);

    const widget = createElement(ClientHubWidget, {});
    const html = renderToString(
      createElement(TestReduxProvider, { store }, widget),
    );

    expect(html).toContain('PAID · STRIPE');
    expect(html).toContain('TX: pi_asset_987');
    expect(html).toContain('https://dashboard.stripe.com/test/payments/pi_asset_987');
    expect(html).toContain('Stripe Dashboard ↗');
    expect(html).toContain('PAID · WALLET');
    expect(html).toContain('TX: tx-wallet-asset');

    const queryPolicies = useQueryMock.mock.calls.map(([args]) => args.requestPolicy);
    expect(queryPolicies).toContain('cache-and-network');
  });

  it('excludes PENDING unlinked purchases from TOTAL ASSET SPEND and renders TX + Stripe Dashboard link for PAID direct Stripe purchases', () => {
    const store = createMockStore({
      firstName: 'Direct',
      username: 'direct_buyer',
      role: 'CLIENT',
    });

    vi.mocked(useClientHubSectionQueryState).mockReturnValue(['billing', vi.fn()]);

    const useQueryMock = vi.mocked(useQuery);
    useQueryMock.mockClear();
    useQueryMock.mockReturnValue([
      {
        data: {
          myPurchases: [
            {
              id: 'pur-direct-paid',
              userId: 'usr-1',
              productId: 'prod-1',
              amountUsd: 49,
              status: 'PAID',
              stripeSessionId: 'cs_test_direct_paid_1',
              stripePaymentIntentId: 'pi_direct_paid_999',
              createdAt: '2026-12-07T12:00:00Z',
              product: {
                id: 'prod-1',
                slug: 'architecture-cheatsheets',
                title: 'Architecture Cheatsheets v1.4',
                type: 'CHEATSHEET',
                priceUsd: 49,
                description: 'Systems architecture blueprints',
                version: 'v1.4',
              },
            },
            {
              id: 'pur-direct-pending',
              userId: 'usr-1',
              productId: 'prod-2',
              amountUsd: 249,
              status: 'PENDING',
              stripeSessionId: 'cs_test_direct_pending_2',
              stripePaymentIntentId: null,
              createdAt: '2026-12-07T12:05:00Z',
              product: {
                id: 'prod-2',
                slug: 'sovereign-saas',
                title: 'Sovereign SaaS Starter Platform',
                type: 'APP',
                priceUsd: 249,
                description: 'Full-stack starter',
                version: 'v2.0',
              },
            },
          ],
          myOrders: [],
          myWallet: {
            id: 'wal-direct',
            userId: 'usr-1',
            balanceCents: 0,
            balanceUsd: 0,
            lifetimeDepositedCents: 0,
            lifetimeSpentCents: 0,
            currency: 'USD',
            updatedAt: '2026-12-07T12:05:00Z',
            transactions: [],
          },
        },
        fetching: false,
        stale: false,
        hasNext: false,
      },
      vi.fn(),
    ] as unknown as ReturnType<typeof useQuery>);

    const billingHtml = renderToString(
      createElement(TestReduxProvider, { store }, createElement(ClientHubWidget, {})),
    );

    // Billing: TOTAL ASSET SPEND should be $49.00 (not $298.00 with the PENDING $249 purchase)
    expect(billingHtml).toContain('TOTAL ASSET SPEND');
    expect(billingHtml).toContain('$49.00');
    expect(billingHtml).not.toContain('$298.00');
    expect(billingHtml).toContain('TX: pi_direct_paid_999');
    expect(billingHtml).toContain('https://dashboard.stripe.com/test/payments/pi_direct_paid_999');
    expect(billingHtml).toContain('Stripe Dashboard ↗');

    // Assets view should also render TX: pi_direct_paid_999 and Stripe Dashboard link
    vi.mocked(useClientHubSectionQueryState).mockReturnValue(['assets', vi.fn()]);
    const assetsHtml = renderToString(
      createElement(TestReduxProvider, { store }, createElement(ClientHubWidget, {})),
    );
    expect(assetsHtml).toContain('PAID · STRIPE');
    expect(assetsHtml).toContain('TX: pi_direct_paid_999');
    expect(assetsHtml).toContain('https://dashboard.stripe.com/test/payments/pi_direct_paid_999');
    expect(assetsHtml).toContain('Stripe Dashboard ↗');
  });
});
