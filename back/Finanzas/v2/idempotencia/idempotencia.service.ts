import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';

export interface EntradaIdempotente {
  emisor: 'compras' | 'ecommerce' | 'postventa' | 'rrhh';
  tipo: string;
  claveEvento: string;
  claveNegocio: string;
  evento: object;
  negocio: object;
}
export interface ResultadoIdempotente<T> { creado: boolean; datos: T }
interface Referencias { id_cxc?: string; id_cxp?: string; id_factura?: string }
interface ResultadoFinanciero extends Referencias { id_operacion?: string; referencias?: Referencias }
export class ConflictoIdempotenciaException extends ConflictException {
  constructor(readonly ambito: 'evento' | 'negocio') {
    super(ambito === 'evento'
      ? 'El identificador del evento ya fue aceptado con otro contenido.'
      : 'La referencia de negocio ya fue aceptada con otro contenido.');
  }
}

/** Orden de propiedades irrelevante; no elimina campos ni cambia valores o arrays. */
export function canonico(valor: unknown): string {
  if (valor === null || typeof valor !== 'object') {
    const json = JSON.stringify(valor);
    if (json === undefined) throw new BadRequestException('Contenido no serializable.');
    return json;
  }
  if (Array.isArray(valor)) return '[' + valor.map(canonico).join(',') + ']';
  const objeto = valor as Record<string, unknown>;
  return '{' + Object.keys(objeto).filter(k => objeto[k] !== undefined).sort()
    .map(k => JSON.stringify(k) + ':' + canonico(objeto[k])).join(',') + '}';
}
const huella = (contenido: string) => createHash('sha256').update(contenido).digest('hex');

@Injectable()
export class IdempotenciaService {
  constructor(private readonly db: DataSource) {}

  /** El callback debe escribir únicamente usando m: efectos, resultado e inbox comparten COMMIT. */
  async procesar<T>(e: EntradaIdempotente,
    ejecutar: (m: EntityManager) => Promise<ResultadoIdempotente<T>>,
    recuperar?: (m: EntityManager, original: T) => Promise<T>,
    { transaccion, opcional = false }: { transaccion?: EntityManager; opcional?: boolean } = {},
  ): Promise<ResultadoIdempotente<T>> {
    this.validarClave(e.emisor, 30); this.validarClave(e.tipo, 80);
    this.validarClave(e.claveEvento, 200); this.validarClave(e.claveNegocio, 200);
    const evento = canonico(e.evento), negocio = canonico(e.negocio);
    const procesar = async (m: EntityManager) => {
      const [{ disponible }] = await m.query("SELECT to_regclass('finanzas.evento_recibido') IS NOT NULL AS disponible");
      if (!disponible) {
        if (opcional) return ejecutar(m);
        throw new ServiceUnavailableException('Falta aplicar 13_idempotencia.sql.');
      }
      // Evento primero, negocio después, ambos antes de bloquear caja o filas financieras.
      await m.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [canonico(['us14-evento', e.emisor, e.claveEvento])]);
      const [previo] = await m.query(`SELECT e.huella AS huella_evento,e.contenido AS evento,p.*
        FROM finanzas.evento_recibido e JOIN finanzas.procesamiento_externo p USING(id_procesamiento)
        WHERE e.emisor=$1 AND e.clave_evento=$2`, [e.emisor,e.claveEvento]);
      if (previo) {
        if (previo.tipo !== e.tipo || previo.clave_negocio !== e.claveNegocio || previo.huella_evento !== huella(evento)
          || canonico(previo.evento) !== evento) throw new ConflictoIdempotenciaException('evento');
        return { creado: false, datos: recuperar ? await recuperar(m, previo.resultado) : previo.resultado };
      }
      await m.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [canonico(['us14-negocio', e.emisor, e.tipo, e.claveNegocio])]);
      let [proceso] = await m.query(`SELECT * FROM finanzas.procesamiento_externo
        WHERE emisor=$1 AND tipo=$2 AND clave_negocio=$3`, [e.emisor,e.tipo,e.claveNegocio]);
      let creado = false;
      if (proceso) {
        if (proceso.huella !== huella(negocio) || canonico(proceso.contenido) !== negocio) {
          throw new ConflictoIdempotenciaException('negocio');
        }
      } else {
        const resultado = await ejecutar(m);
        // Las respuestas de los contratos vigentes ya contienen las referencias financieras.
        const datos = resultado.datos as ResultadoFinanciero;
        const refs = datos.referencias ?? datos;
        [proceso] = await m.query(`INSERT INTO finanzas.procesamiento_externo
          (emisor,tipo,clave_negocio,contenido,huella,resultado,id_cxc,id_cxp,id_operacion,id_factura)
          VALUES($1,$2,$3,$4::jsonb,$5,$6::jsonb,$7,$8,$9,$10) RETURNING *`,
          [e.emisor,e.tipo,e.claveNegocio,negocio,huella(negocio),JSON.stringify(resultado.datos),
            refs.id_cxc ?? null,refs.id_cxp ?? null,datos.id_operacion ?? null,refs.id_factura ?? null]);
        creado = resultado.creado;
      }
      await m.query(`INSERT INTO finanzas.evento_recibido(emisor,tipo,clave_evento,contenido,huella,id_procesamiento)
        VALUES($1,$2,$3,$4::jsonb,$5,$6)`, [e.emisor,e.tipo,e.claveEvento,evento,huella(evento),proceso.id_procesamiento]);
      return { creado, datos: recuperar ? await recuperar(m, proceso.resultado) : proceso.resultado };
    };
    return transaccion ? procesar(transaccion) : this.db.transaction(procesar);
  }

  async disponible(): Promise<boolean> {
    const [{ disponible }] = await this.db.query(`SELECT to_regclass('finanzas.evento_recibido') IS NOT NULL
      AND to_regclass('finanzas.procesamiento_externo') IS NOT NULL AS disponible`);
    return disponible;
  }

  /** Resultado inicial persistido y vínculos actuales, sin modificar el snapshot ni el historial. */
  async consultar(emisor: string, clave: string) {
    this.validarClave(emisor, 30); this.validarClave(clave, 200);
    const [{ disponible }] = await this.db.query("SELECT to_regclass('finanzas.evento_recibido') IS NOT NULL AS disponible");
    if (!disponible) throw new ServiceUnavailableException('Falta aplicar 13_idempotencia.sql.');
    const [evento] = await this.db.query(`SELECT e.clave_evento,e.emisor,e.tipo,e.fecha_recepcion,
      p.id_procesamiento,p.clave_negocio,p.huella,p.resultado AS resultado_inicial,
      p.id_cxc,p.id_cxp,p.id_factura,p.id_operacion,o.estado AS estado_actual,m.id_mov_fin
      FROM finanzas.evento_recibido e JOIN finanzas.procesamiento_externo p USING(id_procesamiento)
      LEFT JOIN finanzas.operacion_financiera o ON o.id_operacion=p.id_operacion
      LEFT JOIN finanzas.movimiento_financiero m ON m.id_operacion=p.id_operacion
      WHERE e.emisor=$1 AND e.clave_evento=$2`, [emisor,clave]);
    if (!evento) throw new NotFoundException('Evento aceptado no encontrado.');
    return evento;
  }

  private validarClave(clave: string, max: number) {
    if (typeof clave !== 'string' || !clave.trim() || clave.length > max) throw new BadRequestException('Clave de idempotencia inválida.');
  }
}
