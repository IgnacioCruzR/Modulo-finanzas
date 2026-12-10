import type { EventoErp } from './evento-erp.contrato';
import type { MetodoPago, NotificacionPago, ResultadoPago } from './integracion-compras.contrato';

export const TIPO_EVENTO_REEMBOLSO = 'reembolso.solicitado' as const;
export const VERSION_EVENTO_REEMBOLSO = 1 as const;

/** Finanzas registra la solicitud como pendiente de validación comercial. */
export interface ReembolsoSolicitadoDatos {
  /** ID de Postventa, entero positivo seguro en JSON y clave de negocio en Finanzas. */
  id_reembolso: number;
  /** Importe parcial positivo, en CLP enteros, igual al confirmado por Postventa. */
  monto: number;
  metodo_pago?: MetodoPago | null;
  /** Nota opcional de Finanzas. El motivo comercial se consulta durante la revisión. */
  descripcion?: string;
}

/** GET {INTEGRATION_REEMBOLSO_URL}/{id_reembolso} con el Bearer vigente de RRHH. */
export interface ReembolsoPostventa {
  id: string;
  habilitada: boolean;
  id_venta: string;
  id_pedido: string;
  id_pago: string;
  monto: number;
  moneda: 'CLP';
  estado: string;
  motivo: string;
  fecha_solicitud: string;
}

export type EventoReembolsoSolicitado = EventoErp<
  'postventa', typeof TIPO_EVENTO_REEMBOLSO, typeof VERSION_EVENTO_REEMBOLSO, ReembolsoSolicitadoDatos
>;

/** Notificación existente para operaciones de reembolso, con o sin solicitud de integración. */
export interface NotificacionReembolso extends NotificacionPago {
  destinatario: 'postventa';
  datos: ResultadoPago & {
    origen: 'reembolso';
    referencias: ResultadoPago['referencias'] & { id_reembolso: string };
    obligacion: null;
  };
}

/** Cuerpo del callback acordado. El ID del reembolso va en la ruta y el UUID en `Idempotency-Key`. */
export interface ResolucionReembolsoPostventa {
  estado: 'aprobado' | 'rechazado';
  id_operacion_finanzas: string;
  /** Confirmación del egreso local o motivo del rechazo. */
  detalle: string;
}
