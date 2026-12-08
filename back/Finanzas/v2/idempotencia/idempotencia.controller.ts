import { Controller, Get, Param } from '@nestjs/common';
import { Roles } from '../../../auth/roles.decorator';
import { Role } from '../../../auth/roles.enum';
import { IdempotenciaService } from './idempotencia.service';

@Controller('api/finanzas/eventos-recibidos')
@Roles(Role.ADMIN)
export class IdempotenciaController {
  constructor(private readonly servicio: IdempotenciaService) {}
  @Get(':emisor/:clave') consultar(@Param('emisor') emisor: string, @Param('clave') clave: string) {
    return this.servicio.consultar(emisor,clave);
  }
}
