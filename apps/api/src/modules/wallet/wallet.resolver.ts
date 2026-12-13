import { Args, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { CurrentUser, type CurrentUserData } from '../../common/decorators/current-user.decorator';
import {
  CreateStripeTopUpInput,
  PaymentSyncSnapshotResponse,
  PurchaseWithWalletInput,
  StripeCheckoutSessionResponse,
  WalletPurchaseOutcomeResponse,
  WalletSummaryResponse,
} from './dto/wallet.dto';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { WalletService } from './wallet.service';

const DEFAULT_FALLBACK_USER_ID = 'c3d79e60-9ff1-4a7b-a367-27b596dbcf41';

@Resolver()
export class WalletResolver {
  constructor(
    private readonly walletService: WalletService,
    private readonly paymentReconciliationService: PaymentReconciliationService,
  ) {}

  @Query(() => WalletSummaryResponse, {
    name: 'myWallet',
    description: 'Retrieve authenticated user Induktr Studio virtual wallet and recent transactions',
  })
  async getMyWallet(@CurrentUser() user?: CurrentUserData): Promise<WalletSummaryResponse> {
    const userId = user?.id || DEFAULT_FALLBACK_USER_ID;
    return this.walletService.getOrCreateWallet(userId);
  }

  @Mutation(() => StripeCheckoutSessionResponse, {
    name: 'createStripeTopUpSession',
    description: 'Create a Stripe Checkout session to top up the Induktr Studio virtual wallet',
  })
  async createStripeTopUpSession(
    @Args('input') input: CreateStripeTopUpInput,
    @CurrentUser() user?: CurrentUserData,
  ): Promise<StripeCheckoutSessionResponse> {
    const userId = user?.id || DEFAULT_FALLBACK_USER_ID;
    return this.walletService.createStripeTopUpSession(userId, input);
  }

  @Mutation(() => WalletSummaryResponse, {
    name: 'syncStripeTopUpSession',
    description: 'Verify and idempotently settle a completed Stripe Checkout session on return',
  })
  async syncStripeTopUpSession(
    @Args('sessionId') sessionId: string,
    @CurrentUser() user?: CurrentUserData,
  ): Promise<WalletSummaryResponse> {
    const userId = user?.id || DEFAULT_FALLBACK_USER_ID;
    return this.walletService.syncStripeTopUpSession(userId, sessionId);
  }

  @Mutation(() => WalletPurchaseOutcomeResponse, {
    name: 'purchaseWithWallet',
    description: 'Atomically debit virtual wallet balance and issue a paid digital asset purchase',
  })
  async purchaseWithWallet(
    @Args('input') input: PurchaseWithWalletInput,
    @CurrentUser() user?: CurrentUserData,
  ): Promise<WalletPurchaseOutcomeResponse> {
    const userId = user?.id || DEFAULT_FALLBACK_USER_ID;
    return this.walletService.purchaseWithWallet(userId, input);
  }

  @Mutation(() => PaymentSyncSnapshotResponse, {
    name: 'reconcilePaymentState',
    description:
      'Reconcile open Stripe Checkout sessions and return canonical Postgres ledger payment snapshot',
  })
  async reconcilePaymentState(
    @Args('clientKnownSpendCents', { type: () => Int, nullable: true })
    clientKnownSpendCents?: number | null,
    @CurrentUser() user?: CurrentUserData,
  ): Promise<PaymentSyncSnapshotResponse> {
    const userId = user?.id || DEFAULT_FALLBACK_USER_ID;
    return this.paymentReconciliationService.reconcileUserPaymentState(
      userId,
      clientKnownSpendCents,
    );
  }
}
