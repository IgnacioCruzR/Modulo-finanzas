import { applyDecorators, CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { createHash, timingSafeEqual } from 'node:crypto';
import { RECEPCION_SERVICIO, type CanalRecepcion } from '../../../auth/recepcion-servicio.metadata';
import { Role } from '../../../auth/roles.enum';
import { CATALOGO_EVENTOS_ERP } from '../contratos/eventos-erp.catalogo';
import { PERMISO_SEGUIMIENTO_CRM } from '../crm/crm.dto';
import { EventosLocalGuard } from './eventos-local.guard';
import type { ContextoEmisorEvento, PermisoEvento } from './eventos-receptor.port';

export interface SolicitudRecepcion {
  headers: Record<string, string | string[] | undefined>;
  user?: { role: Role };
  emisorEvento: ContextoEmisorEvento;
}

interface Servicio {
  id: string;
  canal: CanalRecepcion;
  permisos: readonly PermisoEvento[];
  huella: Buffer;
}

const MODULOS_ERP = new Set(CATALOGO_EVENTOS_ERP.entrada.map(e => e.fuente));
const FORMATO_CLAVE = /^[A-Za-z0-9_-]{32,128}$/;
const sha256 = (clave: string) => createHash('sha256').update(clave).digest();

@Injectable()
export class RecepcionServicioGuard implements CanActivate {
  private readonly servicios: Servicio[] = [];

  constructor(config: ConfigService, private readonly reflector: Reflector, private readonly local: EventosLocalGuard) {
    for (const id of [...MODULOS_ERP, PERMISO_SEGUIMIENTO_CRM.fuente]) {
      const clave = config.get<string>(`ERP_API_KEY_${id.toUpperCase()}`);
      if (!clave || !FORMATO_CLAVE.test(clave)) continue;
      const crm = id === PERMISO_SEGUIMIENTO_CRM.fuente;
      this.servicios.push({
        id, canal: crm ? 'crm' : 'erp', huella: sha256(clave),
        permisos: crm ? [PERMISO_SEGUIMIENTO_CRM] : CATALOGO_EVENTOS_ERP.entrada
          .filter(e => e.fuente === id).map(({ fuente, tipo, version }) => ({ fuente, tipo, version })),
      });
    }
  }

  canActivate(context: ExecutionContext): boolean {
    const solicitud = context.switchToHttp().getRequest<SolicitudRecepcion>();
    const clave = solicitud.headers['x-api-key'];
    if (clave === undefined) {
      if (!this.local.habilitado || solicitud.user?.role !== Role.ADMIN) return false;
      solicitud.emisorEvento = { modo: 'local' };
      return true;
    }
    if (typeof clave !== 'string' || !FORMATO_CLAVE.test(clave)) throw new UnauthorizedException();
    const huella = sha256(clave);
    const coincidencias = this.servicios.filter(servicio => timingSafeEqual(servicio.huella, huella));
    if (coincidencias.length !== 1) throw new UnauthorizedException();
    const [servicio] = coincidencias;
    const canal = this.reflector.getAllAndOverride<CanalRecepcion>(RECEPCION_SERVICIO, [context.getHandler(), context.getClass()]);
    if (servicio.canal !== canal) throw new ForbiddenException();
    solicitud.emisorEvento = { modo: 'servicio', id_servicio: servicio.id, permisos: servicio.permisos };
    return true;
  }
}

export const RecepcionServicio = (canal: CanalRecepcion) =>
  applyDecorators(SetMetadata(RECEPCION_SERVICIO, canal), UseGuards(RecepcionServicioGuard));

export function exigirPermisoServicio(evento: PermisoEvento, emisor: ContextoEmisorEvento) {
  if (emisor.modo === 'local') return;
  if (emisor.id_servicio !== evento.fuente) throw new ForbiddenException({
    statusCode: 403, codigo: 'FUENTE_NO_AUTORIZADA', message: 'El servicio autenticado no puede representar esa fuente.',
  });
  if (!emisor.permisos.some(p => p.fuente === evento.fuente && p.tipo === evento.tipo && p.version === evento.version)) {
    throw new ForbiddenException({
      statusCode: 403, codigo: 'EVENTO_NO_AUTORIZADO', message: 'El servicio autenticado no puede enviar ese tipo o versión de evento.',
    });
  }
}
