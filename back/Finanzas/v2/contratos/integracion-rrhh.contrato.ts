/**
 * Los tipos `Remuneracion` de este bloque corresponden a la propuesta histórica de Finanzas.
 * El receptor HTTP actual usa `ResultadoParaRrhh`, declarado al final.
 * Especificación: docs/PROPUESTA_INTEGRACION_RRHH.md.
 * IDs de entrada: enteros positivos <= Number.MAX_SAFE_INTEGER.
 * IDs de salida: cadenas, como BIGINT/NUMERIC del modelo financiero.
 */
export const ESTADO_CONTRATO_RRHH = 'propuesta-finanzas' as const;
export const VERSION_CONTRATO_RRHH = 1 as const;
export const EVENTO_SOLICITUD_REMUNERACION = 'remuneracion.pago_solicitado' as const;
export const EVENTOS_RESULTADO_REMUNERACION = [
  'remuneracion.pago_registrado',
  'remuneracion.pago_rechazado',
  'remuneracion.egreso_registrado',
] as const;

export interface SolicitudRemuneracionDatos {
  /** Referencia estable de 1-64 caracteres [A-Za-z0-9._:-]; inicia con alfanumérico. */
  id_solicitud_pago_rrhh: string;
  id_empleado: number;
  id_contrato: number;
  /** Una solicitud por liquidación individual, no por nómina completa. */
  id_liquidacion: number;
  /** Versión del documento de RRHH, no versión del contrato de integración. */
  version_liquidacion: number;
  /** Agrupación informativa opcional; no identifica el pago individual. */
  id_nomina?: number;
  /** YYYY-MM, debe corresponder al período declarado en la liquidación. */
  periodo_remuneracion: string;
  /** Monto completo, entero positivo en CLP; máximo propuesto 9999999999999. */
  monto_liquido: number;
  moneda: 'CLP';
  /** YYYY-MM-DD en America/Santiago. Habilita la aprobación desde ese día. */
  fecha_programada_pago: string;
  /** Confirmación del emisor sobre el cálculo, no autorización financiera. */
  estado_calculo: 'definitivo';
  confirmacion_rrhh: {
    id_responsable: number;
    /** ISO 8601 con zona horaria; no puede ser futura salvo tolerancia de 5 minutos. */
    fecha: string;
  };
  /** Obligatoria para un nuevo intento tras rechazo; debe señalar la solicitud rechazada. */
  id_solicitud_anterior?: string;
}

export interface EventoSolicitudRemuneracion {
  /** UUID estable: un reintento conserva el UUID y el contenido completo. */
  id_evento: string;
  tipo: typeof EVENTO_SOLICITUD_REMUNERACION;
  version: typeof VERSION_CONTRATO_RRHH;
  /** ISO 8601 con zona horaria. */
  fecha: string;
  fuente: 'rrhh';
  datos: SolicitudRemuneracionDatos;
}

export interface ResultadoRemuneracion {
  id_solicitud_pago_rrhh: string;
  id_operacion: string;
  estado_operacion: 'pendiente' | 'rechazada' | 'ejecutada';
  estado_autorizacion_financiera: 'pendiente' | 'rechazada' | 'autorizada';
  id_liquidacion: string;
  version_liquidacion: number;
  id_empleado: string;
  id_contrato: string;
  periodo_remuneracion: string;
  fecha_programada_pago: string;
  monto_solicitado: string;
  moneda: 'CLP';
  /** 0.00 hasta ejecutar; al ejecutar coincide con el monto completo solicitado. */
  monto_egreso_registrado: string;
  /** Ejecución local, no fecha de transferencia bancaria. Null hasta ejecutar. */
  fecha_ejecucion_local: string | null;
  id_mov_fin: string | null;
  autorizacion: {
    id_autorizador: string;
    decision: 'aprobada' | 'rechazada';
    fecha: string;
  } | null;
  motivo_rechazo: string | null;
  /** Sin integración bancaria, Finanzas no afirma un monto efectivamente transferido. */
  confirmacion_bancaria: 'no_integrada';
  monto_efectivamente_pagado: null;
  fecha_pago_bancario: null;
}

export interface EventoResultadoRemuneracion {
  id_evento: string;
  tipo: typeof EVENTOS_RESULTADO_REMUNERACION[number];
  version: typeof VERSION_CONTRATO_RRHH;
  fecha: string;
  fuente: 'finanzas';
  /** Identificador del evento de entrada que originó el procesamiento. */
  correlacion: string;
  datos: ResultadoRemuneracion;
}

/** Cuerpo vigente de `POST /hr/liquidaciones/{payrollId}/resultado-financiero`. */
export type ResultadoParaRrhh = {
  /** UUID del Outbox, también enviado en `Idempotency-Key`. */
  eventId: string;
  payrollId: number;
  financialOperationId: string;
} & (
  | { status: 'pendiente' }
  | { status: 'rechazada'; rejectionReason: string }
  | {
    status: 'autorizada';
    /** Egreso registrado localmente, en CLP. */
    paidAmount: number;
    /** Fecha de ejecución local en America/Santiago, YYYY-MM-DD. */
    executionDate: string;
    financialMovementId: string;
  }
);
