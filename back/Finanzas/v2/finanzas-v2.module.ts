import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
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
import { EventosController } from './eventos/eventos.controller';
import { EventosLocalGuard } from './eventos/eventos-local.guard';
import { RecepcionServicioGuard } from './eventos/recepcion-servicio.guard';
import { ErroresRecepcionEventosFilter } from './eventos/eventos-http';
import { EventosService } from './eventos/eventos.service';
import { EventoInboxService } from './eventos/evento-inbox.service';
import { EventosDistribuidorService } from './eventos/eventos-distribuidor.service';
import { PROCESADOR_EVENTOS_ERP } from './eventos/eventos-receptor.port';
import { IntegracionCrmController, NotificacionesCrmController } from './crm/crm.controller';
import { SeguimientosCrmClient } from './crm/crm.client';
import { SeguimientosCrmService } from './crm/crm.service';

import { IdempotenciaService } from './idempotencia/idempotencia.service';
import { IdempotenciaController } from './idempotencia/idempotencia.controller';
import { RrhhClient } from './rrhh/rrhh.client';
import { IntegracionRrhhService } from './rrhh/rrhh.service';
import { IntegracionRrhhController } from './rrhh/rrhh.controller';
import { OrdenesComprasRestClient } from './compras/ordenes-rest.client';
import { OrdenesComprasRestService } from './compras/ordenes-rest.service';
import { OrdenesComprasRestController } from './compras/ordenes-rest.controller';

@Module({
  imports: [TypeOrmModule.forFeature([...ENTIDADES_V2, ...ENTIDADES_INTEGRACION, ...ENTIDADES_ECOMMERCE])],
  controllers: [FinanzasV2Controller, FinanzasSaludController, IntegracionComprasController, IntegracionEcommerceController, EventosController,
    IdempotenciaController, IntegracionRrhhController, OrdenesComprasRestController, IntegracionCrmController, NotificacionesCrmController],
  providers: [
    FinanzasV2Service, IdFinanzasPipe, IntegracionExternaService, IntegracionComprasService, OutboxService, EventosLocalGuard,
    IntegracionEcommerceService, EventosService, EventoInboxService, EventosDistribuidorService, IdempotenciaService,
    RrhhClient, IntegracionRrhhService, OrdenesComprasRestClient, OrdenesComprasRestService,
    SeguimientosCrmClient, SeguimientosCrmService, RecepcionServicioGuard,
    { provide: PROCESADOR_EVENTOS_ERP, useExisting: EventosDistribuidorService },
    { provide: ADAPTADORES_REFERENCIAS, inject: [ConfigService], useFactory: crearAdaptadoresReferencias },
    { provide: APP_FILTER, useClass: ErroresRecepcionEventosFilter },
  ],
})
export class FinanzasV2Module {}
