import { forwardRef, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { EcommerceModule } from '../ecommerce/ecommerce.module';
import { PrismaModule } from '../prisma/prisma.module';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { StripeWebhookController } from './stripe-webhook.controller';
import { StripeService } from './stripe.service';
import { WalletResolver } from './wallet.resolver';
import { WalletService } from './wallet.service';

@Module({
  imports: [PrismaModule, ConfigModule, forwardRef(() => EcommerceModule)],
  controllers: [StripeWebhookController],
  providers: [StripeService, WalletService, PaymentReconciliationService, WalletResolver],
  exports: [WalletService, StripeService, PaymentReconciliationService],
})
export class WalletModule {}
