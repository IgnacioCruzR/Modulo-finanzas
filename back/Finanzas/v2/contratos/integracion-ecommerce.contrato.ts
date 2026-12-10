/**
 * Contrato de integración E-Commerce y Ventas ⇄ Finanzas, versión 1 (propuesta).
 *
 * Fuente de verdad en código de los payloads descritos en
 * docs/CONTRATO_INTEGRACION_ECOMMERCE.md. Solo tipos: sin dependencias de NestJS
 * ni de otros archivos, para que otros equipos puedan copiar el archivo tal cual.
 *
 * Convenciones:
 * - Entradas: IDs de E-Commerce y montos como números JSON. Montos en CLP enteros.
 * - Salidas: BIGINT y NUMERIC como cadenas ("45990.00"), igual que el resto de la API.
 * - Fechas: instantes en ISO 8601 con zona horaria.
 * - Idempotencia: la clave es datos.id_pago.
 */

export const VERSION_CONTRATO_ECOMMERCE = 1 as const;

// ---------------------------------------------------------------------------
// Catálogos
// ---------------------------------------------------------------------------
export const TIPO_EVENTO_COBRO = 'cobro.confirmado' as const;
export const METODOS_PAGO_ECOMMERCE = ['tarjeta', 'transferencia'] as const;
/**
 * Solo se reciben pagos en estado "pagada" (vocabulario de E-Commerce). Los pagos en
 * pendiente, abierta, revision, expirada o fallida no se envían; si llegan, se rechazan con 400.
 * "revision" (monto cobrado distinto del pedido) lo concilia E-Commerce antes de avisar.
 */
export const ESTADOS_PAGO_ECOMMERCE = ['pagada'] as const;
export const ESTADOS_AUTORIZACION = ['pendiente', 'autorizada', 'rechazada'] as const;
/** Eventos disponibles en el Outbox para "ventas". El mecanismo externo está pendiente de confirmación. */
export const TIPOS_NOTIFICACION_COBRO = ['pago.solicitado', 'pago.ejecutado', 'pago.rechazado'] as const;
/** Códigos estables de error (§4 del contrato). El consumidor decide con el código, no con el texto. */
export const CODIGOS_ERROR_COBRO = [
  'FORMATO_INVALIDO',           // 400
  'ESTADO_PAGO_NO_CONFIRMADO',  // 400
  'VENTA_INEXISTENTE',          // 400
  'NO_AUTORIZADO',              // 403
  'COBRO_NO_ENCONTRADO',        // 404
  'ID_PAGO_REUTILIZADO',        // 409
  'VENTA_YA_COBRADA',           // 409
  'COBRO_PARCIAL',              // 409
  'VENTA_ANULADA',              // 409
  'VENTA_NO_HABILITADA',        // 409
  'PEDIDO_CON_OTRA_VENTA',      // 409
  'CAJA_NO_DISPONIBLE',         // 409
  'CONFLICTO',                  // 409, conflicto no clasificado
  'ERROR_INTERNO',              // 500
  'VENTA_NO_VERIFICABLE',       // 503
  'INTEGRACION_NO_CONFIGURADA', // 503
] as const;

export type MetodoPagoEcommerce = typeof METODOS_PAGO_ECOMMERCE[number];
export type EstadoPagoEcommerce = typeof ESTADOS_PAGO_ECOMMERCE[number];
/** pendiente → (autorizada | rechazada). Ambos estados finales son definitivos. */
export type EstadoAutorizacion = typeof ESTADOS_AUTORIZACION[number];
export type TipoNotificacionCobro = typeof TIPOS_NOTIFICACION_COBRO[number];
export type CodigoErrorCobro = typeof CODIGOS_ERROR_COBRO[number];
/** Estado de la operación financiera en Finanzas. */
export type EstadoOperacion = 'pendiente' | 'rechazada' | 'ejecutada';
export type EstadoObligacion = 'pendiente' | 'parcial' | 'pagada' | 'anulada';

// ---------------------------------------------------------------------------
// 1. Evento entrante: cobro confirmado (E-Commerce → Finanzas)
//    POST /api/finanzas/integracion/ecommerce/cobros
// ---------------------------------------------------------------------------
export interface CobroConfirmadoDatos {
  /**
   * Venta en E-Commerce. Si no tiene cuenta por cobrar, Finanzas la crea por monto_total.
   * La definición de este identificador y su relación con id_pedido están pendientes de acuerdo.
   */
  id_venta: number;
  /** Pedido que originó la venta. Un pedido corresponde siempre a la misma venta. */
  id_pedido: number;
  /** Cliente en E-Commerce. Referencia lógica. */
  id_cliente: number;
  /**
   * ID interno del pago en E-Commerce (no el ID de sesión de la pasarela): 1-64 caracteres
   * [A-Za-z0-9._:-], empieza con alfanumérico. Clave de idempotencia.
   */
  id_pago: string;
  /** CLP entero (moneda sin decimales). Debe ser igual al total de la venta: no hay pagos parciales. */
  monto_total: number;
  metodo_pago: MetodoPagoEcommerce;
  /** Siempre "pagada". */
  estado_pago: EstadoPagoEcommerce;
  /** Instante ISO 8601 con zona en que E-Commerce marcó el pago como pagado. No futuro (tolerancia 5 min). */
  fecha_confirmacion: string;
  /**
   * Hasta 100 caracteres. Tarjeta: ID de la transacción en la pasarela (Stripe).
   * Transferencia: código que el analista busca en la cartola.
   */
  referencia_transaccion: string;
}

/** Sobre del evento enviado por E-Commerce. Los campos desconocidos se rechazan. */
export interface EventoCobroConfirmado {
  /** UUID generado por E-Commerce. Trazabilidad; la idempotencia usa datos.id_pago. */
  id_evento: string;
  tipo: typeof TIPO_EVENTO_COBRO;
  version: typeof VERSION_CONTRATO_ECOMMERCE;
  /** Instante de emisión del evento. */
  fecha: string;
  fuente: 'ecommerce';
  datos: CobroConfirmadoDatos;
}

// ---------------------------------------------------------------------------
// 2. Resultado del cobro (Finanzas → E-Commerce)
//    Respuesta del POST, GET /api/finanzas/integracion/ecommerce/cobros/:id_pago
//    y campo `datos` de cada notificación: mismo formato.
// ---------------------------------------------------------------------------

/** Output acordado entre los grupos. */
export interface ResumenCobro {
  /** ID de operación financiera. */
  id_operacion: string;
  id_venta: string;
  id_pedido: string;
  id_cliente: string;
  id_pago: string;
  metodo_pago: MetodoPagoEcommerce;
  referencia_transaccion: string;
  fecha_confirmacion: string;
  /** id_evento del cobro.confirmado que originó el registro. */
  id_evento_origen: string;
  /** Estado de autorización financiera. */
  estado_autorizacion: EstadoAutorizacion;
  /** Confirmación del registro del ingreso: true solo si se generó el movimiento de caja. */
  ingreso_registrado: boolean;
  /** Instante en que Finanzas registró el cobro. */
  fecha_registro: string;
  /** Instante del movimiento de ingreso en caja. null hasta que se autoriza. */
  fecha_ingreso: string | null;
  /** ID del movimiento financiero. null hasta que se autoriza. */
  id_mov_fin: string | null;
  /** Motivo de rechazo. Solo cuando estado_autorizacion = rechazada. */
  motivo_rechazo: string | null;
}

/** Compatible con ResultadoPago del contrato de Compras, más el bloque `cobro`. */
export interface ResultadoCobro {
  id_operacion: string;
  estado: EstadoOperacion;
  origen: 'cobro';
  monto: string;
  moneda: 'CLP';
  metodo_pago: MetodoPagoEcommerce | null;
  descripcion: string | null;
  fecha_solicitud: string;
  /** Solo cuando estado = ejecutada. */
  fecha_ejecucion: string | null;
  /** id_pago se guarda como referencia_externa con modulo_origen = "ventas". */
  solicitud: {
    id_solicitud: string;
    modulo_origen: 'ventas';
    referencia_externa: string;
    id_solicitante: string | null;
    fecha_registro: string;
  } | null;
  referencias: { id_cxc: string; id_venta: string };
  /** Estado de la cuenta por cobrar al confirmar la transacción. */
  obligacion: { estado: EstadoObligacion; saldo_pendiente: string };
  /** null mientras está pendiente. En un rechazo, `observacion` es el motivo. */
  autorizacion: {
    decision: 'aprobada' | 'rechazada';
    observacion: string | null;
    id_autorizador: string;
    fecha_autorizacion: string;
  } | null;
  /** Solo cuando estado = ejecutada. */
  movimiento: { id_mov_fin: string; tipo_flujo: 'ingreso'; fecha_movimiento: string } | null;
  /**
   * Siempre presente en respuestas de la integración. En notificaciones a "ventas", null si el
   * cobro se creó directamente en Finanzas. Las notificaciones a Compras y Postventa no traen la clave.
   * En cada notificación describe el estado de ESE evento (pago.solicitado → pendiente).
   */
  cobro: ResumenCobro | null;
}

// ---------------------------------------------------------------------------
// 3. Notificación de cobro (Outbox existente)
//    Push: POST {OUTBOX_VENTAS_URL}   ·   Pull: GET /api/finanzas/eventos?destinatario=ventas
// ---------------------------------------------------------------------------
export interface NotificacionCobro {
  /** UUID. El consumidor debe deduplicar por este valor (entrega al menos una vez). */
  id_evento: string;
  tipo: TipoNotificacionCobro;
  version: 1;
  /** Orden de creación en Finanzas (cadena BIGINT). Sirve como cursor de lectura. */
  secuencia: string;
  fecha: string;
  fuente: 'finanzas';
  destinatario: 'ventas';
  agregado: { tipo: 'operacion_financiera'; id: string };
  /** Los eventos persistidos antes de la migración 10 pueden omitir el bloque `cobro`. */
  datos: Omit<ResultadoCobro, 'cobro'> & { cobro?: ResultadoCobro['cobro'] };
}

/** Cabeceras HTTP del envío push hacia E-Commerce. */
export interface CabecerasNotificacionCobro {
  'Content-Type': 'application/json';
  /** = id_evento */
  'Idempotency-Key': string;
  'X-Finanzas-Evento': TipoNotificacionCobro;
  /** "sha256=<hex>" HMAC-SHA256 del cuerpo exacto con el secreto compartido. Solo si está configurado. */
  'X-Finanzas-Firma'?: string;
}

// ---------------------------------------------------------------------------
// 4. Errores
// ---------------------------------------------------------------------------
/** Cuerpo de toda respuesta de error de las rutas de E-Commerce. */
export interface ErrorCobro {
  /** Código HTTP: 400, 403, 404, 409, 500 o 503. */
  statusCode: number;
  /** Nombre del código HTTP, por ejemplo "Conflict". */
  error: string;
  /** Código estable para la lógica del consumidor. */
  codigo: CodigoErrorCobro;
  message: string | string[];
}

// ---------------------------------------------------------------------------
// 5. Lo que Finanzas consume de E-Commerce (pendiente de acuerdo)
//    GET {INTEGRATION_VENTA_URL}/{id_venta}
// ---------------------------------------------------------------------------
export interface VentaVerificada {
  /** Debe ser igual al id_venta solicitado. */
  id: string;
  habilitada: boolean;
  /** Propuestos: permiten verificar el pedido y detectar cobros parciales. */
  id_pedido?: string;
  id_cliente?: string;
  monto_total?: string;
}
