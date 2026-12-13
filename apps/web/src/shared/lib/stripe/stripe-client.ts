import { loadStripe, type Stripe } from '@stripe/stripe-js';

let cachedPublishableKey: string | null = null;
let stripeClientPromise: Promise<Stripe | null> | null = null;

export interface StripeDashboardTxParams {
  stripePaymentIntentId?: string | null;
  stripeSessionId?: string | null;
}

/**
 * Lazily initializes and caches the official `@stripe/stripe-js` client when
 * `VITE_STRIPE_PUBLISHABLE_KEY` is configured.
 */
export const getStripeClient = (): Promise<Stripe | null> => {
  const publishableKey = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY?.trim();
  if (!publishableKey) {
    return Promise.resolve(null);
  }

  if (!stripeClientPromise || cachedPublishableKey !== publishableKey) {
    cachedPublishableKey = publishableKey;
    stripeClientPromise = loadStripe(publishableKey).catch(() => null);
  }

  return stripeClientPromise;
};

/**
 * Builds an official Stripe Dashboard deep-link for a confirmed PaymentIntent
 * or Checkout Session, returning `null` for local sandbox stubs or missing IDs.
 */
export const buildStripeDashboardTxUrl = ({
  stripePaymentIntentId,
  stripeSessionId,
}: StripeDashboardTxParams): string | null => {
  const paymentIntentId = stripePaymentIntentId?.trim() || null;
  const sessionId = stripeSessionId?.trim() || null;

  if (sessionId?.startsWith('cs_test_sandbox_')) {
    return null;
  }

  if (paymentIntentId?.startsWith('pi_')) {
    const isTest = Boolean(
      sessionId?.startsWith('cs_test_') ||
        import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY?.startsWith('pk_test_'),
    );
    return `https://dashboard.stripe.com/${isTest ? 'test/' : ''}payments/${encodeURIComponent(paymentIntentId)}`;
  }

  if (sessionId && (sessionId.startsWith('cs_test_') || sessionId.startsWith('cs_live_'))) {
    const isTest = sessionId.startsWith('cs_test_');
    return `https://dashboard.stripe.com/${isTest ? 'test/' : ''}checkout/sessions/${encodeURIComponent(sessionId)}`;
  }

  return null;
};
