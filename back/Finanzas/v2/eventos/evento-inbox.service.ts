import { ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import type { Resultado } from '../compras/integracion-compras.service';
import type { EventoErp } from '../contratos/evento-erp.contrato';

@Injectable()
export class EventoInboxService {
  constructor(private readonly db: DataSource) {}

  async registrar<T>(
    evento: EventoErp<string, string, number, unknown>,
    referencia: string,
    aplicar: (m: EntityManager) => Promise<Resultado<T>>,
    antesDeMigrar?: () => Promise<Resultado<T>>,
  ): Promise<Resultado<T>> {
    const [{ disponible }] = await this.db.query("SELECT to_regclass('finanzas.evento_inbox') IS NOT NULL AS disponible");
    if (!disponible) {
      if (antesDeMigrar) return antesDeMigrar();
      throw new ServiceUnavailableException({
        statusCode: 503, codigo: 'INBOX_NO_DISPONIBLE', message: 'Falta aplicar la migración de recepción de eventos.',
      });
    }

    // Los manejadores pasan DTOs validados, con las propiedades en el orden declarado.
    const huella = createHash('sha256').update(JSON.stringify([evento.fecha, evento.datos])).digest();
    const clave = [evento.fuente, evento.id_evento, evento.tipo, evento.version, referencia, huella];
    return this.db.transaction('READ COMMITTED', async m => {
      const [nuevo] = await m.query(
        `INSERT INTO finanzas.evento_inbox(fuente,id_evento,tipo,version,referencia_externa,huella)
         VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (fuente,id_evento) DO NOTHING RETURNING id_evento`, clave);
      if (!nuevo) {
        const [previo] = await m.query(
          `SELECT tipo=$3 AND version=$4 AND referencia_externa=$5 AND huella=$6 AS coincide
           FROM finanzas.evento_inbox WHERE fuente=$1 AND id_evento=$2`, clave);
        if (!previo?.coincide) {
          throw new ConflictException({
            statusCode: 409, codigo: 'ID_EVENTO_REUTILIZADO', message: 'El id_evento ya se recibió con otro contrato o contenido.',
          });
        }
      }
      const resultado = await aplicar(m);
      if (!nuevo && resultado.creado) throw new ConflictException('El evento confirmado perdió su referencia de negocio.');
      return resultado;
    });
  }
}
