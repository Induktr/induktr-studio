import { Field, Float, ID, InputType, Int, ObjectType, registerEnumType } from '@nestjs/graphql';
import { createZodDto } from 'nestjs-zod';
import {
  AuthResponseSchema,
  CheckUserResponseSchema,
  ConfirmPaymentSchema,
  CreateCustomOrderSchema,
  CreateDirectStripeCheckoutSchema,
  CustomOrderResponseSchema,
  DirectStripeCheckoutResponseSchema,
  InitPurchaseSchema,
  MilestoneResponseSchema,
  MilestoneStatusSchema,
  type MilestoneStatus,
  OrderStatusSchema,
  type OrderStatus,
  PaymentProviderSchema,
  type PaymentProvider,
  ProductResponseSchema,
  ProductTypeSchema,
  type ProductType,
  PurchaseResponseSchema,
  RegisterUserSchema,
  SystemShowcaseResponseSchema,
  TelegramAuthSchema,
  UserProfileSchema,
  UserRoleSchema,
  type UserRole,
} from '@induktr/contracts';

export const GqlPaymentProvider = PaymentProviderSchema.enum;
export type GqlPaymentProvider = PaymentProvider;

registerEnumType(GqlPaymentProvider, {
  name: 'PaymentProvider',
});

export const GqlOrderStatus = OrderStatusSchema.enum;
export type GqlOrderStatus = OrderStatus;

registerEnumType(GqlOrderStatus, {
  name: 'OrderStatus',
});

export const GqlProductType = ProductTypeSchema.enum;
export type GqlProductType = ProductType;

registerEnumType(GqlProductType, {
  name: 'ProductType',
});

export const GqlUserRole = UserRoleSchema.enum;
export type GqlUserRole = UserRole;

registerEnumType(GqlUserRole, {
  name: 'UserRole',
});

export const GqlMilestoneStatus = MilestoneStatusSchema.enum;
export type GqlMilestoneStatus = MilestoneStatus;

registerEnumType(GqlMilestoneStatus, {
  name: 'MilestoneStatus',
});

@ObjectType()
export class UserResponse extends createZodDto(UserProfileSchema) {
  @Field(() => ID)
  id!: string;

  @Field(() => String, { nullable: true })
  telegramId?: string | null;

  @Field(() => String, { nullable: true })
  username?: string | null;

  @Field(() => String, { nullable: true })
  firstName?: string | null;

  @Field(() => String, { nullable: true })
  email?: string | null;

  @Field(() => GqlUserRole)
  role!: GqlUserRole;

  @Field()
  createdAt!: string;
}

@ObjectType()
export class ProductResponse extends createZodDto(ProductResponseSchema) {
  @Field(() => ID)
  id!: string;

  @Field()
  slug!: string;

  @Field()
  title!: string;

  @Field(() => GqlProductType)
  type!: GqlProductType;

  @Field(() => Float)
  priceUsd!: number;

  @Field()
  description!: string;

  @Field({ nullable: true })
  tier?: string;

  @Field({ nullable: true })
  badge?: string;

  @Field({ nullable: true })
  version?: string;

  @Field(() => String, { nullable: true })
  fileSize?: string | null;

  @Field(() => Int, { nullable: true })
  componentCount?: number | null;

  @Field(() => [String], { nullable: true })
  features?: string[];

  @Field({ nullable: true })
  artifactKey?: string;

  @Field(() => Boolean, { nullable: true })
  isActive?: boolean;

  @Field(() => String, { nullable: true })
  stripeProductId?: string | null;

  @Field(() => String, { nullable: true })
  stripePriceId?: string | null;

  @Field()
  createdAt!: string;
}

@ObjectType()
export class PurchaseResponse extends createZodDto(PurchaseResponseSchema) {
  @Field(() => ID)
  id!: string;

  @Field(() => ID)
  userId!: string;

  @Field(() => ID)
  productId!: string;

  @Field(() => ProductResponse, { nullable: true })
  product?: ProductResponse;

  @Field(() => Float)
  amountUsd!: number;

  @Field(() => GqlOrderStatus)
  status!: GqlOrderStatus;

  @Field(() => String, { nullable: true })
  downloadUrl?: string | null;

  @Field(() => String, { nullable: true })
  stripeSessionId?: string | null;

  @Field(() => String, { nullable: true })
  stripePaymentIntentId?: string | null;

  @Field()
  createdAt!: string;
}

@ObjectType()
export class MilestoneResponse extends createZodDto(MilestoneResponseSchema) {
  @Field(() => ID)
  id!: string;

  @Field(() => Int)
  step!: number;

  @Field()
  title!: string;

  @Field({ nullable: true })
  description?: string;

  @Field(() => GqlMilestoneStatus)
  status!: GqlMilestoneStatus;

  @Field(() => String, { nullable: true })
  completedAt?: string | null;

  @Field({ nullable: true })
  createdAt?: string;

  @Field({ nullable: true })
  updatedAt?: string;
}

@ObjectType()
export class CustomOrderResponse extends createZodDto(CustomOrderResponseSchema) {
  @Field(() => ID)
  id!: string;

  @Field({ nullable: true })
  orderNumber?: string;

  @Field(() => ID)
  userId!: string;

  @Field()
  title!: string;

  @Field(() => Float)
  budgetUsd!: number;

  @Field(() => GqlOrderStatus)
  status!: GqlOrderStatus;

  @Field(() => String, { nullable: true })
  sprint?: string | null;

  @Field(() => String, { nullable: true })
  deliveryDate?: string | null;

  @Field(() => String, { nullable: true })
  nextReviewDate?: string | null;

  @Field(() => [MilestoneResponse], { defaultValue: [] })
  milestones!: MilestoneResponse[];

  @Field()
  createdAt!: string;
}

@ObjectType()
export class SystemShowcaseResponse extends createZodDto(SystemShowcaseResponseSchema) {
  @Field(() => ID)
  id!: string;

  @Field()
  slug!: string;

  @Field()
  number!: string;

  @Field()
  category!: string;

  @Field()
  title!: string;

  @Field()
  tagline!: string;

  @Field()
  description!: string;

  @Field()
  topology!: string;

  @Field()
  metrics!: string;

  @Field()
  recentLog!: string;

  @Field(() => Int)
  sortOrder!: number;

  @Field(() => Boolean)
  isActive!: boolean;

  @Field()
  createdAt!: string;

  @Field()
  updatedAt!: string;
}

@InputType()
export class CreateCustomOrderInput extends createZodDto(CreateCustomOrderSchema) {
  @Field()
  title!: string;

  @Field(() => Float)
  budgetUsd!: number;
}

@InputType()
export class InitPurchaseInput extends createZodDto(InitPurchaseSchema) {
  @Field(() => ID)
  productId!: string;
}

@InputType()
export class ConfirmPaymentInput extends createZodDto(ConfirmPaymentSchema) {
  @Field(() => ID)
  purchaseId!: string;

  @Field()
  transactionId!: string;

  @Field(() => GqlPaymentProvider, { defaultValue: GqlPaymentProvider.STRIPE })
  provider!: GqlPaymentProvider;

  @Field()
  signature!: string;

  @Field(() => Float, { nullable: true })
  amountPaidUsd?: number;

  @Field({ nullable: true })
  payload?: string;
}

@InputType()
export class TelegramAuthInput extends createZodDto(TelegramAuthSchema) {
  @Field()
  initData!: string;
}

@ObjectType()
export class AuthResponse extends createZodDto(AuthResponseSchema) {
  @Field()
  token!: string;

  @Field(() => UserResponse)
  user!: UserResponse;
}

@ObjectType()
export class CheckUserResponse extends createZodDto(CheckUserResponseSchema) {
  @Field(() => Boolean)
  exists!: boolean;

  @Field(() => UserResponse, { nullable: true })
  user?: UserResponse | null;
}

@InputType()
export class RegisterUserInput extends createZodDto(RegisterUserSchema) {
  @Field({ nullable: true })
  username?: string;

  @Field({ nullable: true })
  firstName?: string;

  @Field({ nullable: true })
  email?: string;

  @Field({ nullable: true })
  telegramId?: string;
}

@InputType()
export class CreateDirectStripeCheckoutInput extends createZodDto(CreateDirectStripeCheckoutSchema) {
  @Field()
  productId!: string;

  @Field(() => String, { nullable: true })
  successUrl?: string;

  @Field(() => String, { nullable: true })
  cancelUrl?: string;

  @Field(() => String, { nullable: true })
  idempotencyKey?: string;
}

@ObjectType()
export class DirectStripeCheckoutResponse extends createZodDto(DirectStripeCheckoutResponseSchema) {
  @Field(() => ID)
  purchaseId!: string;

  @Field()
  sessionId!: string;

  @Field()
  checkoutUrl!: string;

  @Field(() => Int)
  amountCents!: number;

  @Field()
  currency!: string;

  @Field(() => GqlOrderStatus)
  status!: GqlOrderStatus;
}
