import { Args, ID, Mutation, Query, Resolver } from '@nestjs/graphql';
import { CurrentUser, type CurrentUserData } from '../../common/decorators/current-user.decorator';
import {
  ConfirmPaymentInput,
  CreateCustomOrderInput,
  CreateDirectStripeCheckoutInput,
  CustomOrderResponse,
  DirectStripeCheckoutResponse,
  InitPurchaseInput,
  ProductResponse,
  PurchaseResponse,
  SystemShowcaseResponse,
} from './dto/ecommerce.dto';
import { EcommerceService } from './ecommerce.service';

const DEFAULT_FALLBACK_USER_ID = 'c3d79e60-9ff1-4a7b-a367-27b596dbcf41';

@Resolver()
export class EcommerceResolver {
  constructor(private readonly ecommerceService: EcommerceService) {}

  @Query(() => [ProductResponse], { name: 'products', description: 'List available studio digital products' })
  async getProducts(): Promise<ProductResponse[]> {
    return this.ecommerceService.getProducts();
  }

  @Query(() => [PurchaseResponse], { name: 'myPurchases', description: 'Retrieve user digital purchases' })
  async getMyPurchases(@CurrentUser() user?: CurrentUserData): Promise<PurchaseResponse[]> {
    const userId = user?.id || DEFAULT_FALLBACK_USER_ID;
    return this.ecommerceService.getUserPurchases(userId);
  }

  @Query(() => [CustomOrderResponse], { name: 'myOrders', description: 'Retrieve user custom orders' })
  async getMyOrders(@CurrentUser() user?: CurrentUserData): Promise<CustomOrderResponse[]> {
    const userId = user?.id || DEFAULT_FALLBACK_USER_ID;
    return this.ecommerceService.getUserOrders(userId);
  }

  @Query(() => String, { name: 'getDigitalDownloadUrl', description: 'Generate presigned download URL for paid purchase' })
  async getDigitalDownloadUrl(
    @Args('purchaseId') purchaseId: string,
    @CurrentUser() user?: CurrentUserData,
  ): Promise<string> {
    const userId = user?.id || DEFAULT_FALLBACK_USER_ID;
    return this.ecommerceService.generateDigitalDownloadUrl(purchaseId, userId);
  }

  @Query(() => [SystemShowcaseResponse], { name: 'systemShowcases', description: 'List active studio system showcases and benchmarks' })
  async getSystemShowcases(): Promise<SystemShowcaseResponse[]> {
    return this.ecommerceService.getSystemShowcases();
  }

  @Mutation(() => CustomOrderResponse, { name: 'createCustomOrder', description: 'Create a custom studio engineering order' })
  async createCustomOrder(
    @Args('input') input: CreateCustomOrderInput,
    @CurrentUser() user?: CurrentUserData,
  ): Promise<CustomOrderResponse> {
    const userId = user?.id || DEFAULT_FALLBACK_USER_ID;
    return this.ecommerceService.createCustomOrder(userId, input);
  }

  @Mutation(() => PurchaseResponse, { name: 'initPurchase', description: 'Initialize digital product purchase' })
  async initPurchase(
    @Args('input') input: InitPurchaseInput,
    @CurrentUser() user?: CurrentUserData,
  ): Promise<PurchaseResponse> {
    const userId = user?.id || DEFAULT_FALLBACK_USER_ID;
    return this.ecommerceService.initPurchase(userId, input.productId);
  }

  @Mutation(() => PurchaseResponse, {
    name: 'confirmPurchasePayment',
    description: 'Confirm digital product payment via gateway signature proof/webhook',
  })
  async confirmPurchasePayment(
    @Args('input') input: ConfirmPaymentInput,
  ): Promise<PurchaseResponse> {
    return this.ecommerceService.confirmPurchasePayment(input);
  }

  @Mutation(() => DirectStripeCheckoutResponse, {
    name: 'createDirectStripeCheckout',
    description: 'Create a direct Stripe Checkout session for a single digital product without touching Virtual Wallet',
  })
  async createDirectStripeCheckout(
    @Args('input') input: CreateDirectStripeCheckoutInput,
    @CurrentUser() user?: CurrentUserData,
  ): Promise<DirectStripeCheckoutResponse> {
    const userId = user?.id || DEFAULT_FALLBACK_USER_ID;
    return this.ecommerceService.createDirectStripeCheckout(userId, input);
  }

  @Mutation(() => PurchaseResponse, {
    name: 'syncDirectStripePurchase',
    description: 'Verify and idempotently settle a completed direct Stripe product purchase on return',
  })
  async syncDirectStripePurchase(
    @Args('sessionId') sessionId: string,
    @Args('purchaseId', { type: () => ID, nullable: true }) purchaseId?: string | null,
    @CurrentUser() user?: CurrentUserData,
  ): Promise<PurchaseResponse> {
    const userId = user?.id || DEFAULT_FALLBACK_USER_ID;
    return this.ecommerceService.syncDirectStripePurchase(userId, sessionId, purchaseId);
  }
}
