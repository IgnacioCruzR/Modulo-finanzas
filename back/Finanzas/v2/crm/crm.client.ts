import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isObject } from 'class-validator';
import { adaptarDatosSeguimiento, type DatosSeguimientoCrm } from './crm.dto';

type ConsultaCrm<T> = { disponible: true; datos: T } | { disponible: false };

function esRegistro(valor: unknown): valor is Record<string, unknown> {
  return isObject(valor);
}

function adaptarSeguimiento(cuerpo: unknown): DatosSeguimientoCrm {
  if (!esRegistro(cuerpo) || !esRegistro(cuerpo.interaccion) || cuerpo.idInteraccion !== cuerpo.interaccion.idInteraccion) {
    throw new Error('Seguimiento o interacción inválidos');
  }
  const { idSeguimientoCrm, idInteraccion, fechaProgramada, accionRequerida, estado, interaccion } = cuerpo;
  return adaptarDatosSeguimiento({
    idSeguimientoCrm, idInteraccion, fechaProgramada, accionRequerida, estado,
    idCliente: interaccion.idCliente, idEmpleado: interaccion.idEmpleado,
  });
}

@Injectable()
export class SeguimientosCrmClient {
  constructor(private readonly config: ConfigService) {}

  get habilitado() { return Boolean(this.config.get<string>('CRM_SEGUIMIENTOS_BASE_URL')?.trim()); }

  listar(autorizacion?: string) {
    return this.consultar('', autorizacion, cuerpo => {
      if (!Array.isArray(cuerpo)) throw new Error('Listado de seguimientos inválido');
      return cuerpo.map(adaptarSeguimiento);
    });
  }

  obtener(id: string, autorizacion?: string) {
    return this.consultar('/' + encodeURIComponent(id), autorizacion, cuerpo => {
      const seguimiento = adaptarSeguimiento(cuerpo);
      if (String(seguimiento.id_seguimiento_crm) !== id) throw new Error('ID de seguimiento inválido');
      return seguimiento;
    });
  }

  private async consultar<T>(ruta: string, autorizacion: string | undefined,
    adaptar: (cuerpo: unknown) => T): Promise<ConsultaCrm<T>> {
    const base = this.config.get<string>('CRM_SEGUIMIENTOS_BASE_URL')?.trim();
    if (!base || typeof autorizacion !== 'string' || !/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(autorizacion)) {
      return { disponible: false };
    }
    try {
      const url = new URL(base);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        return { disponible: false };
      }
      url.pathname = url.pathname.replace(/\/+$/, '') + '/api/seguimientos' + ruta;
      const respuesta = await fetch(url, {
        headers: { Accept: 'application/json', Authorization: autorizacion },
        redirect: 'error', signal: AbortSignal.timeout(3500),
      });
      if (!respuesta.ok || respuesta.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        void respuesta.body?.cancel().catch(() => undefined);
        return { disponible: false };
      }
      return { disponible: true, datos: adaptar(await respuesta.json()) };
    } catch {
      return { disponible: false };
    }
  }
}
