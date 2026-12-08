import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ENTIDADES_V2 } from './finanzas-v2.entities';
import { FinanzasV2Controller, FinanzasSaludController, IdFinanzasPipe } from './finanzas-v2.controller';
import { FinanzasV2Service } from './finanzas-v2.service';
import { MockAdminGuard } from './mock-admin.guard';
import { IntegracionExternaService } from './integracion-externa.service';
import { ADAPTADORES_REFERENCIAS, crearAdaptadoresReferencias } from './integraciones/adaptadores';
import { ENTIDADES_INTEGRACION } from './compras/compras.entities';
import { IntegracionComprasController } from './compras/integracion-compras.controller';
import { IntegracionComprasService } from './compras/integracion-compras.service';
import { OutboxService } from './outbox/outbox.service';
import { ENTIDADES_ECOMMERCE } from './ecommerce/ecommerce.entities';
import { IntegracionEcommerceController } from './ecommerce/integracion-ecommerce.controller';
import { IntegracionEcommerceService } from './ecommerce/integracion-ecommerce.service';
import { IdempotenciaService } from './idempotencia/idempotencia.service';
import { IdempotenciaController } from './idempotencia/idempotencia.controller';

@Module({
  imports: [TypeOrmModule.forFeature([...ENTIDADES_V2, ...ENTIDADES_INTEGRACION, ...ENTIDADES_ECOMMERCE])],
  controllers: [FinanzasV2Controller, FinanzasSaludController, IntegracionComprasController, IntegracionEcommerceController, IdempotenciaController],
  providers: [
    FinanzasV2Service, MockAdminGuard, IdFinanzasPipe, IntegracionExternaService, IntegracionComprasService, OutboxService,
    IntegracionEcommerceService, IdempotenciaService,
    { provide: ADAPTADORES_REFERENCIAS, inject: [ConfigService], useFactory: crearAdaptadoresReferencias },
  ],
})
export class FinanzasV2Module {}
