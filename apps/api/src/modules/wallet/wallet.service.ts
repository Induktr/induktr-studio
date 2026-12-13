import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  CreateStripeTopUpSchema,
  PaymentProviderSchema,
  ProductResponseSchema,
  PurchaseResponseSchema,
  PurchaseWithWalletSchema,
  StripeCheckoutSessionResponseSchema,
  WalletSummarySchema,
  WalletTransactionResponseSchema,
  WalletTxStatusSchema,
  WalletTxTypeSchema,
} from '@induktr/contracts';
import type { ProductResponse } from '../ecommerce/dto/ecommerce.dto';
import { EcommerceService } from '../ecommerce/ecommerce.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  type CreateStripeTopUpInput,
  type PurchaseWithWalletInput,
  type StripeCheckoutSessionResponse,
  type WalletPurchaseOutcomeResponse,
  type WalletSummaryResponse,
  type WalletTransactionResponse,
} from './dto/wallet.dto';
import { StripeService } from './stripe.service';

interface RawWalletTransactionRecord {
  id: string;
  walletId: string;
  type: string;
  status: string;
  amountCents: number;
  balanceAfterCents: number | null;
  provider: string;
  stripeSessionId: string | null;
  stripePaymentIntentId: string | null;
  idempotencyKey: string | null;
  purchaseId: string | null;
  description: string;
  metadata?: unknown;
  createdAt: Date;
}

interface RawWalletRecord {
  id: string;
  userId: string;
  balanceCents: number;
  lifetimeDepositedCents: number;
  lifetimeSpentCents: number;
  currency: string;
  updatedAt: Date;
  transactions?: RawWalletTransactionRecord[];
}

function isPrismaUniqueConstraintError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === 'P2002';
}

function extractStringMeta(metadata: unknown, key: string): string | undefined {
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) {
    return undefined;
  }
  const value = (metadata as Record<string, unknown>)[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripeService: StripeService,
    private readonly ecommerceService: EcommerceService,
  ) {}

  private formatTransaction(tx: RawWalletTransactionRecord): WalletTransactionResponse {
    const providerResult = PaymentProviderSchema.safeParse(tx.provider);
    return WalletTransactionResponseSchema.parse({
      id: tx.id,
      walletId: tx.walletId,
      type: WalletTxTypeSchema.parse(tx.type),
      status: WalletTxStatusSchema.parse(tx.status),
      amountCents: tx.amountCents,
      balanceAfterCents: tx.balanceAfterCents,
      provider: providerResult.success ? providerResult.data : 'WALLET',
      stripeSessionId: tx.stripeSessionId,
      stripePaymentIntentId: tx.stripePaymentIntentId,
      idempotencyKey: tx.idempotencyKey,
      purchaseId: tx.purchaseId,
      description: tx.description,
      createdAt: tx.createdAt.toISOString(),
    });
  }

  private formatWalletSummary(wallet: RawWalletRecord): WalletSummaryResponse {
    const transactions = (wallet.transactions ?? []).map((tx) => this.formatTransaction(tx));
    return WalletSummarySchema.parse({
      id: wallet.id,
      userId: wallet.userId,
      balanceCents: wallet.balanceCents,
      balanceUsd: Number((wallet.balanceCents / 100).toFixed(2)),
      lifetimeDepositedCents: wallet.lifetimeDepositedCents,
      lifetimeSpentCents: wallet.lifetimeSpentCents,
      currency: wallet.currency,
      transactions,
      updatedAt: wallet.updatedAt.toISOString(),
    });
  }

  private formatPurchaseOutcome(params: {
    purchase: {
      id: string;
      userId: string;
      productId: string;
      amountUsd: number;
      status: string;
      downloadUrl: string | null;
      createdAt: Date;
    };
    product: {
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
      createdAt: Date;
    };
    wallet: WalletSummaryResponse;
    transaction: RawWalletTransactionRecord;
  }): WalletPurchaseOutcomeResponse {
    const featuresArray = Array.isArray(params.product.features)
      ? params.product.features.filter((x): x is string => typeof x === 'string')
      : [];

    const validatedProduct = ProductResponseSchema.parse({
      id: params.product.id,
      slug: params.product.slug,
      title: params.product.title,
      type: params.product.type,
      priceUsd: params.product.priceUsd,
      description: params.product.description,
      tier: params.product.tier ?? undefined,
      badge: params.product.badge ?? undefined,
      version: params.product.version ?? undefined,
      fileSize: params.product.fileSize ?? null,
      componentCount: params.product.componentCount ?? null,
      features: featuresArray,
      artifactKey: params.product.artifactKey ?? undefined,
      isActive: params.product.isActive ?? undefined,
      createdAt: params.product.createdAt.toISOString(),
    });

    const formattedProduct: ProductResponse = {
      ...validatedProduct,
      features: featuresArray,
    };

    const validatedPurchase = PurchaseResponseSchema.parse({
      id: params.purchase.id,
      userId: params.purchase.userId,
      productId: params.purchase.productId,
      amountUsd: params.purchase.amountUsd,
      status: params.purchase.status,
      downloadUrl: params.purchase.downloadUrl,
      createdAt: params.purchase.createdAt.toISOString(),
      product: formattedProduct,
    });

    return {
      purchase: {
        ...validatedPurchase,
        product: formattedProduct,
      },
      wallet: params.wallet,
      transaction: this.formatTransaction(params.transaction),
    };
  }

  async getOrCreateWallet(userId: string): Promise<WalletSummaryResponse> {
    const existing = await this.prisma.wallet.findUnique({
      where: { userId },
      include: {
        transactions: {
          orderBy: { createdAt: 'desc' },
          take: 25,
        },
      },
    });

    if (existing) {
      return this.formatWalletSummary(existing);
    }

    try {
      const created = await this.prisma.wallet.create({
        data: {
          userId,
          balanceCents: 0,
          lifetimeDepositedCents: 0,
          lifetimeSpentCents: 0,
          currency: 'USD',
        },
        include: {
          transactions: {
            orderBy: { createdAt: 'desc' },
            take: 25,
          },
        },
      });
      return this.formatWalletSummary(created);
    } catch (err: unknown) {
      if (isPrismaUniqueConstraintError(err)) {
        const raced = await this.prisma.wallet.findUnique({
          where: { userId },
          include: {
            transactions: {
              orderBy: { createdAt: 'desc' },
              take: 25,
            },
          },
        });
        if (raced) {
          return this.formatWalletSummary(raced);
        }
      }
      throw err;
    }
  }

  async createStripeTopUpSession(
    userId: string,
    rawInput: CreateStripeTopUpInput,
  ): Promise<StripeCheckoutSessionResponse> {
    const input = CreateStripeTopUpSchema.parse(rawInput);
    const amountCents = Math.round(input.amountUsd * 100);

    if (input.idempotencyKey) {
      const existingTx = await this.prisma.walletTransaction.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
        include: { wallet: true },
      });

      if (existingTx) {
        if (existingTx.wallet.userId !== userId) {
          throw new UnauthorizedException('Idempotency key belongs to a different user');
        }
        const existingCheckoutUrl = extractStringMeta(existingTx.metadata, 'checkoutUrl');
        if (existingTx.stripeSessionId && existingCheckoutUrl) {
          return StripeCheckoutSessionResponseSchema.parse({
            sessionId: existingTx.stripeSessionId,
            checkoutUrl: existingCheckoutUrl,
            amountCents: existingTx.amountCents,
            currency: existingTx.wallet.currency,
            transactionId: existingTx.id,
            status: WalletTxStatusSchema.parse(existingTx.status),
          });
        }
      }
    }

    const wallet = await this.getOrCreateWallet(userId);

    const txRecord = await this.prisma.walletTransaction.create({
      data: {
        walletId: wallet.id,
        type: 'DEPOSIT',
        status: 'PENDING',
        amountCents,
        provider: 'STRIPE',
        idempotencyKey: input.idempotencyKey ?? null,
        description: `Stripe Wallet Top-Up ($${(amountCents / 100).toFixed(2)})`,
        metadata: { userId },
      },
    });

    try {
      const session = await this.stripeService.createCheckoutSession({
        amountCents,
        currency: 'usd',
        userId,
        walletId: wallet.id,
        walletTransactionId: txRecord.id,
        successUrl: input.successUrl,
        cancelUrl: input.cancelUrl,
        idempotencyKey: input.idempotencyKey,
      });

      await this.prisma.walletTransaction.update({
        where: { id: txRecord.id },
        data: {
          stripeSessionId: session.id,
          metadata: {
            userId,
            checkoutUrl: session.url,
          },
        },
      });

      return StripeCheckoutSessionResponseSchema.parse({
        sessionId: session.id,
        checkoutUrl: session.url,
        amountCents,
        currency: wallet.currency,
        transactionId: txRecord.id,
        status: 'PENDING',
      });
    } catch (err: unknown) {
      await this.prisma.walletTransaction
        .updateMany({
          where: { id: txRecord.id, status: 'PENDING' },
          data: { status: 'FAILED' },
        })
        .catch(() => undefined);
      throw err;
    }
  }

  async creditWalletFromStripeWebhook(params: {
    stripeSessionId: string;
    stripePaymentIntentId?: string | null;
    amountTotalCents: number;
    currency: string;
    walletTransactionId?: string;
    expectedUserId?: string;
  }): Promise<WalletSummaryResponse> {
    return this.prisma.$transaction(async (tx) => {
      const txRecord = await tx.walletTransaction.findFirst({
        where: params.walletTransactionId
          ? {
              OR: [
                { stripeSessionId: params.stripeSessionId },
                { id: params.walletTransactionId },
              ],
            }
          : { stripeSessionId: params.stripeSessionId },
        include: { wallet: true },
      });

      if (!txRecord) {
        throw new NotFoundException(
          `WalletTransaction not found for Stripe session ${params.stripeSessionId}`,
        );
      }

      if (params.expectedUserId && txRecord.wallet.userId !== params.expectedUserId) {
        throw new UnauthorizedException('Stripe session user mismatch');
      }

      if (params.currency.toLowerCase() !== 'usd') {
        throw new UnauthorizedException(
          `Unsupported Stripe settlement currency: ${params.currency}`,
        );
      }

      if (params.amountTotalCents < txRecord.amountCents) {
        this.logger.error(
          `[SECURITY_AUDIT:STRIPE_UNDERPAYMENT] Tx ${txRecord.id}: paid ${params.amountTotalCents}c < required ${txRecord.amountCents}c`,
        );
        throw new UnauthorizedException('Stripe payment verification failed: underpayment detected');
      }

      const transition = await tx.walletTransaction.updateMany({
        where: { id: txRecord.id, status: 'PENDING' },
        data: {
          status: 'COMPLETED',
          stripeSessionId: params.stripeSessionId,
          stripePaymentIntentId: params.stripePaymentIntentId ?? undefined,
        },
      });

      if (transition.count === 0) {
        const currentWallet = await tx.wallet.findUnique({
          where: { id: txRecord.walletId },
          include: {
            transactions: {
              orderBy: { createdAt: 'desc' },
              take: 25,
            },
          },
        });
        if (!currentWallet) {
          throw new NotFoundException(`Wallet ${txRecord.walletId} not found`);
        }
        return this.formatWalletSummary(currentWallet);
      }

      const updatedWallet = await tx.wallet.update({
        where: { id: txRecord.walletId },
        data: {
          balanceCents: { increment: txRecord.amountCents },
          lifetimeDepositedCents: { increment: txRecord.amountCents },
        },
      });

      await tx.walletTransaction.update({
        where: { id: txRecord.id },
        data: {
          balanceAfterCents: updatedWallet.balanceCents,
        },
      });

      if (tx.notificationLog) {
        await tx.notificationLog.create({
          data: {
            channel: 'STRIPE_WALLET_WEBHOOK',
            recipient: txRecord.wallet.userId,
            payload: {
              walletId: txRecord.walletId,
              transactionId: txRecord.id,
              stripeSessionId: params.stripeSessionId,
              stripePaymentIntentId: params.stripePaymentIntentId ?? null,
              amountCents: txRecord.amountCents,
              balanceAfterCents: updatedWallet.balanceCents,
              creditedAt: new Date().toISOString(),
            },
            delivered: true,
            attempts: 1,
          },
        });
      }

      const walletWithTx = await tx.wallet.findUnique({
        where: { id: txRecord.walletId },
        include: {
          transactions: {
            orderBy: { createdAt: 'desc' },
            take: 25,
          },
        },
      });

      return this.formatWalletSummary(walletWithTx ?? { ...updatedWallet, transactions: [] });
    });
  }

  async markStripeTopUpFailed(params: {
    stripeSessionId?: string;
    stripePaymentIntentId?: string;
    walletTransactionId?: string;
    status: 'FAILED' | 'CANCELLED';
    reason: string;
  }): Promise<void> {
    const orFilters: Array<{
      id?: string;
      stripeSessionId?: string;
      stripePaymentIntentId?: string;
    }> = [];
    if (params.walletTransactionId) {
      orFilters.push({ id: params.walletTransactionId });
    }
    if (params.stripeSessionId) {
      orFilters.push({ stripeSessionId: params.stripeSessionId });
    }
    if (params.stripePaymentIntentId) {
      orFilters.push({ stripePaymentIntentId: params.stripePaymentIntentId });
    }
    if (orFilters.length === 0) {
      return;
    }

    const txRecord = await this.prisma.walletTransaction.findFirst({
      where: { OR: orFilters },
    });
    if (!txRecord) {
      return;
    }

    await this.prisma.walletTransaction.updateMany({
      where: { id: txRecord.id, status: 'PENDING' },
      data: {
        status: params.status,
      },
    });
    this.logger.log(`Marked wallet transaction ${txRecord.id} as ${params.status}: ${params.reason}`);
  }

  async syncStripeTopUpSession(userId: string, sessionId: string): Promise<WalletSummaryResponse> {
    const session = await this.stripeService.retrieveCheckoutSession(sessionId);

    if (session.metadata.userId && session.metadata.userId !== userId) {
      throw new UnauthorizedException('Stripe session does not belong to current user');
    }

    const txRecord = await this.prisma.walletTransaction.findFirst({
      where: session.metadata.walletTransactionId
        ? {
            OR: [
              { stripeSessionId: sessionId },
              { id: session.metadata.walletTransactionId },
            ],
          }
        : { stripeSessionId: sessionId },
      include: { wallet: true },
    });

    if (!txRecord) {
      throw new NotFoundException(`Wallet top-up transaction not found for session ${sessionId}`);
    }

    if (txRecord.wallet.userId !== userId) {
      throw new UnauthorizedException('Wallet transaction does not belong to current user');
    }

    if (session.paymentStatus === 'paid') {
      return this.creditWalletFromStripeWebhook({
        stripeSessionId: session.id,
        stripePaymentIntentId: session.paymentIntentId,
        amountTotalCents: session.amountTotal ?? txRecord.amountCents,
        currency: session.currency ?? 'usd',
        walletTransactionId: txRecord.id,
        expectedUserId: userId,
      });
    }

    return this.getOrCreateWallet(userId);
  }

  async purchaseWithWallet(
    userId: string,
    rawInput: PurchaseWithWalletInput,
  ): Promise<WalletPurchaseOutcomeResponse> {
    const input = PurchaseWithWalletSchema.parse(rawInput);

    const product = await this.prisma.product.findFirst({
      where: {
        OR: [{ id: input.productId }, { slug: input.productId }],
        isActive: true,
      },
    });

    if (!product) {
      throw new NotFoundException(`Active product ${input.productId} not found`);
    }

    const priceCents = Math.round(product.priceUsd * 100);

    if (input.idempotencyKey) {
      const existingTx = await this.prisma.walletTransaction.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
        include: { wallet: true },
      });

      if (existingTx) {
        if (existingTx.wallet.userId !== userId) {
          throw new UnauthorizedException('Idempotency key belongs to a different user');
        }
        if (existingTx.purchaseId) {
          const existingPurchase = await this.prisma.purchase.findUnique({
            where: { id: existingTx.purchaseId },
            include: { product: true },
          });
          if (existingPurchase) {
            const walletSummary = await this.getOrCreateWallet(userId);
            return this.formatPurchaseOutcome({
              purchase: existingPurchase,
              product: existingPurchase.product ?? product,
              wallet: walletSummary,
              transaction: existingTx,
            });
          }
        }
      }
    }

    const walletSummary = await this.getOrCreateWallet(userId);

    return this.prisma.$transaction(async (tx) => {
      const debitResult = await tx.wallet.updateMany({
        where: {
          id: walletSummary.id,
          balanceCents: { gte: priceCents },
        },
        data: {
          balanceCents: { decrement: priceCents },
          lifetimeSpentCents: { increment: priceCents },
        },
      });

      if (debitResult.count === 0) {
        throw new BadRequestException('Insufficient Induktr Studio Wallet balance');
      }

      const updatedWallet = await tx.wallet.findUnique({
        where: { id: walletSummary.id },
      });

      if (!updatedWallet) {
        throw new NotFoundException(`Wallet ${walletSummary.id} not found`);
      }

      const purchaseId = randomUUID();
      const downloadUrl = this.ecommerceService.issueSignedDownloadUrl(
        purchaseId,
        userId,
        product.slug,
        3600 * 24,
      );

      const purchase = await tx.purchase.create({
        data: {
          id: purchaseId,
          userId,
          productId: product.id,
          amountUsd: product.priceUsd,
          status: 'PAID',
          downloadUrl,
        },
        include: { product: true },
      });

      const walletTx = await tx.walletTransaction.create({
        data: {
          walletId: walletSummary.id,
          type: 'PURCHASE',
          status: 'COMPLETED',
          amountCents: priceCents,
          balanceAfterCents: updatedWallet.balanceCents,
          provider: 'WALLET',
          idempotencyKey: input.idempotencyKey ?? null,
          purchaseId: purchase.id,
          description: `Purchased ${product.title}`,
          metadata: {
            productId: product.id,
            productSlug: product.slug,
          },
        },
      });

      if (tx.notificationLog) {
        await tx.notificationLog.create({
          data: {
            channel: 'WALLET_PURCHASE',
            recipient: userId,
            payload: {
              purchaseId: purchase.id,
              walletId: walletSummary.id,
              walletTransactionId: walletTx.id,
              productId: product.id,
              productSlug: product.slug,
              amountCents: priceCents,
              balanceAfterCents: updatedWallet.balanceCents,
              purchasedAt: new Date().toISOString(),
            },
            delivered: true,
            attempts: 1,
          },
        });
      }

      const refreshedWallet = await tx.wallet.findUnique({
        where: { id: walletSummary.id },
        include: {
          transactions: {
            orderBy: { createdAt: 'desc' },
            take: 25,
          },
        },
      });

      return this.formatPurchaseOutcome({
        purchase,
        product: purchase.product ?? product,
        wallet: this.formatWalletSummary(refreshedWallet ?? { ...updatedWallet, transactions: [walletTx] }),
        transaction: walletTx,
      });
    });
  }
}
