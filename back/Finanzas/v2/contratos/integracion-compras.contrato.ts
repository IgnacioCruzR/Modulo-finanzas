/**
 * Contrato de integración Compras ⇄ Finanzas, versión 1.
 *
 * Fuente de verdad en código de los payloads descritos en
 * docs/CONTRATO_INTEGRACION_COMPRAS.md. Se puede compartir con el contrato
 * común sin dependencias de NestJS.
 *
 * Convenciones:
 * - Entradas: IDs y montos como números JSON. Montos de factura en CLP enteros;
 *   montos de pago con hasta dos decimales.
 * - Salidas: BIGINT y NUMERIC como cadenas ("119000.00"), igual que el resto de la API.
 * - Fechas: DATE como "YYYY-MM-DD"; instantes en ISO 8601 con zona horaria.
 */

import type { EventoErp } from './evento-erp.contrato';

export const VERSION_CONTRATO = 1 as const;

// ---------------------------------------------------------------------------
// Catálogos
// ---------------------------------------------------------------------------
export const TIPOS_DTE = [33, 34] as const;               // 33 factura afecta, 34 factura exenta
export const METODOS_PAGO = ['efectivo', 'transferencia', 'tarjeta', 'simulado'] as const;
export const ESTADOS_PAGO = ['pendiente', 'rechazada', 'ejecutada'] as const;
export const TIPO_EVENTO_FACTURA_VALIDADA = 'factura.validada' as const;
export const TIPO_EVENTO_SOLICITUD_PAGO = 'pago.solicitado' as const;
export const TIPOS_EVENTO = ['pago.solicitado', 'pago.rechazado', 'pago.ejecutado'] as const;
export const DESTINATARIOS = ['compras', 'ventas', 'postventa', 'rrhh'] as const;

export type TipoDte = typeof TIPOS_DTE[number];
export type MetodoPago = typeof METODOS_PAGO[number];
/** pendiente → (rechazada | ejecutada). Ambos estados finales son definitivos. */
export type EstadoPago = typeof ESTADOS_PAGO[number];
export type TipoEvento = typeof TIPOS_EVENTO[number];
export type Destinatario = typeof DESTINATARIOS[number];
export type EstadoObligacion = 'pendiente' | 'parcial' | 'pagada' | 'anulada';

// ---------------------------------------------------------------------------
// 1. Recepción de facturas validadas
//    POST /api/finanzas/integracion/compras/facturas-validadas
// ---------------------------------------------------------------------------
export interface FacturaValidadaEntrada {
  /** ID de la factura en Compras. Clave de idempotencia: reenviar el mismo cuerpo devuelve 200. */
  id_factura_compras: number;
  /** Orden de compra. Si no existe obligación, Finanzas la crea por el total de la factura. */
  id_oc: number;
  id_proveedor: number;
  /** RUT del emisor, con o sin puntos, con guion y dígito verificador válido. */
  rut_proveedor: string;
  /** Opcional, 33 por defecto. */
  tipo_dte?: TipoDte;
  folio: number;
  monto_neto: number;
  /** Opcional, 0 por defecto. */
  monto_exento?: number;
  monto_iva: number;
  /** Debe ser monto_neto + monto_exento + monto_iva. */
  monto_total: number;
  fecha_emision: string;
  fecha_vencimiento?: string;
  /** Instante ISO 8601 con zona horaria en que Compras validó la factura. */
  fecha_validacion: string;
  /** Usuario de Compras que validó. */
  id_validador: number;
}

export interface FacturaValidadaRespuesta {
  id_factura: string;
  id_factura_compras: string;
  id_cxp: string;
  id_oc: string;
  id_proveedor: string;
  rut_proveedor: string;
  tipo_dte: TipoDte;
  folio: string;
  monto_neto: string;
  monto_exento: string;
  monto_iva: string;
  monto_total: string;
  moneda: 'CLP';
  fecha_emision: string;
  fecha_vencimiento: string | null;
  fecha_validacion: string;
  id_validador: string;
  fecha_recepcion: string;
  /** Suma de pagos ejecutados asociados a la factura. */
  monto_pagado: string;
  /** Suma de solicitudes pendientes asociadas a la factura. */
  monto_en_proceso: string;
  /** monto_total − monto_pagado − monto_en_proceso: lo que aún se puede solicitar. */
  saldo_disponible: string;
  obligacion: { id_cxp: string; estado: EstadoObligacion; monto_total: string; saldo_pendiente: string };
}

// ---------------------------------------------------------------------------
// 2. Solicitud de pago
//    POST /api/finanzas/integracion/compras/solicitudes-pago
//    GET  /api/finanzas/integracion/compras/solicitudes-pago/:referencia_externa
// ---------------------------------------------------------------------------
export interface SolicitudPagoEntrada {
  /** ID de la solicitud en Compras: 1-64 caracteres [A-Za-z0-9._:-], empieza con alfanumérico. Idempotencia. */
  referencia_externa: string;
  /** Factura ya recibida por Finanzas. */
  id_factura_compras: number;
  monto: number;
  /** Opcional al solicitar; Finanzas lo exige al aprobar. */
  metodo_pago?: MetodoPago;
  descripcion?: string;
  /** Usuario de Compras que solicita. */
  id_solicitante?: number;
}

/** Propuestas de evento. Los endpoints v1 siguen recibiendo los cuerpos planos. */
export type EventoFacturaValidada = EventoErp<
  'compras', typeof TIPO_EVENTO_FACTURA_VALIDADA, typeof VERSION_CONTRATO, FacturaValidadaEntrada
>;

export type EventoSolicitudPago = EventoErp<
  'compras', typeof TIPO_EVENTO_SOLICITUD_PAGO, typeof VERSION_CONTRATO, SolicitudPagoEntrada
>;

/** Respuesta de la solicitud y campo `datos` de cada notificación: mismo formato. */
export interface ResultadoPago {
  id_operacion: string;
  estado: EstadoPago;
  origen: 'cobro' | 'proveedor' | 'reembolso' | 'remuneracion';
  monto: string;
  moneda: 'CLP';
  metodo_pago: MetodoPago | null;
  descripcion: string | null;
  fecha_solicitud: string;
  /** Instante de ejecución local, solo cuando estado = ejecutada. */
  fecha_ejecucion: string | null;
  /** null si la operación se creó directamente en Finanzas y no por integración. */
  solicitud: {
    id_solicitud: string;
    modulo_origen: Destinatario;
    referencia_externa: string;
    id_solicitante: string | null;
    fecha_registro: string;
  } | null;
  /** Solo se incluyen las claves que aplican a la operación. */
  referencias: {
    id_cxp?: string; id_oc?: string;
    id_factura?: string; id_factura_compras?: string;
    id_proveedor?: string; rut_proveedor?: string; tipo_dte?: TipoDte; folio?: string;
    id_cxc?: string; id_venta?: string; id_reembolso?: string;
    id_remuneracion?: string; id_liquidacion?: string; id_empleado?: string; id_contrato?: string;
  };
  /** Estado de la cuenta por pagar/cobrar al confirmar. null para reembolsos y remuneraciones. */
  obligacion: { estado: EstadoObligacion; saldo_pendiente: string } | null;
  /** null mientras está pendiente. En un rechazo, `observacion` es el motivo. */
  autorizacion: {
    decision: 'aprobada' | 'rechazada';
    observacion: string | null;
    id_autorizador: string;
    fecha_autorizacion: string;
  } | null;
  /** Solo cuando estado = ejecutada. */
  movimiento: { id_mov_fin: string; tipo_flujo: 'ingreso' | 'egreso'; fecha_movimiento: string } | null;
  /** Solo para remuneraciones importadas desde RRHH (migración 14). */
  remuneracion?: {
    period: string; scheduledPaymentDate: string; financialOperationId: string;
    financialAuthorizationStatus: 'pendiente' | 'rechazada' | 'autorizada';
    registeredAmount: string; paymentExecutionDate: string | null;
    financialMovementId: string | null; rejectionReason: string | null;
    bankConfirmation: 'no_integrada'; paidAmount: null;
  };
  autorizador_rrhh?: { employeeId: string; role: 'JEFE_FINANZAS'; verifiedAt: string } | null;
}

// ---------------------------------------------------------------------------
// 3. Notificación (Outbox)
//    Push: POST {OUTBOX_<DESTINATARIO>_URL}   ·   Pull: GET /api/finanzas/eventos
// ---------------------------------------------------------------------------
/** Entrega al menos una vez. El consumidor deduplica por `id_evento`. */
export interface NotificacionPago extends EventoErp<'finanzas', TipoEvento, typeof VERSION_CONTRATO, ResultadoPago> {
  /** Orden de creación en Finanzas (cadena BIGINT). Sirve como cursor de lectura. */
  secuencia: string;
  destinatario: Destinatario;
  agregado: { tipo: 'operacion_financiera'; id: string };
}

/** Cabeceras HTTP del envío push. */
export interface CabecerasNotificacion {
  'Content-Type': 'application/json';
  /** = id_evento */
  'Idempotency-Key': string;
  'X-Finanzas-Evento': TipoEvento;
  /** "sha256=<hex>" HMAC-SHA256 del cuerpo exacto con el secreto compartido. Solo si está configurado. */
  'X-Finanzas-Firma'?: string;
}
