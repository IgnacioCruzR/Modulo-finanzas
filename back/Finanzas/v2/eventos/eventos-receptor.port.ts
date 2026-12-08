import type { EventoErp } from '../contratos/evento-erp.contrato';

export const PROCESADOR_EVENTOS_ERP = Symbol('PROCESADOR_EVENTOS_ERP');

export type SobreEventoEntrante = EventoErp<string, string, number, Record<string, unknown>>;

/** El contexto de servicio se obtendrá del principal verificado por SCRUM-43. */
export type ContextoEmisorEvento =
  | { modo: 'local' }
  | { modo: 'servicio'; id_servicio: string; fuentes: readonly string[] };

export interface ProcesadorEventosErp {
  /** Valida los datos del evento y devuelve el resultado solo después de confirmarlo. */
  procesar(evento: SobreEventoEntrante, emisor: ContextoEmisorEvento): Promise<{ creado: boolean; resultado: unknown }>;
}
