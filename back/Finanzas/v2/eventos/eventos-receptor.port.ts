import type { EventoErp } from '../contratos/evento-erp.contrato';

export const PROCESADOR_EVENTOS_ERP = Symbol('PROCESADOR_EVENTOS_ERP');

export type SobreEventoEntrante = EventoErp<string, string, number, Record<string, unknown>>;

export type PermisoEvento = Pick<SobreEventoEntrante, 'fuente' | 'tipo' | 'version'>;

/** El contexto se obtiene del guard y sus permisos se asignan en el servidor. */
export type ContextoEmisorEvento =
  | { modo: 'local' }
  | { modo: 'servicio'; id_servicio: string; permisos: readonly PermisoEvento[] };

export interface ProcesadorEventosErp {
  /** Valida los datos del evento y devuelve el resultado solo después de confirmarlo. */
  procesar(evento: SobreEventoEntrante, emisor: ContextoEmisorEvento): Promise<{ creado: boolean; resultado: unknown }>;
}
