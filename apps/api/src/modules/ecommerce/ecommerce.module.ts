import { forwardRef, Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { WalletModule } from '../wallet/wallet.module';
import { EcommerceResolver } from './ecommerce.resolver';
import { EcommerceService } from './ecommerce.service';

@Module({
  imports: [PrismaModule, forwardRef(() => WalletModule)],
  providers: [EcommerceService, EcommerceResolver],
  exports: [EcommerceService],
})
export class EcommerceModule {}
