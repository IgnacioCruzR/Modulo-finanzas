import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { CODIGOS_ERROR_COBRO, type CodigoErrorCobro, type ErrorCobro } from '../contratos/integracion-ecommerce.contrato';
import { MENSAJE_ESTADO_PAGO } from './ecommerce.dto';

/** Nombre de cada código HTTP que usa la integración. */
const NOMBRES_HTTP: Record<number, string> = {
  400: 'Bad Request', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict',
  500: 'Internal Server Error', 503: 'Service Unavailable',
};

export function cuerpoError(statusCode: number, codigo: CodigoErrorCobro, message: string | string[]): ErrorCobro {
  return { statusCode, error: NOMBRES_HTTP[statusCode] ?? 'Error', codigo, message };
}

/** Error de la integración con código estable (§4 del contrato). */
export class ErrorCobroException extends HttpException {
  constructor(statusCode: number, readonly codigo: CodigoErrorCobro, message: string) {
    super(cuerpoError(statusCode, codigo, message), statusCode);
  }
}

/** Código para un error HTTP que no trae uno propio (guard, ValidationPipe, errores genéricos). */
export function codigoPorEstado(status: number): CodigoErrorCobro {
  switch (status) {
    case 400: return 'FORMATO_INVALIDO';
    case 403: return 'NO_AUTORIZADO';
    case 404: return 'COBRO_NO_ENCONTRADO';
    case 409: return 'CONFLICTO';
    case 503: return 'INTEGRACION_NO_CONFIGURADA';
    default: return 'ERROR_INTERNO';
  }
}

/**
 * Código para un 400 del ValidationPipe. Si el único problema es estado_pago, el pago no está
 * pagado (p. ej. en revision): ESTADO_PAGO_NO_CONFIRMADO. Cualquier otro campo: FORMATO_INVALIDO.
 * NestJS antepone la ruta del campo anidado ("datos.") al mensaje, por eso se compara el final.
 */
export function codigoValidacion(message: unknown): CodigoErrorCobro {
  const mensajes = Array.isArray(message) ? message : [message];
  const soloEstado = mensajes.length > 0 && mensajes.every(m => typeof m === 'string' && m.endsWith(MENSAJE_ESTADO_PAGO));
  return soloEstado ? 'ESTADO_PAGO_NO_CONFIRMADO' : 'FORMATO_INVALIDO';
}

/** Convierte cualquier excepción al cuerpo de error del contrato. */
export function normalizarError(exception: unknown): ErrorCobro {
  if (exception instanceof ErrorCobroException) return exception.getResponse() as ErrorCobro;
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const respuesta = exception.getResponse();
    const message = typeof respuesta === 'string'
      ? respuesta
      : (respuesta as { message?: string | string[] }).message ?? exception.message;
    if (status >= 500 && status !== 503) return cuerpoError(500, 'ERROR_INTERNO', 'No se pudo completar la operación.');
    return cuerpoError(status, status === 400 ? codigoValidacion(message) : codigoPorEstado(status), message);
  }
  return cuerpoError(500, 'ERROR_INTERNO', 'No se pudo completar la operación.');
}

/**
 * Traduce errores de PostgreSQL de la integración a errores con código. Devuelve null si el
 * error no es propio de la integración; en ese caso sigue el tratamiento general (conErroresDb).
 * - Disparadores de 10: el código viaja en el HINT de la excepción.
 * - decidir_operacion (06): mensajes conocidos al autorizar una tarjeta.
 * - Restricciones UNIQUE de 08 y 09 ante envíos concurrentes.
 */
export function traducirErrorDb(error: unknown): ErrorCobroException | null {
  const e = error as { driverError?: ErrorPg } & ErrorPg;
  const pg: ErrorPg = e?.driverError ?? e ?? {};
  const mensaje = pg.message ?? '';
  if (pg.code === 'P0001') {
    if (pg.hint && (CODIGOS_ERROR_COBRO as readonly string[]).includes(pg.hint)) {
      return new ErrorCobroException(409, pg.hint as CodigoErrorCobro, mensaje);
    }
    if (mensaje.startsWith('Caja inexistente o inactiva')) return new ErrorCobroException(409, 'CAJA_NO_DISPONIBLE', 'Caja inexistente o inactiva.');
    if (mensaje.startsWith('Obligación no ejecutable')) return new ErrorCobroException(409, 'VENTA_YA_COBRADA', 'La cuenta por cobrar de la venta ya no admite este cobro.');
  }
  if (pg.code === '23505') {
    if (pg.constraint === 'uq_solicitud_referencia') return new ErrorCobroException(409, 'ID_PAGO_REUTILIZADO', 'id_pago ya fue recibido con otros datos.');
    if (pg.constraint === 'uq_cobro_evento') return new ErrorCobroException(409, 'CONFLICTO', 'id_evento ya fue usado por otro cobro.');
  }
  return null;
}
interface ErrorPg { code?: string; hint?: string; constraint?: string; message?: string }

/**
 * Filtro de las rutas de E-Commerce: toda respuesta de error lleva `codigo`. Captura también
 * los errores del guard y del ValidationPipe global. El resto de la API no cambia.
 */
@Catch()
export class ErroresCobroFilter implements ExceptionFilter {
  private readonly logger = new Logger('ErroresCobro');

  catch(exception: unknown, host: ArgumentsHost) {
    const cuerpo = normalizarError(exception);
    if (cuerpo.codigo === 'ERROR_INTERNO') {
      this.logger.error(exception instanceof Error ? exception.message : 'Error no controlado');
    }
    host.switchToHttp().getResponse<{ status(code: number): { json(body: unknown): void } }>()
      .status(cuerpo.statusCode).json(cuerpo);
  }
}
