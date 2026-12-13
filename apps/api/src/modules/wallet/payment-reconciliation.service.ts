import { Injectable, Logger } from '@nestjs/common';
import { PaymentSyncSnapshotSchema } from '@induktr/contracts';
import { EcommerceService } from '../ecommerce/ecommerce.service';
import { PrismaService } from '../prisma/prisma.service';
import type { PaymentSyncSnapshotResponse } from './dto/wallet.dto';
import { StripeService } from './stripe.service';
import { WalletService } from './wallet.service';

const SANDBOX_SESSION_PREFIX = 'cs_test_sandbox_';

function isLiveStripeSessionId(sessionId: string | null | undefined): sessionId is string {
  return typeof sessionId === 'string' && sessionId.length > 0 && !sessionId.startsWith(SANDBOX_SESSION_PREFIX);
}

@Injectable()
export class PaymentReconciliationService {
  private readonly logger = new Logger(PaymentReconciliationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripeService: StripeService,
    private readonly walletService: WalletService,
    private readonly ecommerceService: EcommerceService,
  ) {}

  /**
   * Reconciles all open PENDING non-sandbox Stripe Checkout sessions (wallet deposits and
   * direct product purchases) for a user against Stripe's live session status, then computes
   * a canonical integer-cent payment snapshot from the Postgres ledger.
   */
  async reconcileUserPaymentState(
    userId: string,
    clientKnownSpendCents?: number | null,
  ): Promise<PaymentSyncSnapshotResponse> {
    const [rawPendingDeposits, rawPendingPurchases] = await Promise.all([
      this.prisma.walletTransaction.findMany({
        where: {
          wallet: { userId },
          type: 'DEPOSIT',
          status: 'PENDING',
          stripeSessionId: { not: null },
          NOT: { stripeSessionId: { startsWith: SANDBOX_SESSION_PREFIX } },
        },
      }),
      this.prisma.purchase.findMany({
        where: {
          userId,
          status: 'PENDING',
          stripeSessionId: { not: null },
          NOT: { stripeSessionId: { startsWith: SANDBOX_SESSION_PREFIX } },
        },
      }),
    ]);

    const pendingDeposits = rawPendingDeposits.filter((tx) => isLiveStripeSessionId(tx.stripeSessionId));
    const pendingPurchases = rawPendingPurchases.filter((p) => isLiveStripeSessionId(p.stripeSessionId));

    let settledNowCount = 0;
    let resolvedPendingCount = 0;

    for (const tx of pendingDeposits) {
      const sessionId = tx.stripeSessionId;
      if (!isLiveStripeSessionId(sessionId)) continue;

      try {
        const session = await this.stripeService.retrieveCheckoutSession(sessionId);

        if (session.paymentStatus === 'paid') {
          await this.walletService.creditWalletFromStripeWebhook({
            stripeSessionId: session.id,
            stripePaymentIntentId: session.paymentIntentId,
            amountTotalCents: session.amountTotal ?? tx.amountCents,
            currency: session.currency ?? 'usd',
            walletTransactionId: tx.id,
            expectedUserId: userId,
          });
          settledNowCount += 1;
          resolvedPendingCount += 1;
        } else if (session.status === 'expired') {
          await this.prisma.walletTransaction.updateMany({
            where: { id: tx.id, status: 'PENDING' },
            data: { status: 'CANCELLED' },
          });
          resolvedPendingCount += 1;
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `Gracefully skipped Stripe reconciliation for pending deposit ${tx.id} (${sessionId}): ${message}`,
        );
      }
    }

    for (const purchase of pendingPurchases) {
      const sessionId = purchase.stripeSessionId;
      if (!isLiveStripeSessionId(sessionId)) continue;

      try {
        const session = await this.stripeService.retrieveCheckoutSession(sessionId);

        if (session.paymentStatus === 'paid') {
          await this.ecommerceService.confirmDirectStripePurchase({
            purchaseId: purchase.id,
            stripeSessionId: session.id,
            stripePaymentIntentId: session.paymentIntentId,
            amountTotalCents: session.amountTotal ?? Math.round(purchase.amountUsd * 100),
            currency: session.currency ?? 'usd',
            userId,
          });
          settledNowCount += 1;
          resolvedPendingCount += 1;
        } else if (session.status === 'expired') {
          await this.prisma.purchase.updateMany({
            where: { id: purchase.id, status: 'PENDING' },
            data: { status: 'CANCELLED' },
          });
          resolvedPendingCount += 1;
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `Gracefully skipped Stripe reconciliation for pending purchase ${purchase.id} (${sessionId}): ${message}`,
        );
      }
    }

    const [wallet, purchases] = await Promise.all([
      this.walletService.getOrCreateWallet(userId),
      this.ecommerceService.getUserPurchases(userId),
    ]);

    const walletSpendCents = wallet.lifetimeSpentCents;
    const walletPurchaseIds = new Set<string>(
      wallet.transactions
        .filter((tx) => tx.type === 'PURCHASE' && tx.status === 'COMPLETED' && Boolean(tx.purchaseId))
        .map((tx) => tx.purchaseId as string),
    );

    const directStripeSpendCents = purchases.reduce((sum, purchase) => {
      if ((purchase.status === 'PAID' || purchase.status === 'DELIVERED') && !walletPurchaseIds.has(purchase.id)) {
        return sum + Math.round(purchase.amountUsd * 100);
      }
      return sum;
    }, 0);

    const totalSettledSpendCents = walletSpendCents + directStripeSpendCents;
    const stripeSettledDepositsCents = wallet.lifetimeDepositedCents;
    const pendingStripeSessionsCount = Math.max(
      0,
      pendingDeposits.length + pendingPurchases.length - resolvedPendingCount,
    );
    const driftCents =
      clientKnownSpendCents != null ? totalSettledSpendCents - clientKnownSpendCents : 0;
    const isSynced = pendingStripeSessionsCount === 0 && driftCents === 0;
    const syncSource = settledNowCount > 0 ? 'STRIPE_LIVE_RECONCILED' : 'POSTGRES_LEDGER_VERIFIED';

    const parsed = PaymentSyncSnapshotSchema.parse({
      wallet,
      purchases,
      totalSettledSpendCents,
      stripeSettledDepositsCents,
      directStripeSpendCents,
      walletSpendCents,
      pendingStripeSessionsCount,
      settledNowCount,
      driftCents,
      isSynced,
      reconciledAt: new Date().toISOString(),
      syncSource,
    });

    return {
      ...parsed,
      wallet,
      purchases,
    };
  }
}
