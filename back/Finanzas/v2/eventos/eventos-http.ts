import { ArgumentsHost, Catch, HttpException } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';

export const RUTA_RECEPCION_EVENTOS = 'api/finanzas/integracion/eventos';
export const RUTA_RECEPCION_CRM = 'api/finanzas/integracion/crm/seguimientos';
export const JSON_UTF8 = /^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i;
const RUTAS_RECEPCION = new Set([`/${RUTA_RECEPCION_EVENTOS}`, `/${RUTA_RECEPCION_CRM}`]);

const ERRORES_HTTP: Partial<Record<number, { codigo: string; message: string }>> = {
  400: { codigo: 'FORMATO_INVALIDO', message: 'El cuerpo debe ser un sobre de evento ERP válido.' },
  401: { codigo: 'NO_AUTENTICADO', message: 'La recepción requiere un token de acceso válido.' },
  403: { codigo: 'NO_AUTORIZADO', message: 'La recepción requiere rol administrador y un entorno local de pruebas autorizado.' },
  413: { codigo: 'CUERPO_DEMASIADO_GRANDE', message: 'El cuerpo supera el límite permitido.' },
  415: { codigo: 'TIPO_CONTENIDO_NO_SOPORTADO', message: 'Envía application/json con codificación UTF-8.' },
};

/** Incluye errores del parser JSON, que ocurre antes del controlador. */
@Catch()
export class ErroresRecepcionEventosFilter extends BaseExceptionFilter {
  constructor(adaptador: HttpAdapterHost) {
    super(adaptador.httpAdapter);
  }

  override catch(error: unknown, host: ArgumentsHost) {
    const { method, path } = host.switchToHttp().getRequest<{ method: string; path: string }>();
    if (method !== 'POST' || !RUTAS_RECEPCION.has(path.toLowerCase().replace(/\/$/, ''))) {
      return super.catch(error, host);
    }

    const respuesta = error instanceof HttpException ? error.getResponse() : undefined;
    if (respuesta && typeof respuesta === 'object' && 'codigo' in respuesta) return super.catch(error, host);

    const statusCode = error instanceof HttpException ? error.getStatus() : this.isHttpError(error) ? error.statusCode : 500;
    const detalle = ERRORES_HTTP[statusCode] ?? { codigo: 'ERROR_INTERNO', message: 'No se pudo recibir el evento.' };
    return super.catch(new HttpException({ statusCode, ...detalle }, statusCode), host);
  }
}
