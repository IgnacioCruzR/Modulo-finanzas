import { ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { conErroresDb } from '../errores-db';
import { EventoInboxService } from '../eventos/evento-inbox.service';
import { SeguimientosCrmClient } from './crm.client';
import type { DatosSeguimientoCrm, EventoSeguimientoCrm } from './crm.dto';

interface NotificacionCrm {
  id_evento: string;
  datos: DatosSeguimientoCrm;
  fecha_evento: Date;
  fecha_recepcion: Date;
  leido_en: Date | null;
}

interface SeguimientoVisible {
  id_evento: string | null;
  datos: DatosSeguimientoCrm;
  fecha_evento: Date | null;
  fecha_recepcion: Date | null;
  leido_en: Date | null;
  estado_vigente: boolean;
}

function seguimientoVigente(datos: DatosSeguimientoCrm,
  recibida?: Omit<SeguimientoVisible, 'datos' | 'estado_vigente'>): SeguimientoVisible {
  return {
    id_evento: recibida?.id_evento ?? null,
    fecha_evento: recibida?.fecha_evento ?? null,
    fecha_recepcion: recibida?.fecha_recepcion ?? null,
    leido_en: recibida?.leido_en ?? null,
    datos,
    estado_vigente: true,
  };
}

const CONSULTA = `SELECT s.id_evento, s.datos, s.fecha_evento, s.fecha_recepcion, l.leido_en
  FROM finanzas.seguimiento_crm s LEFT JOIN finanzas.seguimiento_crm_lectura l
    ON l.id_seguimiento_crm = s.id_seguimiento_crm AND l.id_usuario = $1`;
const TAMANO_PAGINA = 20;

@Injectable()
export class SeguimientosCrmService {
  private readonly logger = new Logger(SeguimientosCrmService.name);

  constructor(private readonly db: DataSource, private readonly inbox: EventoInboxService,
    private readonly fuente: SeguimientosCrmClient) {}

  recibir(evento: EventoSeguimientoCrm) {
    const id = evento.datos.id_seguimiento_crm;
    const datos = JSON.stringify(evento.datos);
    return conErroresDb(this.logger, () => this.inbox.registrar(evento, String(id), async m => {
      await this.exigirMigracion(m);
      const [nuevo]: { fecha_recepcion: Date }[] = await m.query(
        `INSERT INTO finanzas.seguimiento_crm(id_seguimiento_crm, id_evento, fecha_evento, datos)
         VALUES($1, $2, $3, $4::jsonb) ON CONFLICT (id_seguimiento_crm) DO NOTHING RETURNING fecha_recepcion`,
        [id, evento.id_evento, evento.fecha, datos]);
      if (nuevo) return { creado: true, datos: { id_seguimiento_crm: id, fecha_recepcion: nuevo.fecha_recepcion } };

      const [previo]: { coincide: boolean; fecha_recepcion: Date }[] = await m.query(
        `SELECT datos = $2::jsonb AS coincide, fecha_recepcion FROM finanzas.seguimiento_crm WHERE id_seguimiento_crm = $1`,
        [id, datos]);
      if (!previo?.coincide) throw new ConflictException({
        statusCode: 409, codigo: 'ID_SEGUIMIENTO_CRM_REUTILIZADO', message: 'El seguimiento CRM ya existe con otro contenido.',
      });
      return { creado: false, datos: { id_seguimiento_crm: id, fecha_recepcion: previo.fecha_recepcion } };
    }));
  }

  listar(usuario: number, antesDe?: string, autorizacion?: string) {
    return conErroresDb(this.logger, async () => {
      await this.exigirMigracion(this.db);
      const [recibidas, vigentes] = await Promise.all([
        this.db.query<NotificacionCrm[]>(`${CONSULTA} WHERE ($2::bigint IS NULL OR s.id_seguimiento_crm < $2)
          ORDER BY s.id_seguimiento_crm DESC LIMIT $3`, [usuario, antesDe ?? null, TAMANO_PAGINA + 1]),
        this.fuente.listar(autorizacion),
      ]);
      const combinadas = new Map<number, SeguimientoVisible>(recibidas.map(n => [n.datos.id_seguimiento_crm, { ...n, estado_vigente: false }]));
      if (vigentes.disponible) {
        const limite = antesDe === undefined ? Infinity : Number(antesDe);
        for (const datos of vigentes.datos) {
          const id = datos.id_seguimiento_crm;
          if (id < limite) combinadas.set(id, seguimientoVigente(datos, combinadas.get(id)));
        }
      }
      const filas = [...combinadas.values()].sort((a, b) => b.datos.id_seguimiento_crm - a.datos.id_seguimiento_crm);
      const notificaciones = filas.slice(0, TAMANO_PAGINA);
      return {
        notificaciones,
        siguiente: filas.length > TAMANO_PAGINA ? notificaciones.at(-1)!.datos.id_seguimiento_crm : null,
        consulta_crm_no_disponible: this.fuente.habilitado && !vigentes.disponible,
      };
    });
  }

  obtener(usuario: number, id: string, autorizacion?: string) {
    return conErroresDb(this.logger, async () => {
      await this.exigirMigracion(this.db);
      const [recibida, vigente] = await Promise.all([
        this.buscar(this.db, usuario, id), this.fuente.obtener(id, autorizacion),
      ]);
      if (vigente.disponible) return seguimientoVigente(vigente.datos, recibida);
      if (!recibida) throw new NotFoundException('Seguimiento CRM no encontrado.');
      return { ...recibida, estado_vigente: false };
    });
  }

  marcarLeido(usuario: number, id: string) {
    return conErroresDb(this.logger, () => this.db.transaction('READ COMMITTED', async m => {
      await this.exigirMigracion(m);
      await m.query(`INSERT INTO finanzas.seguimiento_crm_lectura(id_seguimiento_crm, id_usuario)
        SELECT id_seguimiento_crm, $1 FROM finanzas.seguimiento_crm WHERE id_seguimiento_crm = $2
        ON CONFLICT (id_seguimiento_crm, id_usuario) DO NOTHING`, [usuario, id]);
      const notificacion = await this.buscar(m, usuario, id);
      if (!notificacion) throw new NotFoundException('Seguimiento CRM no encontrado.');
      return notificacion;
    }));
  }

  private async buscar(q: Pick<EntityManager, 'query'>, usuario: number, id: string): Promise<NotificacionCrm | undefined> {
    const [notificacion]: NotificacionCrm[] = await q.query(`${CONSULTA} WHERE s.id_seguimiento_crm = $2`, [usuario, id]);
    return notificacion;
  }

  private async exigirMigracion(q: Pick<EntityManager, 'query'>) {
    const [{ disponible }] = await q.query(`SELECT to_regclass('finanzas.seguimiento_crm') IS NOT NULL
      AND to_regclass('finanzas.seguimiento_crm_lectura') IS NOT NULL AS disponible`);
    if (!disponible) throw new ServiceUnavailableException({
      statusCode: 503, codigo: 'CRM_NO_DISPONIBLE', message: 'Falta aplicar la migración 15 de seguimientos CRM.',
    });
  }
}
