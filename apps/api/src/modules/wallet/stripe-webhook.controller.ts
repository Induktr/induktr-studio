import {
  BadRequestException,
  Controller,
  forwardRef,
  Headers,
  HttpCode,
  Inject,
  Logger,
  Post,
  type RawBodyRequest,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { z } from 'zod';
import { EcommerceService } from '../ecommerce/ecommerce.service';
import { StripeService } from './stripe.service';
import { WalletService } from './wallet.service';

const StripeWebhookSessionObjectSchema = z.object({
  id: z.string().min(1),
  amount_total: z.number().int().nullable().optional(),
  currency: z.string().nullable().optional(),
  payment_status: z.string().optional(),
  payment_intent: z
    .union([z.string(), z.object({ id: z.string() })])
    .nullable()
    .optional(),
  metadata: z.record(z.string(), z.string()).optional(),
});

const StripeWebhookPaymentIntentObjectSchema = z.object({
  id: z.string().min(1),
  metadata: z.record(z.string(), z.string()).optional(),
});

const StripeWebhookEventSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  data: z.object({
    object: z.record(z.string(), z.unknown()),
  }),
});

@Controller('api/webhooks/stripe')
export class StripeWebhookController {
  private readonly logger = new Logger(StripeWebhookController.name);

  constructor(
    private readonly stripeService: StripeService,
    private readonly walletService: WalletService,
    @Inject(forwardRef(() => EcommerceService))
    private readonly ecommerceService: EcommerceService,
  ) {}

  @Post()
  @HttpCode(200)
  async handleWebhook(
    @Req() req: RawBodyRequest<{ body?: unknown }>,
    @Headers('stripe-signature') signature?: string,
  ): Promise<{ received: boolean }> {
    const rawBody = req.rawBody;
    if (!rawBody || !signature) {
      throw new UnauthorizedException('Missing Stripe signature or raw request body');
    }

    const isValid = await this.stripeService.verifyWebhookSignature(rawBody, signature);
    if (!isValid) {
      throw new UnauthorizedException('Invalid Stripe webhook signature');
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new BadRequestException('Invalid JSON payload in Stripe webhook');
    }

    const event = StripeWebhookEventSchema.parse(parsedJson);

    if (
      event.type === 'checkout.session.completed' ||
      event.type === 'checkout.session.async_payment_succeeded'
    ) {
      const session = StripeWebhookSessionObjectSchema.parse(event.data.object);
      if (event.type === 'checkout.session.completed' && session.payment_status !== 'paid') {
        this.logger.log(
          `Deferring wallet credit for session ${session.id} with payment_status=${session.payment_status ?? 'unknown'}`,
        );
        return { received: true };
      }

      const paymentIntentId =
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : session.payment_intent?.id ?? null;

      if (session.metadata?.flow === 'DIRECT_PURCHASE' && session.metadata?.purchaseId) {
        await this.ecommerceService.confirmDirectStripePurchase({
          purchaseId: session.metadata.purchaseId,
          stripeSessionId: session.id,
          stripePaymentIntentId: paymentIntentId,
          amountTotalCents: session.amount_total ?? 0,
          currency: session.currency ?? 'usd',
          userId: session.metadata.userId,
        });
        return { received: true };
      }

      await this.walletService.creditWalletFromStripeWebhook({
        stripeSessionId: session.id,
        stripePaymentIntentId: paymentIntentId,
        amountTotalCents: session.amount_total ?? 0,
        currency: session.currency ?? 'usd',
        walletTransactionId: session.metadata?.walletTransactionId,
        expectedUserId: session.metadata?.userId,
      });
    } else if (event.type === 'checkout.session.expired') {
      const session = StripeWebhookSessionObjectSchema.parse(event.data.object);
      await this.walletService.markStripeTopUpFailed({
        stripeSessionId: session.id,
        walletTransactionId: session.metadata?.walletTransactionId,
        status: 'CANCELLED',
        reason: 'Stripe Checkout session expired',
      });
    } else if (event.type === 'payment_intent.payment_failed') {
      const intent = StripeWebhookPaymentIntentObjectSchema.parse(event.data.object);
      await this.walletService.markStripeTopUpFailed({
        stripePaymentIntentId: intent.id,
        walletTransactionId: intent.metadata?.walletTransactionId,
        status: 'FAILED',
        reason: 'Stripe PaymentIntent failed',
      });
    }

    return { received: true };
  }
}
