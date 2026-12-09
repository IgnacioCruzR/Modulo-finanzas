import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ENTIDADES_V2 } from './finanzas-v2.entities';
import { FinanzasV2Controller, FinanzasSaludController, IdFinanzasPipe } from './finanzas-v2.controller';
import { FinanzasV2Service } from './finanzas-v2.service';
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
import { RrhhClient } from './rrhh/rrhh.client';
import { IntegracionRrhhService } from './rrhh/rrhh.service';
import { IntegracionRrhhController } from './rrhh/rrhh.controller';

@Module({
  imports: [TypeOrmModule.forFeature([...ENTIDADES_V2, ...ENTIDADES_INTEGRACION, ...ENTIDADES_ECOMMERCE])],
  controllers: [FinanzasV2Controller, FinanzasSaludController, IntegracionComprasController, IntegracionEcommerceController, IdempotenciaController, IntegracionRrhhController],
  providers: [
    FinanzasV2Service, IdFinanzasPipe, IntegracionExternaService, IntegracionComprasService, OutboxService,
    IntegracionEcommerceService, IdempotenciaService,
    RrhhClient, IntegracionRrhhService,
    { provide: ADAPTADORES_REFERENCIAS, inject: [ConfigService], useFactory: crearAdaptadoresReferencias },
  ],
})
export class FinanzasV2Module {}
