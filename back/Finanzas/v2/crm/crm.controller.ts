import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, Res, UnsupportedMediaTypeException } from '@nestjs/common';
import { Role } from '../../../auth/roles.enum';
import { Roles } from '../../../auth/roles.decorator';
import { JSON_UTF8, RUTA_RECEPCION_CRM } from '../eventos/eventos-http';
import { exigirPermisoServicio, RecepcionServicio, type SolicitudRecepcion } from '../eventos/recepcion-servicio.guard';
import { IdFinanzasPipe } from '../finanzas-v2.controller';
import { adaptarEventoCrm } from './crm.dto';
import { SeguimientosCrmService } from './crm.service';

@Controller(RUTA_RECEPCION_CRM)
@RecepcionServicio('crm')
export class IntegracionCrmController {
  constructor(private readonly crm: SeguimientosCrmService) {}

  @Post()
  async recibir(@Headers('content-type') contenido: string | undefined, @Body() cuerpo: unknown,
    @Req() solicitud: SolicitudRecepcion,
    @Res({ passthrough: true }) respuesta: { status(code: number): unknown }) {
    if (!JSON_UTF8.test(contenido?.trim() ?? '')) throw new UnsupportedMediaTypeException();
    const evento = adaptarEventoCrm(cuerpo);
    exigirPermisoServicio(evento, solicitud.emisorEvento);
    const { creado, datos } = await this.crm.recibir(evento);
    respuesta.status(creado ? 201 : 200);
    return { id_evento: evento.id_evento, resultado: datos };
  }
}

type PeticionAutenticada = { user: { id: number; origen?: 'rrhh' } };

@Controller('api/finanzas/notificaciones/crm')
@Roles(Role.ADMIN)
export class NotificacionesCrmController {
  constructor(private readonly crm: SeguimientosCrmService) {}

  @Get()
  listar(@Req() req: PeticionAutenticada, @Headers('authorization') autorizacion: string | undefined,
    @Query('antes_de') antesDe?: string) {
    const cursor = antesDe === undefined ? undefined : new IdFinanzasPipe().transform(antesDe);
    return this.crm.listar(req.user.id, cursor, req.user.origen === 'rrhh' ? autorizacion : undefined);
  }

  @Get(':id')
  obtener(@Req() req: PeticionAutenticada, @Param('id', IdFinanzasPipe) id: string,
    @Headers('authorization') autorizacion: string | undefined) {
    return this.crm.obtener(req.user.id, id, req.user.origen === 'rrhh' ? autorizacion : undefined);
  }

  @Post(':id/lectura')
  @HttpCode(200)
  marcarLeido(@Req() req: PeticionAutenticada, @Param('id', IdFinanzasPipe) id: string) {
    return this.crm.marcarLeido(req.user.id, id);
  }
}
