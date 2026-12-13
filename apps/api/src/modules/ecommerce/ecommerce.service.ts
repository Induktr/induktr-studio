import {
  BadRequestException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import type { z } from 'zod';
import {
  ConfirmPaymentSchema,
  CreateCustomOrderSchema,
  CreateDirectStripeCheckoutSchema,
  DirectStripeCheckoutResponseSchema,
  InitPurchaseSchema,
  MilestoneResponseSchema,
  ProductResponseSchema,
  PurchaseResponseSchema,
  SystemShowcaseResponseSchema,
} from '@induktr/contracts';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../wallet/stripe.service';
import type {
  CreateCustomOrderInput,
  CustomOrderResponse,
  DirectStripeCheckoutResponse,
  MilestoneResponse,
  ProductResponse,
  PurchaseResponse,
  SystemShowcaseResponse,
} from './dto/ecommerce.dto';

export type ConfirmPaymentServiceInput = z.input<typeof ConfirmPaymentSchema>;
export type CreateDirectStripeCheckoutServiceInput = z.input<typeof CreateDirectStripeCheckoutSchema>;

export interface ConfirmDirectStripePurchaseParams {
  purchaseId: string;
  stripeSessionId: string;
  stripePaymentIntentId?: string | null;
  amountTotalCents: number;
  currency: string;
  userId?: string;
}

interface RawProductRecord {
  id: string;
  slug: string;
  title: string;
  type: string;
  priceUsd: number;
  description: string;
  tier?: string | null;
  badge?: string | null;
  version?: string | null;
  fileSize?: string | null;
  componentCount?: number | null;
  features: unknown;
  artifactKey?: string | null;
  isActive?: boolean | null;
  stripeProductId?: string | null;
  stripePriceId?: string | null;
  createdAt: Date;
}

interface RawPurchaseRecord {
  id: string;
  userId: string;
  productId: string;
  amountUsd: number;
  status: string;
  downloadUrl: string | null;
  stripeSessionId?: string | null;
  stripePaymentIntentId?: string | null;
  createdAt: Date;
  product?: RawProductRecord | null;
}

interface RawMilestoneRecord {
  id?: string;
  orderId?: string;
  step?: number;
  title: string;
  description?: string | null;
  status?: string;
  completedAt?: Date | string | null;
  createdAt?: Date | string;
  updatedAt?: Date | string;
}

function isPrismaRecordNotFoundError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === 'P2025';
}

@Injectable()
export class EcommerceService {
  private readonly logger = new Logger(EcommerceService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(forwardRef(() => StripeService))
    private readonly stripeService?: StripeService,
  ) {}

  private parseFeatures(features: unknown): string[] {
    if (Array.isArray(features)) {
      return features.filter((item): item is string => typeof item === 'string');
    }
    if (typeof features === 'string') {
      try {
        const parsed: unknown = JSON.parse(features);
        if (Array.isArray(parsed)) {
          return parsed.filter((item): item is string => typeof item === 'string');
        }
      } catch {
        this.logger.warn('Failed to parse product features JSON string; returning empty list.');
      }
    }
    return [];
  }

  private formatProductRecord(p: RawProductRecord): ProductResponse {
    const featuresArray = this.parseFeatures(p.features);
    const validated = ProductResponseSchema.parse({
      id: p.id,
      slug: p.slug,
      title: p.title,
      type: p.type,
      priceUsd: p.priceUsd,
      description: p.description,
      tier: p.tier ?? undefined,
      badge: p.badge ?? undefined,
      version: p.version ?? undefined,
      fileSize: p.fileSize ?? null,
      componentCount: p.componentCount ?? null,
      features: featuresArray,
      artifactKey: p.artifactKey ?? undefined,
      isActive: p.isActive ?? undefined,
      stripeProductId: p.stripeProductId ?? null,
      stripePriceId: p.stripePriceId ?? null,
      createdAt: p.createdAt.toISOString(),
    });

    return {
      ...validated,
      features: featuresArray,
    };
  }

  private formatPurchaseRecord(purchase: RawPurchaseRecord): PurchaseResponse {
    const formattedProduct = purchase.product ? this.formatProductRecord(purchase.product) : undefined;
    const validated = PurchaseResponseSchema.parse({
      id: purchase.id,
      userId: purchase.userId,
      productId: purchase.productId,
      amountUsd: purchase.amountUsd,
      status: purchase.status,
      downloadUrl: purchase.downloadUrl,
      stripeSessionId: purchase.stripeSessionId ?? null,
      stripePaymentIntentId: purchase.stripePaymentIntentId ?? null,
      createdAt: purchase.createdAt.toISOString(),
      product: formattedProduct,
    });

    return {
      ...validated,
      product: formattedProduct,
    };
  }

  private formatMilestones(
    rawMilestones: unknown,
    orderId: string,
    fallbackCreatedIso: string,
  ): MilestoneResponse[] {
    let entries: RawMilestoneRecord[] = [];
    if (Array.isArray(rawMilestones)) {
      entries = rawMilestones as RawMilestoneRecord[];
    } else if (typeof rawMilestones === 'string') {
      try {
        const parsed: unknown = JSON.parse(rawMilestones);
        if (Array.isArray(parsed)) {
          entries = parsed as RawMilestoneRecord[];
        }
      } catch {
        return [];
      }
    }

    return entries.map((m, idx) =>
      MilestoneResponseSchema.parse({
        id: m.id || `m-${idx + 1}`,
        orderId: m.orderId || orderId,
        step: m.step ?? idx + 1,
        title: m.title,
        description: m.description ?? undefined,
        status: m.status || 'PENDING',
        completedAt: m.completedAt
          ? m.completedAt instanceof Date
            ? m.completedAt.toISOString()
            : String(m.completedAt)
          : undefined,
        createdAt:
          m.createdAt instanceof Date
            ? m.createdAt.toISOString()
            : m.createdAt
              ? String(m.createdAt)
              : fallbackCreatedIso,
        updatedAt:
          m.updatedAt instanceof Date
            ? m.updatedAt.toISOString()
            : m.updatedAt
              ? String(m.updatedAt)
              : fallbackCreatedIso,
      }),
    );
  }

  private computeHmac(secret: string, payload: string, encoding: 'hex' | 'base64url'): string {
    if (typeof Bun !== 'undefined' && Bun.CryptoHasher) {
      return new Bun.CryptoHasher('sha256', secret).update(payload).digest(encoding);
    }
    return createHmac('sha256', secret).update(payload).digest(encoding);
  }

  private resolveDownloadSigningSecret(): string {
    const secret = process.env.DOWNLOAD_SIGNING_SECRET?.trim();
    if (!secret) {
      this.logger.error('Missing DOWNLOAD_SIGNING_SECRET configuration — digital download URL generation denied');
      throw new Error('ConfigurationError: DOWNLOAD_SIGNING_SECRET is required');
    }
    return secret;
  }

  private resolveWebhookSigningSecret(explicitSecret?: string): string | null {
    const candidate =
      explicitSecret?.trim() ||
      process.env.PAYMENT_WEBHOOK_SECRET?.trim() ||
      process.env.STRIPE_WEBHOOK_SECRET?.trim() ||
      process.env.DOWNLOAD_SIGNING_SECRET?.trim();
    return candidate && candidate.length > 0 ? candidate : null;
  }

  private signDownloadUrl(
    purchaseId: string,
    userId: string,
    productSlug: string,
    ttlSeconds = 3600,
  ): string {
    const secret = this.resolveDownloadSigningSecret();
    const expiresAt = Date.now() + ttlSeconds * 1000;
    const payload = `${purchaseId}:${userId}:${expiresAt}`;
    const signature = this.computeHmac(secret, payload, 'base64url');
    const token = `${Buffer.from(payload).toString('base64url')}.${signature}`;
    return `https://cdn.induktr.studio/artifacts/${productSlug}.zip?token=${token}`;
  }

  issueSignedDownloadUrl(
    purchaseId: string,
    userId: string,
    productSlug: string,
    ttlSeconds = 3600,
  ): string {
    return this.signDownloadUrl(purchaseId, userId, productSlug, ttlSeconds);
  }

  async getProducts(): Promise<ProductResponse[]> {
    const products = await this.prisma.product.findMany({
      where: { isActive: true },
      orderBy: { createdAt: 'desc' },
    });

    return products.map((p) => this.formatProductRecord(p));
  }

  async getUserPurchases(userId: string): Promise<PurchaseResponse[]> {
    const purchases = await this.prisma.purchase.findMany({
      where: { userId },
      include: { product: true },
      orderBy: { createdAt: 'desc' },
    });

    return purchases.map((item) => this.formatPurchaseRecord(item));
  }

  async getUserOrders(userId: string): Promise<CustomOrderResponse[]> {
    const orders = await this.prisma.customOrder.findMany({
      where: { userId },
      include: { milestones: { orderBy: { step: 'asc' } } },
      orderBy: { createdAt: 'desc' },
    });

    return orders.map((o) => {
      const createdIso = o.createdAt.toISOString();
      const milestones = this.formatMilestones(o.milestones, o.id, createdIso);
      return {
        id: o.id,
        orderNumber: o.orderNumber,
        userId: o.userId,
        title: o.title,
        budgetUsd: o.budgetUsd,
        status: o.status,
        sprint: o.sprint ?? undefined,
        deliveryDate: o.deliveryDate ? o.deliveryDate.toISOString() : undefined,
        nextReviewDate: o.nextReviewDate ? o.nextReviewDate.toISOString() : undefined,
        milestones,
        createdAt: createdIso,
      };
    });
  }

  async createCustomOrder(userId: string, rawInput: CreateCustomOrderInput): Promise<CustomOrderResponse> {
    const input = CreateCustomOrderSchema.parse(rawInput);
    const orderNumber = `IND-${Date.now().toString(36).toUpperCase()}-${randomBytes(6).toString('hex').toUpperCase()}`;
    this.logger.log(`Generated CSPRNG order number ${orderNumber} for user ${userId}`);

    const order = await this.prisma.customOrder.create({
      data: {
        userId,
        orderNumber,
        title: input.title,
        budgetUsd: input.budgetUsd,
        status: 'PENDING',
        milestones: {
          create: [
            { step: 1, title: 'Intake & Architecture Specs', description: 'Intake and architecture specifications', status: 'IN_PROGRESS' },
            { step: 2, title: 'Prototype & Design System', description: 'Prototype and interactive design tokens', status: 'PENDING' },
            { step: 3, title: 'Full Stack Delivery & Deployment', description: 'Production staging verification and deployment', status: 'PENDING' },
          ],
        },
      },
      include: { milestones: { orderBy: { step: 'asc' } } },
    });

    const createdIso = order.createdAt.toISOString();
    const milestones = this.formatMilestones(
      (order as { milestones?: unknown }).milestones,
      order.id,
      createdIso,
    );

    return {
      id: order.id,
      orderNumber: order.orderNumber,
      userId: order.userId,
      title: order.title,
      budgetUsd: order.budgetUsd,
      status: order.status,
      sprint: order.sprint ?? undefined,
      deliveryDate: order.deliveryDate ? order.deliveryDate.toISOString() : undefined,
      nextReviewDate: order.nextReviewDate ? order.nextReviewDate.toISOString() : undefined,
      milestones,
      createdAt: createdIso,
    };
  }

  async initPurchase(userId: string, rawProductId: string): Promise<PurchaseResponse> {
    const { productId } = InitPurchaseSchema.parse({ productId: rawProductId });

    const product = await this.prisma.product.findUnique({
      where: { id: productId },
    });

    if (!product) {
      throw new NotFoundException(`Product with ID ${productId} not found`);
    }

    this.logger.log(`Initializing purchase for product ${product.slug} (${productId}) by user ${userId}`);

    const purchase = await this.prisma.purchase.create({
      data: {
        userId,
        productId,
        amountUsd: product.priceUsd,
        status: 'PENDING', // Payment gating invariant: initial purchase state must be PENDING
        downloadUrl: null, // Gated: no download URL until payment is confirmed
      },
      include: { product: true },
    });

    return this.formatPurchaseRecord({
      ...purchase,
      product: purchase.product ?? product,
    });
  }

  /**
   * Cryptographically verifies payment webhook signatures using timing-safe comparison.
   * Fails closed when no signing secret is configured (Rule 12 Anti-Replay & Fail-Fast).
   */
  verifyPaymentWebhookSignature(payload: string, signature: string, secret?: string): boolean {
    const signingSecret = this.resolveWebhookSigningSecret(secret);
    if (!signingSecret) {
      this.logger.error('Missing payment webhook signing secret — failing closed');
      return false;
    }

    try {
      const expectedHex = this.computeHmac(signingSecret, payload, 'hex');
      const expectedBuf = Buffer.from(expectedHex, 'hex');

      let sigBuf: Buffer;
      if (/^[0-9a-fA-F]{64}$/.test(signature)) {
        sigBuf = Buffer.from(signature, 'hex');
      } else if (/^[A-Za-z0-9_-]{43}={0,2}$/.test(signature)) {
        sigBuf = Buffer.from(signature, 'base64url');
      } else {
        return false;
      }

      if (sigBuf.length !== expectedBuf.length || sigBuf.length !== 32) {
        return false;
      }
      return timingSafeEqual(sigBuf, expectedBuf);
    } catch {
      return false;
    }
  }

  private async ensurePaidDownloadUrl(purchase: RawPurchaseRecord & { product: RawProductRecord }): Promise<PurchaseResponse> {
    let downloadUrl = purchase.downloadUrl;
    if (!downloadUrl) {
      downloadUrl = this.signDownloadUrl(purchase.id, purchase.userId, purchase.product.slug, 3600);
      await this.prisma.purchase.update({
        where: { id: purchase.id },
        data: { downloadUrl },
      });
    }
    return this.formatPurchaseRecord({ ...purchase, downloadUrl });
  }

  /**
   * Confirms payment for a digital product purchase.
   * Validates gateway signature, guards against underpayment & cross-purchase replay tampering,
   * atomically transitions order status from PENDING to PAID with P2025 race recovery,
   * generates signed download credentials, and writes transactional audit telemetry.
   */
  async confirmPurchasePayment(rawInput: ConfirmPaymentServiceInput): Promise<PurchaseResponse> {
    const input = ConfirmPaymentSchema.parse(rawInput);

    const purchase = await this.prisma.purchase.findUnique({
      where: { id: input.purchaseId },
      include: { product: true },
    });

    if (!purchase) {
      throw new NotFoundException(`Purchase with ID ${input.purchaseId} not found`);
    }

    // Reject terminal cancelled orders before any signature/amount processing
    if (purchase.status === 'CANCELLED') {
      this.logger.warn(`[SECURITY_AUDIT:CANCELLED_ORDER_CONFIRMATION] Rejected payment confirmation for cancelled purchase ${purchase.id}`);
      throw new UnauthorizedException('Cannot confirm payment for a cancelled purchase');
    }

    // Idempotency: If already confirmed as PAID or DELIVERED, return existing valid state
    if (purchase.status === 'PAID' || purchase.status === 'DELIVERED') {
      this.logger.log(`Purchase ${purchase.id} is already confirmed as ${purchase.status} (idempotent replay)`);
      return this.ensurePaidDownloadUrl(purchase);
    }

    // Price Verification: Prevent underpayment tampering
    if (input.amountPaidUsd !== undefined && input.amountPaidUsd < purchase.amountUsd) {
      this.logger.error(
        `[SECURITY_AUDIT:UNDERPAYMENT_VIOLATION] Purchase ${purchase.id}: paid $${input.amountPaidUsd} < required $${purchase.amountUsd}`,
      );
      throw new UnauthorizedException('Payment verification failed: underpayment detected');
    }

    // Cross-Purchase Signature Replay Prevention: custom payloads must bind to both purchaseId and transactionId
    if (
      input.payload !== undefined &&
      (!input.payload.includes(purchase.id) || !input.payload.includes(input.transactionId))
    ) {
      this.logger.warn(
        `[SECURITY_AUDIT:PAYLOAD_BINDING_MISMATCH] Custom payload failed purchase/transaction binding for purchase ${purchase.id}`,
      );
      throw new UnauthorizedException('Payment verification failed: payload binding mismatch');
    }

    const payloadToCheck =
      input.payload || `${purchase.id}:${input.transactionId}:${purchase.amountUsd}`;

    const isMockAllowed =
      input.provider === 'MOCK' &&
      input.signature === 'mock_sig_pass' &&
      (process.env.NODE_ENV === 'test' ||
        (process.env.NODE_ENV === 'development' && process.env.ALLOW_MOCK_PAYMENT === 'true'));

    let isSignatureValid = false;
    if (isMockAllowed) {
      isSignatureValid = true;
    } else {
      const webhookSecret = this.resolveWebhookSigningSecret();
      if (!webhookSecret) {
        this.logger.error(
          `[SECURITY_AUDIT:MISSING_PAYMENT_SECRET] Payment webhook secret unconfigured for purchase ${purchase.id}`,
        );
        throw new UnauthorizedException('Payment gateway signing secret is not configured');
      }
      isSignatureValid = this.verifyPaymentWebhookSignature(
        payloadToCheck,
        input.signature,
        webhookSecret,
      );
    }

    if (!isSignatureValid) {
      this.logger.warn(
        `[SECURITY_AUDIT:PAYMENT_SIGNATURE_FAILURE] Invalid payment signature for purchase ${purchase.id}, provider=${input.provider}`,
      );
      throw new UnauthorizedException('Invalid payment gateway cryptographic signature');
    }

    // Generate secure signed download credential via unified fail-fast helper (24-hour window)
    const generatedDownloadUrl = this.signDownloadUrl(
      purchase.id,
      purchase.userId,
      purchase.product.slug,
      3600 * 24,
    );

    // Atomically transition purchase from PENDING -> PAID; recover gracefully if concurrent webhook won
    let updatedPurchase: RawPurchaseRecord & { product: RawProductRecord };
    try {
      updatedPurchase = await this.prisma.purchase.update({
        where: { id: purchase.id, status: 'PENDING' },
        data: {
          status: 'PAID',
          downloadUrl: generatedDownloadUrl,
        },
        include: { product: true },
      });
    } catch (err: unknown) {
      if (isPrismaRecordNotFoundError(err)) {
        const latest = await this.prisma.purchase.findUnique({
          where: { id: purchase.id },
          include: { product: true },
        });
        if (latest && (latest.status === 'PAID' || latest.status === 'DELIVERED')) {
          this.logger.log(`Purchase ${purchase.id} concurrently transitioned to ${latest.status} (P2025 race recovery)`);
          return this.ensurePaidDownloadUrl(latest);
        }
        throw new UnauthorizedException('Purchase state transition conflict');
      }
      throw err;
    }

    // Write transactional audit log to notificationLog
    try {
      if (this.prisma.notificationLog) {
        await this.prisma.notificationLog.create({
          data: {
            channel: 'PAYMENT_GATEWAY',
            recipient: purchase.userId,
            payload: {
              purchaseId: purchase.id,
              transactionId: input.transactionId,
              provider: input.provider,
              amountUsd: purchase.amountUsd,
              productId: purchase.productId,
              productSlug: purchase.product.slug,
              confirmedAt: new Date().toISOString(),
            },
            delivered: true,
            attempts: 1,
          },
        });
      }
    } catch (auditErr) {
      this.logger.warn(
        `Failed to record transactional audit log for purchase ${purchase.id}`,
        auditErr,
      );
    }

    this.logger.log(
      `[AUDIT:PAYMENT_CONFIRMED] Purchase ${purchase.id} transitioned to PAID via ${input.provider} (tx=${input.transactionId})`,
    );

    return this.formatPurchaseRecord(updatedPurchase);
  }

  /**
   * Creates a direct Stripe Checkout session for a single digital product without touching Virtual Wallet.
   */
  async createDirectStripeCheckout(
    userId: string,
    rawInput: CreateDirectStripeCheckoutServiceInput,
  ): Promise<DirectStripeCheckoutResponse> {
    const input = CreateDirectStripeCheckoutSchema.parse(rawInput);

    if (!this.stripeService) {
      throw new UnauthorizedException('Stripe service is unavailable');
    }

    const product = await this.prisma.product.findFirst({
      where: {
        isActive: true,
        OR: [{ id: input.productId }, { slug: input.productId }],
      },
    });

    if (!product) {
      throw new NotFoundException(`Active product "${input.productId}" not found`);
    }

    const priceCents = Math.round(product.priceUsd * 100);
    if (!Number.isFinite(priceCents) || priceCents <= 0) {
      throw new BadRequestException(`Product "${product.slug}" has invalid price`);
    }

    const purchase = await this.prisma.purchase.create({
      data: {
        userId,
        productId: product.id,
        amountUsd: product.priceUsd,
        status: 'PENDING',
        downloadUrl: null,
      },
      include: { product: true },
    });

    const session = await this.stripeService.createDirectProductCheckoutSession({
      productId: product.id,
      productTitle: product.title,
      productSlug: product.slug,
      productType: product.type,
      priceCents,
      stripePriceId: product.stripePriceId,
      userId,
      purchaseId: purchase.id,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
      idempotencyKey: input.idempotencyKey,
    });

    return DirectStripeCheckoutResponseSchema.parse({
      purchaseId: purchase.id,
      sessionId: session.id,
      checkoutUrl: session.url,
      amountCents: session.amountTotal ?? priceCents,
      currency: (session.currency ?? 'usd').toUpperCase(),
      status: 'PENDING',
    });
  }

  /**
   * Confirms a direct Stripe Checkout purchase (from webhook or return-URL sync)
   * without interacting with Virtual Wallet balances.
   */
  async confirmDirectStripePurchase(
    params: ConfirmDirectStripePurchaseParams,
  ): Promise<PurchaseResponse> {
    const purchase = await this.prisma.purchase.findUnique({
      where: { id: params.purchaseId },
      include: { product: true },
    });

    if (!purchase) {
      throw new NotFoundException(`Purchase with ID ${params.purchaseId} not found`);
    }

    if (purchase.status === 'CANCELLED') {
      this.logger.warn(
        `[SECURITY_AUDIT:CANCELLED_ORDER_CONFIRMATION] Rejected direct Stripe confirmation for cancelled purchase ${purchase.id}`,
      );
      throw new UnauthorizedException('Cannot confirm payment for a cancelled purchase');
    }

    if (params.userId && params.userId !== purchase.userId) {
      this.logger.warn(
        `[SECURITY_AUDIT:DIRECT_PURCHASE_USER_MISMATCH] Purchase ${purchase.id}: expected user ${purchase.userId}, got ${params.userId}`,
      );
      throw new UnauthorizedException('Direct purchase user mismatch');
    }

    if (purchase.status === 'PAID' || purchase.status === 'DELIVERED') {
      this.logger.log(
        `Direct purchase ${purchase.id} is already confirmed as ${purchase.status} (idempotent replay)`,
      );
      return this.ensurePaidDownloadUrl(purchase);
    }

    if (params.currency.toLowerCase() !== 'usd') {
      this.logger.warn(
        `[SECURITY_AUDIT:CURRENCY_MISMATCH] Direct purchase ${purchase.id}: expected usd, got ${params.currency}`,
      );
      throw new UnauthorizedException('Unsupported payment currency');
    }

    const requiredCents = Math.round(purchase.amountUsd * 100);
    if (params.amountTotalCents < requiredCents) {
      this.logger.error(
        `[SECURITY_AUDIT:UNDERPAYMENT_VIOLATION] Direct purchase ${purchase.id}: paid ${params.amountTotalCents} cents < required ${requiredCents} cents`,
      );
      throw new UnauthorizedException('Payment verification failed: underpayment detected');
    }

    const generatedDownloadUrl = this.signDownloadUrl(
      purchase.id,
      purchase.userId,
      purchase.product.slug,
      3600 * 24,
    );

    let updatedPurchase: RawPurchaseRecord & { product: RawProductRecord };
    try {
      updatedPurchase = await this.prisma.purchase.update({
        where: { id: purchase.id, status: 'PENDING' },
        data: {
          status: 'PAID',
          downloadUrl: generatedDownloadUrl,
          stripeSessionId: params.stripeSessionId,
          stripePaymentIntentId: params.stripePaymentIntentId ?? null,
        },
        include: { product: true },
      });
    } catch (err: unknown) {
      if (isPrismaRecordNotFoundError(err)) {
        const latest = await this.prisma.purchase.findUnique({
          where: { id: purchase.id },
          include: { product: true },
        });
        if (latest && (latest.status === 'PAID' || latest.status === 'DELIVERED')) {
          this.logger.log(
            `Direct purchase ${purchase.id} concurrently transitioned to ${latest.status} (P2025 race recovery)`,
          );
          return this.ensurePaidDownloadUrl(latest);
        }
        throw new UnauthorizedException('Purchase state transition conflict');
      }
      throw err;
    }

    try {
      if (this.prisma.notificationLog) {
        await this.prisma.notificationLog.create({
          data: {
            channel: 'STRIPE_DIRECT_PURCHASE',
            recipient: purchase.userId,
            payload: {
              purchaseId: purchase.id,
              stripeSessionId: params.stripeSessionId,
              amountTotalCents: params.amountTotalCents,
              currency: params.currency.toLowerCase(),
              productId: purchase.productId,
              productSlug: purchase.product.slug,
              confirmedAt: new Date().toISOString(),
            },
            delivered: true,
            attempts: 1,
          },
        });
      }
    } catch (auditErr) {
      this.logger.warn(
        `Failed to record STRIPE_DIRECT_PURCHASE audit log for purchase ${purchase.id}`,
        auditErr,
      );
    }

    this.logger.log(
      `[AUDIT:DIRECT_PURCHASE_CONFIRMED] Purchase ${purchase.id} transitioned to PAID via Stripe session ${params.stripeSessionId}`,
    );

    return this.formatPurchaseRecord(updatedPurchase);
  }

  /**
   * Verifies a Stripe Checkout session on return and idempotently settles the direct product purchase.
   */
  async syncDirectStripePurchase(
    userId: string,
    sessionId: string,
    purchaseId?: string | null,
  ): Promise<PurchaseResponse> {
    if (!this.stripeService) {
      throw new UnauthorizedException('Stripe service is unavailable');
    }

    const session = await this.stripeService.retrieveCheckoutSession(sessionId);

    if (session.paymentStatus !== 'paid') {
      throw new UnauthorizedException(
        `Stripe checkout session ${sessionId} is not paid (status=${session.paymentStatus})`,
      );
    }

    if (session.metadata.flow !== 'DIRECT_PURCHASE') {
      throw new UnauthorizedException('Stripe session is not a direct product purchase');
    }

    const resolvedPurchaseId = purchaseId?.trim() || session.metadata?.purchaseId;
    if (!resolvedPurchaseId) {
      throw new UnauthorizedException('Stripe session is missing purchaseId metadata');
    }

    if (purchaseId?.trim() && session.metadata.purchaseId !== purchaseId.trim()) {
      throw new UnauthorizedException('Stripe session purchaseId mismatch');
    }

    if (session.metadata.userId && session.metadata.userId !== userId) {
      throw new UnauthorizedException('Stripe session userId mismatch');
    }

    let amountTotalCents = session.amountTotal ?? 0;
    if (
      session.amountTotal === null &&
      sessionId.startsWith('cs_test_sandbox_direct_') &&
      process.env.NODE_ENV !== 'production' &&
      process.env.ALLOW_MOCK_PAYMENT === 'true'
    ) {
      const existing = await this.prisma.purchase.findUnique({ where: { id: resolvedPurchaseId } });
      if (existing) {
        amountTotalCents = Math.round(existing.amountUsd * 100);
      }
    }

    return this.confirmDirectStripePurchase({
      purchaseId: resolvedPurchaseId,
      stripeSessionId: session.id,
      stripePaymentIntentId: session.paymentIntentId,
      amountTotalCents,
      currency: session.currency ?? 'usd',
      userId,
    });
  }

  async generateDigitalDownloadUrl(purchaseId: string, userId: string): Promise<string> {
    const purchase = await this.prisma.purchase.findFirst({
      where: { id: purchaseId, userId, status: 'PAID' },
      include: { product: true },
    });

    if (!purchase) {
      throw new NotFoundException('Paid purchase not found or unauthorized');
    }

    const url = this.signDownloadUrl(purchase.id, userId, purchase.product.slug, 3600);
    this.logger.log(`Generated secure presigned URL for purchase ${purchase.id}`);
    return url;
  }

  async getSystemShowcases(): Promise<SystemShowcaseResponse[]> {
    const showcases = await this.prisma.systemShowcase.findMany({
      where: { isActive: true },
      orderBy: { sortOrder: 'asc' },
    });

    return showcases.map((s) =>
      SystemShowcaseResponseSchema.parse({
        id: s.id,
        slug: s.slug,
        number: s.number,
        category: s.category,
        title: s.title,
        tagline: s.tagline,
        description: s.description,
        topology: typeof s.topology === 'string' ? s.topology : JSON.stringify(s.topology),
        metrics: typeof s.metrics === 'string' ? s.metrics : JSON.stringify(s.metrics),
        recentLog: s.recentLog,
        sortOrder: s.sortOrder,
        isActive: s.isActive,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
      }),
    );
  }
}
