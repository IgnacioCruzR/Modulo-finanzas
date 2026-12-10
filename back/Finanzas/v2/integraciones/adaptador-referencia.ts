export type RecursoExterno = 'venta' | 'orden_compra' | 'reembolso' | 'usuario';
export type ResultadoReferencia = 'valida' | 'invalida' | 'inexistente' | 'no_habilitada';
export type FalloReferencia = Exclude<ResultadoReferencia, 'valida'>;

// El adaptador del dueño confirma identidad y elegibilidad para Finanzas.
export interface AdaptadorReferencia<Detalle = never> {
  consultar(id: string): Promise<ResultadoReferencia>;
  consultarDetalle?(id: string, token: string): Promise<Detalle | FalloReferencia>;
}
