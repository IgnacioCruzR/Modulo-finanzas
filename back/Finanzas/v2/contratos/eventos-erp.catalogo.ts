import type { EventoErp } from './evento-erp.contrato';
import {
  DESTINATARIOS, TIPOS_EVENTO, TIPO_EVENTO_FACTURA_VALIDADA, TIPO_EVENTO_SOLICITUD_PAGO, VERSION_CONTRATO,
  type Destinatario, type EventoFacturaValidada, type EventoSolicitudPago, type NotificacionPago,
} from './integracion-compras.contrato';
import {
  TIPO_EVENTO_COBRO, VERSION_CONTRATO_ECOMMERCE, type EventoCobroConfirmado,
} from './integracion-ecommerce.contrato';
import {
  TIPO_EVENTO_REEMBOLSO, VERSION_EVENTO_REEMBOLSO, type EventoReembolsoSolicitado,
} from './integracion-postventa.contrato';

type IdentidadEvento<Evento extends EventoErp<string, string, number, unknown>> =
  Evento extends unknown ? Pick<Evento, 'fuente' | 'tipo' | 'version'> : never;

type EntradaCatalogo =
  | (IdentidadEvento<EventoCobroConfirmado | EventoReembolsoSolicitado> & { estado: 'implementado' })
  | (IdentidadEvento<EventoFacturaValidada | EventoSolicitudPago> & { estado: 'propuesto' });

/** Catálogo de contratos desde Finanzas. El estado de propuesta indica que falta acuerdo externo. */
export const CATALOGO_EVENTOS_ERP = {
  entrada: [
    { fuente: 'ecommerce', tipo: TIPO_EVENTO_COBRO, version: VERSION_CONTRATO_ECOMMERCE, estado: 'implementado' },
    { fuente: 'compras', tipo: TIPO_EVENTO_FACTURA_VALIDADA, version: VERSION_CONTRATO, estado: 'propuesto' },
    { fuente: 'compras', tipo: TIPO_EVENTO_SOLICITUD_PAGO, version: VERSION_CONTRATO, estado: 'propuesto' },
    { fuente: 'postventa', tipo: TIPO_EVENTO_REEMBOLSO, version: VERSION_EVENTO_REEMBOLSO, estado: 'implementado' },
  ] as const satisfies readonly EntradaCatalogo[],
  // Eventos del Outbox antes de adaptar el cuerpo a un receptor externo.
  salida: TIPOS_EVENTO.map(tipo => ({
    fuente: 'finanzas', tipo, version: VERSION_CONTRATO, estado: 'implementado', destinatarios: DESTINATARIOS,
  } as const satisfies IdentidadEvento<NotificacionPago> & { estado: 'implementado'; destinatarios: typeof DESTINATARIOS })),
  entregaResultados: {
    compras: 'consulta-rest',
    ventas: 'pendiente-confirmacion',
    postventa: 'callback-resolucion',
    rrhh: 'resultado-liquidacion',
  } as const satisfies Record<Destinatario, string>,
};
