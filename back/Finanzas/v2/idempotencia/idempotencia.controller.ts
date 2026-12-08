import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { MockAdminGuard } from '../mock-admin.guard';
import { IdempotenciaService } from './idempotencia.service';

@Controller('api/finanzas/eventos-recibidos')
@UseGuards(MockAdminGuard)
export class IdempotenciaController {
  constructor(private readonly servicio: IdempotenciaService) {}
  @Get(':emisor/:clave') consultar(@Param('emisor') emisor: string, @Param('clave') clave: string) {
    return this.servicio.consultar(emisor,clave);
  }
}
