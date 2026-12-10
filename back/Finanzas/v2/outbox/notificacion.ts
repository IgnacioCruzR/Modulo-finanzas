// Formato de la notificación y políticas de entrega, sin dependencias de NestJS.
import { createHmac } from 'node:crypto';
import type { NotificacionPago, ResultadoPago, TipoEvento, Destinatario } from '../contratos/integracion-compras.contrato';
import type { ResolucionReembolsoPostventa } from '../contratos/integracion-postventa.contrato';

export const RUTA_RESOLUCION_POSTVENTA = /\/api\/postventa\/reembolsos\/%7Bid_reembolso%7D\/notificacion-finanzas$/i;

export interface FilaEvento {
  secuencia: string;
  id_evento: string;
  tipo_evento: string;
  version: number;
  agregado_tipo: string;
  agregado_id: string;
  destinatario: string;
  payload: unknown;
  fecha_creacion: Date | string;
}

/** Sobre común a push y pull. El cuerpo enviado es exactamente JSON.stringify de este objeto. */
export function construirNotificacion(fila: FilaEvento): NotificacionPago {
  return {
    id_evento: fila.id_evento,
    tipo: fila.tipo_evento as TipoEvento,
    version: Number(fila.version) as 1,
    secuencia: String(fila.secuencia),
    fecha: new Date(fila.fecha_creacion).toISOString(),
    fuente: 'finanzas',
    destinatario: fila.destinatario as Destinatario,
    agregado: { tipo: 'operacion_financiera', id: String(fila.agregado_id) },
    datos: fila.payload as ResultadoPago,
  };
}

export function construirResolucionPostventa(base: URL, evento: NotificacionPago): { url: URL; datos: ResolucionReembolsoPostventa } | null {
  const { estado, origen, id_operacion, referencias, fecha_ejecucion, movimiento, autorizacion } = evento.datos;
  const id = referencias.id_reembolso;
  const aprobada = evento.tipo === 'pago.ejecutado';
  if (evento.destinatario !== 'postventa' || origen !== 'reembolso' || !id || !/^[1-9]\d*$/.test(id)
    || id_operacion !== evento.agregado.id
    || (!aprobada && evento.tipo !== 'pago.rechazado')
    || estado !== (aprobada ? 'ejecutada' : 'rechazada')
    || (aprobada && (!fecha_ejecucion || movimiento?.tipo_flujo !== 'egreso' || !movimiento.id_mov_fin))) return null;

  const url = new URL(base);
  url.pathname = url.pathname.replace(/%7Bid_reembolso%7D/i, id);
  return { url, datos: {
    estado: aprobada ? 'aprobado' : 'rechazado',
    id_operacion_finanzas: `FIN-${evento.agregado.id}`,
    detalle: aprobada ? 'Pago confirmado' : autorizacion?.observacion || 'Reembolso rechazado',
  } };
}

/** "sha256=<hex>" del cuerpo exacto. El receptor recalcula y compara en tiempo constante. */
export function firmarCuerpo(cuerpo: string, secreto: string): string {
  return 'sha256=' + createHmac('sha256', secreto).update(cuerpo, 'utf8').digest('hex');
}

/** Espera exponencial con tope: base·2^(intento−1), máximo maxMs. intento empieza en 1. */
export function calcularEspera(intento: number, baseMs: number, maxMs: number): number {
  const exponente = Math.min(Math.max(intento - 1, 0), 30);
  return Math.min(baseMs * 2 ** exponente, maxMs);
}

/** 2xx confirma la entrega. 4xx (salvo 408/429) es definitivo: reintentar no lo arreglará. */
export function clasificarRespuesta(status: number): 'entregado' | 'reintentar' | 'definitivo' {
  if (status >= 200 && status < 300) return 'entregado';
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return 'definitivo';
  return 'reintentar';
}

/** URL de webhook: http(s), sin credenciales, query ni fragmento. */
export function urlWebhookValida(valor: string | undefined): URL | null {
  if (!valor) return null;
  const url = URL.parse(valor);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
  return url;
}
