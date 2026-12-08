import type { EventoErp } from './evento-erp.contrato';
import type { MetodoPago, NotificacionPago, ResultadoPago } from './integracion-compras.contrato';

export const TIPO_EVENTO_REEMBOLSO = 'reembolso.solicitado' as const;
export const VERSION_EVENTO_REEMBOLSO = 1 as const;

/** Propuesta basada en los campos de la operación financiera de reembolso. */
export interface ReembolsoSolicitadoDatos {
  /** ID de Postventa, entero positivo seguro en JSON. Clave de negocio propuesta. */
  id_reembolso: number;
  /** Importe positivo en CLP con hasta dos decimales, según la operación existente. */
  monto: number;
  metodo_pago?: MetodoPago | null;
  descripcion?: string;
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
