/** Sobre JSON común. Cada combinación de fuente, tipo y versión define sus propios datos. */
export interface EventoErp<Fuente extends string, Tipo extends string, Version extends number, Datos> {
  /** UUID asignado por el emisor al crear el evento. */
  id_evento: string;
  tipo: Tipo;
  /** Entero positivo, empezando en 1 para cada combinación de fuente y tipo. */
  version: Version;
  /** Instante de emisión en ISO 8601 con zona horaria. */
  fecha: string;
  fuente: Fuente;
  datos: Datos;
}
