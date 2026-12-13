import {
  BadGatewayException,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { PrismaService } from '../prisma/prisma.service';

const STRIPE_WEBHOOK_TOLERANCE_SEC = 300;

export interface CreateStripeCheckoutSessionParams {
  amountCents: number;
  currency?: string;
  userId: string;
  walletId: string;
  walletTransactionId: string;
  successUrl?: string;
  cancelUrl?: string;
  idempotencyKey?: string;
}

export interface CreateDirectProductCheckoutSessionParams {
  productId: string;
  productTitle: string;
  productSlug: string;
  productType: string;
  priceCents: number;
  stripePriceId?: string | null;
  userId: string;
  purchaseId: string;
  successUrl?: string;
  cancelUrl?: string;
  idempotencyKey?: string;
}

export interface StripeCheckoutSessionData {
  id: string;
  url: string;
  paymentStatus: string;
  status: string;
  amountTotal: number | null;
  currency: string | null;
  paymentIntentId: string | null;
  metadata: Record<string, string>;
}

@Injectable()
export class StripeService {
  private readonly logger = new Logger(StripeService.name);

  constructor(
    private readonly configService: ConfigService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  private getEnv(key: string): string | undefined {
    const val = this.configService.get<string>(key) ?? process.env[key];
    const trimmed = val?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  }

  createStripeClient(secretKey: string): Stripe {
    return new Stripe(secretKey);
  }

  private isSandboxMockAllowed(): boolean {
    const nodeEnv = this.getEnv('NODE_ENV');
    const allowMock = this.getEnv('ALLOW_MOCK_PAYMENT') === 'true';
    return nodeEnv === 'test' && allowMock;
  }

  private throwMissingSecretKeyError(): never {
    throw new ServiceUnavailableException(
      'STRIPE_SECRET_KEY is not configured in apps/api/.env. Add sk_test_... or sk_live_... from Stripe Dashboard -> Developers -> API keys.',
    );
  }

  private extractPaymentIntentId(
    raw: string | { id: string } | null | undefined,
  ): string | null {
    if (typeof raw === 'string' && raw.length > 0) {
      return raw;
    }
    if (raw && typeof raw === 'object' && typeof raw.id === 'string') {
      return raw.id;
    }
    return null;
  }

  private async logSecurityAudit(code: string, detail: string): Promise<void> {
    this.logger.warn(`[SECURITY_AUDIT:${code}] ${detail}`);
    try {
      if (this.prisma?.notificationLog) {
        await this.prisma.notificationLog.create({
          data: {
            channel: 'SECURITY_AUDIT',
            recipient: 'SYSTEM_SECURITY',
            payload: {
              event: `[SECURITY_AUDIT:${code}]`,
              detail,
              timestamp: new Date().toISOString(),
            },
            delivered: false,
            attempts: 1,
            errorMessage: `[SECURITY_AUDIT:${code}] ${detail}`,
          },
        });
      }
    } catch (err) {
      this.logger.warn(`Failed to persist security audit log ${code}`, err);
    }
  }

  async createCheckoutSession(
    params: CreateStripeCheckoutSessionParams,
  ): Promise<StripeCheckoutSessionData> {
    const secretKey = this.getEnv('STRIPE_SECRET_KEY');
    const currency = (params.currency ?? 'usd').toLowerCase();
    const frontendUrl = (this.getEnv('FRONTEND_URL') ?? 'http://localhost:3000').replace(/\/+$/, '');
    const successUrl =
      params.successUrl ??
      `${frontendUrl}/?tab=client-hub&section=billing&stripe_status=success&session_id={CHECKOUT_SESSION_ID}`;
    const cancelUrl =
      params.cancelUrl ?? `${frontendUrl}/?tab=client-hub&section=billing&stripe_status=cancelled`;

    if (!secretKey) {
      if (this.isSandboxMockAllowed()) {
        const sandboxSessionId = `cs_test_sandbox_${params.walletTransactionId}`;
        const sandboxUrl = `${frontendUrl}/?tab=client-hub&section=billing&stripe_status=success&session_id=${encodeURIComponent(sandboxSessionId)}`;
        return {
          id: sandboxSessionId,
          url: sandboxUrl,
          paymentStatus: 'paid',
          status: 'complete',
          amountTotal: params.amountCents,
          currency,
          paymentIntentId: `pi_test_sandbox_${params.walletTransactionId}`,
          metadata: {
            userId: params.userId,
            walletId: params.walletId,
            walletTransactionId: params.walletTransactionId,
          },
        };
      }
      this.throwMissingSecretKeyError();
    }

    const walletMetadata: Record<string, string> = {
      userId: params.userId,
      walletId: params.walletId,
      walletTransactionId: params.walletTransactionId,
    };

    return this.createSessionWithSdk(
      secretKey,
      {
        mode: 'payment',
        line_items: [
          {
            price_data: {
              currency,
              unit_amount: params.amountCents,
              product_data: {
                name: 'Induktr Studio Wallet Top-Up',
              },
            },
            quantity: 1,
          },
        ],
        success_url: successUrl,
        cancel_url: cancelUrl,
        metadata: walletMetadata,
      },
      {
        amountCents: params.amountCents,
        currency,
        fallbackMetadata: walletMetadata,
        idempotencyKey: params.idempotencyKey,
      },
    );
  }

  /**
   * Creates a Stripe Checkout session for purchasing a specific digital product directly
   * without touching the Virtual Wallet balance.
   */
  async createDirectProductCheckoutSession(
    params: CreateDirectProductCheckoutSessionParams,
  ): Promise<StripeCheckoutSessionData> {
    const secretKey = this.getEnv('STRIPE_SECRET_KEY');
    const currency = 'usd';
    const frontendUrl = (this.getEnv('FRONTEND_URL') ?? 'http://localhost:3000').replace(/\/+$/, '');
    const successUrl =
      params.successUrl ??
      `${frontendUrl}/?tab=store&stripe_status=success&purchase_id=${encodeURIComponent(params.purchaseId)}&session_id={CHECKOUT_SESSION_ID}`;
    const cancelUrl =
      params.cancelUrl ??
      `${frontendUrl}/?tab=store&stripe_status=cancelled&purchase_id=${encodeURIComponent(params.purchaseId)}`;

    const directMetadata: Record<string, string> = {
      flow: 'DIRECT_PURCHASE',
      purchaseId: params.purchaseId,
      productId: params.productId,
      productSlug: params.productSlug,
      productType: params.productType,
      userId: params.userId,
    };

    if (!secretKey) {
      if (this.isSandboxMockAllowed()) {
        const sandboxSessionId = `cs_test_sandbox_direct_${params.purchaseId}`;
        const sandboxUrl = `${frontendUrl}/?tab=store&stripe_status=success&purchase_id=${encodeURIComponent(params.purchaseId)}&session_id=${encodeURIComponent(sandboxSessionId)}`;
        return {
          id: sandboxSessionId,
          url: sandboxUrl,
          paymentStatus: 'paid',
          status: 'complete',
          amountTotal: params.priceCents,
          currency,
          paymentIntentId: `pi_test_sandbox_direct_${params.purchaseId}`,
          metadata: directMetadata,
        };
      }
      this.throwMissingSecretKeyError();
    }

    const trimmedPriceId = params.stripePriceId?.trim();
    const isLiveKey = secretKey.startsWith('sk_live_');
    const isSandboxPriceId = Boolean(trimmedPriceId?.startsWith('price_1Uks5'));

    let effectivePriceId: string | undefined = trimmedPriceId;
    if (isLiveKey && isSandboxPriceId) {
      this.logger.warn(
        `Stripe mode mismatch detected for product "${params.productSlug}": live key cannot use sandbox price ID "${trimmedPriceId}". Falling back to dynamic price_data.`,
      );
      effectivePriceId = undefined;
    }

    const lineItem: Stripe.Checkout.SessionCreateParams.LineItem = effectivePriceId
      ? { price: effectivePriceId, quantity: 1 }
      : {
          price_data: {
            currency,
            unit_amount: params.priceCents,
            product_data: { name: params.productTitle },
          },
          quantity: 1,
        };

    return this.createSessionWithSdk(
      secretKey,
      {
        mode: 'payment',
        line_items: [lineItem],
        success_url: successUrl,
        cancel_url: cancelUrl,
        metadata: directMetadata,
      },
      {
        amountCents: params.priceCents,
        currency,
        fallbackMetadata: directMetadata,
        idempotencyKey: params.idempotencyKey,
      },
    );
  }

  private async createSessionWithSdk(
    secretKey: string,
    createParams: Stripe.Checkout.SessionCreateParams,
    opts: {
      amountCents: number;
      currency: string;
      fallbackMetadata: Record<string, string>;
      idempotencyKey?: string;
    },
  ): Promise<StripeCheckoutSessionData> {
    const stripe = this.createStripeClient(secretKey);
    let session: Stripe.Checkout.Session;
    try {
      session = await stripe.checkout.sessions.create(
        createParams,
        opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : undefined,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown Stripe error';
      throw new BadGatewayException(`Stripe Checkout session creation failed: ${msg}`);
    }

    if (!session.url) {
      throw new BadGatewayException('Stripe Checkout session did not return a checkout URL');
    }

    return {
      id: session.id,
      url: session.url,
      paymentStatus: session.payment_status ?? 'unpaid',
      status: session.status ?? 'open',
      amountTotal: session.amount_total ?? opts.amountCents,
      currency: session.currency ?? opts.currency,
      paymentIntentId: this.extractPaymentIntentId(session.payment_intent),
      metadata: session.metadata ?? opts.fallbackMetadata,
    };
  }

  async retrieveCheckoutSession(sessionId: string): Promise<StripeCheckoutSessionData> {
    const secretKey = this.getEnv('STRIPE_SECRET_KEY');

    if (!secretKey) {
      if (this.isSandboxMockAllowed() && sessionId.startsWith('cs_test_sandbox_direct_')) {
        const purchaseId = sessionId.slice('cs_test_sandbox_direct_'.length);
        return {
          id: sessionId,
          url: '',
          paymentStatus: 'paid',
          status: 'complete',
          amountTotal: null,
          currency: 'usd',
          paymentIntentId: `pi_test_sandbox_direct_${purchaseId}`,
          metadata: {
            flow: 'DIRECT_PURCHASE',
            purchaseId,
          },
        };
      }
      if (this.isSandboxMockAllowed() && sessionId.startsWith('cs_test_sandbox_')) {
        const txId = sessionId.slice('cs_test_sandbox_'.length);
        return {
          id: sessionId,
          url: '',
          paymentStatus: 'paid',
          status: 'complete',
          amountTotal: null,
          currency: 'usd',
          paymentIntentId: `pi_test_sandbox_${txId}`,
          metadata: {
            walletTransactionId: txId,
          },
        };
      }
      this.throwMissingSecretKeyError();
    }

    const stripe = this.createStripeClient(secretKey);
    let session: Stripe.Checkout.Session;
    try {
      session = await stripe.checkout.sessions.retrieve(sessionId, {
        expand: ['payment_intent'],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown Stripe error';
      throw new BadGatewayException(`Stripe Checkout session retrieval failed: ${msg}`);
    }

    return {
      id: session.id,
      url: session.url ?? '',
      paymentStatus: session.payment_status ?? 'unpaid',
      status: session.status ?? 'open',
      amountTotal: session.amount_total ?? null,
      currency: session.currency ?? null,
      paymentIntentId: this.extractPaymentIntentId(session.payment_intent),
      metadata: session.metadata ?? {},
    };
  }

  /**
   * Verifies Stripe Webhook `Stripe-Signature` header (`t=...,v1=...`)
   * using the official Stripe SDK `webhooks.constructEvent` with 300-second anti-replay tolerance.
   */
  async verifyWebhookSignature(
    rawBody: Buffer | string,
    signatureHeader: string,
  ): Promise<boolean> {
    const webhookSecret = this.getEnv('STRIPE_WEBHOOK_SECRET');
    if (!webhookSecret) {
      await this.logSecurityAudit(
        'STRIPE_WEBHOOK_SIGNATURE_FAILURE',
        'STRIPE_WEBHOOK_SECRET is not configured — failing closed',
      );
      return false;
    }

    if (!rawBody || !signatureHeader) {
      await this.logSecurityAudit(
        'STRIPE_WEBHOOK_SIGNATURE_FAILURE',
        'Missing rawBody or Stripe-Signature header',
      );
      return false;
    }

    try {
      const secretKey = this.getEnv('STRIPE_SECRET_KEY') ?? 'sk_test_webhook_verify';
      const stripe = this.createStripeClient(secretKey);
      stripe.webhooks.constructEvent(
        rawBody,
        signatureHeader,
        webhookSecret,
        STRIPE_WEBHOOK_TOLERANCE_SEC,
      );
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid Stripe webhook signature';
      if (message.toLowerCase().includes('timestamp outside the tolerance zone')) {
        await this.logSecurityAudit('STRIPE_REPLAY_DETECTED', message);
      } else {
        await this.logSecurityAudit('STRIPE_WEBHOOK_SIGNATURE_FAILURE', message);
      }
      return false;
    }
  }
}
