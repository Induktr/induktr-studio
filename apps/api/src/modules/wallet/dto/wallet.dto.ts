import { Field, Float, ID, InputType, Int, ObjectType, registerEnumType } from '@nestjs/graphql';
import { createZodDto } from 'nestjs-zod';
import {
  CreateStripeTopUpSchema,
  PaymentSyncSnapshotSchema,
  PurchaseWithWalletSchema,
  StripeCheckoutSessionResponseSchema,
  WalletPurchaseOutcomeSchema,
  WalletSummarySchema,
  WalletTransactionResponseSchema,
  WalletTxStatusSchema,
  type WalletTxStatus,
  WalletTxTypeSchema,
  type WalletTxType,
} from '@induktr/contracts';
import { GqlPaymentProvider, PurchaseResponse } from '../../ecommerce/dto/ecommerce.dto';

export const GqlWalletTxType = WalletTxTypeSchema.enum;
export type GqlWalletTxType = WalletTxType;

registerEnumType(GqlWalletTxType, {
  name: 'WalletTxType',
});

export const GqlWalletTxStatus = WalletTxStatusSchema.enum;
export type GqlWalletTxStatus = WalletTxStatus;

registerEnumType(GqlWalletTxStatus, {
  name: 'WalletTxStatus',
});

@ObjectType()
export class WalletTransactionResponse extends createZodDto(WalletTransactionResponseSchema) {
  @Field(() => ID)
  id!: string;

  @Field(() => ID)
  walletId!: string;

  @Field(() => GqlWalletTxType)
  type!: GqlWalletTxType;

  @Field(() => GqlWalletTxStatus)
  status!: GqlWalletTxStatus;

  @Field(() => Int)
  amountCents!: number;

  @Field(() => Int, { nullable: true })
  balanceAfterCents?: number | null;

  @Field(() => GqlPaymentProvider)
  provider!: GqlPaymentProvider;

  @Field(() => String, { nullable: true })
  stripeSessionId?: string | null;

  @Field(() => String, { nullable: true })
  stripePaymentIntentId?: string | null;

  @Field(() => String, { nullable: true })
  idempotencyKey?: string | null;

  @Field(() => String, { nullable: true })
  purchaseId?: string | null;

  @Field()
  description!: string;

  @Field()
  createdAt!: string;
}

@ObjectType()
export class WalletSummaryResponse extends createZodDto(WalletSummarySchema) {
  @Field(() => ID)
  id!: string;

  @Field(() => ID)
  userId!: string;

  @Field(() => Int)
  balanceCents!: number;

  @Field(() => Float)
  balanceUsd!: number;

  @Field(() => Int)
  lifetimeDepositedCents!: number;

  @Field(() => Int)
  lifetimeSpentCents!: number;

  @Field()
  currency!: string;

  @Field(() => [WalletTransactionResponse], { defaultValue: [] })
  transactions!: WalletTransactionResponse[];

  @Field()
  updatedAt!: string;
}

@InputType()
export class CreateStripeTopUpInput extends createZodDto(CreateStripeTopUpSchema) {
  @Field(() => Float)
  amountUsd!: number;

  @Field(() => String, { nullable: true })
  successUrl?: string;

  @Field(() => String, { nullable: true })
  cancelUrl?: string;

  @Field(() => String, { nullable: true })
  idempotencyKey?: string;
}

@ObjectType()
export class StripeCheckoutSessionResponse extends createZodDto(StripeCheckoutSessionResponseSchema) {
  @Field()
  sessionId!: string;

  @Field()
  checkoutUrl!: string;

  @Field(() => Int)
  amountCents!: number;

  @Field()
  currency!: string;

  @Field(() => ID)
  transactionId!: string;

  @Field(() => GqlWalletTxStatus)
  status!: GqlWalletTxStatus;
}

@InputType()
export class PurchaseWithWalletInput extends createZodDto(PurchaseWithWalletSchema) {
  @Field(() => ID)
  productId!: string;

  @Field(() => String, { nullable: true })
  idempotencyKey?: string;
}

@ObjectType()
export class WalletPurchaseOutcomeResponse extends createZodDto(WalletPurchaseOutcomeSchema) {
  @Field(() => PurchaseResponse)
  purchase!: PurchaseResponse;

  @Field(() => WalletSummaryResponse)
  wallet!: WalletSummaryResponse;

  @Field(() => WalletTransactionResponse)
  transaction!: WalletTransactionResponse;
}

@ObjectType()
export class PaymentSyncSnapshotResponse extends createZodDto(PaymentSyncSnapshotSchema) {
  @Field(() => WalletSummaryResponse)
  wallet!: WalletSummaryResponse;

  @Field(() => [PurchaseResponse])
  purchases!: PurchaseResponse[];

  @Field(() => Int)
  totalSettledSpendCents!: number;

  @Field(() => Int)
  stripeSettledDepositsCents!: number;

  @Field(() => Int)
  directStripeSpendCents!: number;

  @Field(() => Int)
  walletSpendCents!: number;

  @Field(() => Int)
  pendingStripeSessionsCount!: number;

  @Field(() => Int)
  settledNowCount!: number;

  @Field(() => Int)
  driftCents!: number;

  @Field(() => Boolean)
  isSynced!: boolean;

  @Field()
  reconciledAt!: string;

  @Field()
  syncSource!: string;
}
