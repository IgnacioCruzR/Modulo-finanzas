// Reglas puras del procesamiento de cobros, sin dependencias de NestJS ni de la base.
import type { CobroConfirmadoDatos, EstadoAutorizacion, EstadoOperacion } from '../contratos/integracion-ecommerce.contrato';

/** Tolerancia para relojes desfasados entre E-Commerce y Finanzas. */
export const TOLERANCIA_FUTURO_MS = 5 * 60_000;

/** Cobro ya registrado, tal como lo devuelve la base (BIGINT y NUMERIC como texto). */
export interface CobroRegistrado {
  id_venta: string;
  id_pedido: string;
  id_cliente: string;
  metodo_pago: string;
  referencia_transaccion: string;
  monto: string;
}

/** true si un reenvío del mismo id_pago trae los mismos datos (idempotencia, §2 del contrato). */
export function mismoCobro(previo: CobroRegistrado, d: Pick<CobroConfirmadoDatos,
  'id_venta' | 'id_pedido' | 'id_cliente' | 'metodo_pago' | 'referencia_transaccion' | 'monto_total'>): boolean {
  return previo.id_venta === String(d.id_venta)
    && previo.id_pedido === String(d.id_pedido)
    && previo.id_cliente === String(d.id_cliente)
    && previo.metodo_pago === d.metodo_pago
    && previo.referencia_transaccion === d.referencia_transaccion
    && previo.monto === d.monto_total.toFixed(2);
}

/** Estado de la operación financiera visto por E-Commerce. */
export function estadoAutorizacion(estado: EstadoOperacion): EstadoAutorizacion {
  return estado === 'ejecutada' ? 'autorizada' : estado;
}

/** Estado de la operación financiera que corresponde a un estado de autorización (filtros). */
export function estadoOperacion(estado: EstadoAutorizacion): EstadoOperacion {
  return estado === 'autorizada' ? 'ejecutada' : estado;
}

/** true si el instante no está en el futuro, con la tolerancia indicada. */
export function noEsFuturo(instante: string, ahora = Date.now(), toleranciaMs = TOLERANCIA_FUTURO_MS): boolean {
  return new Date(instante).getTime() <= ahora + toleranciaMs;
}

/** Fecha de emisión de la cuenta por cobrar: el día de la confirmación tal como lo informó E-Commerce. */
export function fechaEmision(fechaConfirmacion: string): string {
  return fechaConfirmacion.slice(0, 10);
}

/** Descripción por defecto de la operación financiera. */
export function descripcionCobro(idPedido: number, idVenta: number): string {
  return `Cobro pedido ${idPedido}, venta ${idVenta}`;
}

/** ID de usuario válido (entero positivo BIGINT) o null. */
export function idUsuarioValido(valor: string | undefined): string | null {
  const v = valor?.trim();
  return v && /^[1-9]\d{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n ? v : null;
}
