import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadStripe } from '@stripe/stripe-js';
import { buildStripeDashboardTxUrl, getStripeClient } from './stripe-client';

vi.mock('@stripe/stripe-js', () => ({
  loadStripe: vi.fn(async () => ({ elements: vi.fn() })),
}));

describe('stripe-client', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  describe('getStripeClient', () => {
    it('returns null when VITE_STRIPE_PUBLISHABLE_KEY is not configured', async () => {
      vi.stubEnv('VITE_STRIPE_PUBLISHABLE_KEY', '');
      const client = await getStripeClient();
      expect(client).toBeNull();
      expect(loadStripe).not.toHaveBeenCalled();
    });

    it('lazily loads @stripe/stripe-js when VITE_STRIPE_PUBLISHABLE_KEY is set', async () => {
      vi.stubEnv('VITE_STRIPE_PUBLISHABLE_KEY', 'pk_test_51abc123');
      const client = await getStripeClient();
      expect(client).not.toBeNull();
      expect(loadStripe).toHaveBeenCalledWith('pk_test_51abc123');
    });
  });

  describe('buildStripeDashboardTxUrl', () => {
    it('builds test payment intent URL when session is cs_test_', () => {
      expect(
        buildStripeDashboardTxUrl({
          stripePaymentIntentId: 'pi_3AbcTest123',
          stripeSessionId: 'cs_test_a1b2c3',
        }),
      ).toBe('https://dashboard.stripe.com/test/payments/pi_3AbcTest123');
    });

    it('builds test payment intent URL when publishable key is pk_test_', () => {
      vi.stubEnv('VITE_STRIPE_PUBLISHABLE_KEY', 'pk_test_51xyz');
      expect(
        buildStripeDashboardTxUrl({
          stripePaymentIntentId: 'pi_3TestOnlyKey',
          stripeSessionId: null,
        }),
      ).toBe('https://dashboard.stripe.com/test/payments/pi_3TestOnlyKey');
    });

    it('builds live payment intent URL when not in test mode', () => {
      vi.stubEnv('VITE_STRIPE_PUBLISHABLE_KEY', 'pk_live_51live');
      expect(
        buildStripeDashboardTxUrl({
          stripePaymentIntentId: 'pi_3Live999',
          stripeSessionId: 'cs_live_999',
        }),
      ).toBe('https://dashboard.stripe.com/payments/pi_3Live999');
    });

    it('falls back to checkout session URL when only stripeSessionId is available', () => {
      expect(
        buildStripeDashboardTxUrl({
          stripePaymentIntentId: null,
          stripeSessionId: 'cs_test_sessionOnly',
        }),
      ).toBe('https://dashboard.stripe.com/test/checkout/sessions/cs_test_sessionOnly');

      expect(
        buildStripeDashboardTxUrl({
          stripePaymentIntentId: null,
          stripeSessionId: 'cs_live_sessionOnly',
        }),
      ).toBe('https://dashboard.stripe.com/checkout/sessions/cs_live_sessionOnly');
    });

    it('returns null for local fake cs_test_sandbox_ IDs and missing IDs', () => {
      expect(
        buildStripeDashboardTxUrl({
          stripePaymentIntentId: null,
          stripeSessionId: 'cs_test_sandbox_123456',
        }),
      ).toBeNull();

      expect(
        buildStripeDashboardTxUrl({
          stripePaymentIntentId: 'pi_123',
          stripeSessionId: 'cs_test_sandbox_123456',
        }),
      ).toBeNull();

      expect(
        buildStripeDashboardTxUrl({
          stripePaymentIntentId: null,
          stripeSessionId: null,
        }),
      ).toBeNull();
    });
  });
});
