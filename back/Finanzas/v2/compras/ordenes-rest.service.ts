import { ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { conErroresDb } from '../errores-db';
import { canonico, IdempotenciaService } from '../idempotencia/idempotencia.service';
import { OrdenesComprasRestClient, corteOrdenesCompras, ordenEnSeleccion, primerIdOrdenesCompras, seleccionOrdenesCompras } from './ordenes-rest.client';

type Consulta = Pick<DataSource, 'query'> | Pick<EntityManager, 'query'>;
export interface ResultadoOrdenCompras {
  id_oc: string; id_cxp: string; id_operacion: string;
  obligacion: { estado: string; monto_total: string; saldo_pendiente: string };
  pago: { estado: string; motivo_rechazo: string | null; id_mov_fin: string | null; monto_registrado: string; fecha_ejecucion: string | null };
}
@Injectable()
export class OrdenesComprasRestService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OrdenesComprasRestService.name);
  private timer?: NodeJS.Timeout;
  private sincronizando = false;
  constructor(private readonly db: DataSource, private readonly client: OrdenesComprasRestClient,
    private readonly idempotencia: IdempotenciaService, private readonly config: ConfigService) {}
  get habilitada() { return this.client.habilitado; }
  async disponible() {
    const [{ existe }] = await this.db.query("SELECT to_regclass('finanzas.orden_compra_importada') IS NOT NULL AS existe");
    return Boolean(existe);
  }
  async estado() {
    const { desde, permitidas, primerId, configurado } = this.alcance();
    return { habilitada: this.client.habilitado, migracion: await this.disponible() ? 'aplicada' : '16-pendiente',
      seleccion_configurada: configurado, oc_permitidas: [...permitidas], oc_completadas_desde: desde ?? null,
      oc_id_desde: primerId ?? null,
      sincronizacion_automatica: this.client.habilitado && configurado && this.config.get('COMPRAS_REST_SYNC_ENABLED') === 'true',
      contrato: 'oc-completadas-rest', resultados: 'consulta-con-jwt-admin', pagos: 'completos' };
  }
  private alcance() {
    const desde = corteOrdenesCompras(this.config.get('COMPRAS_REST_OC_COMPLETADAS_DESDE'));
    const primerId = desde === undefined ? primerIdOrdenesCompras(this.config.get('COMPRAS_REST_OC_ID_DESDE')) : undefined;
    const permitidas = seleccionOrdenesCompras(desde === undefined ? this.config.get('COMPRAS_REST_OC_PERMITIDAS') : undefined);
    return { desde, primerId, permitidas, configurado: desde !== undefined || primerId !== undefined || permitidas.size > 0 };
  }
  private async exigirMigracion() {
    if (!await this.disponible()) throw new ServiceUnavailableException('Falta aplicar 16_integracion_compras_rest.sql en el entorno aislado.');
  }
  private exigirAlcance() {
    const alcance = this.alcance();
    if (!alcance.configurado) throw new ServiceUnavailableException('Configura el alcance de importación de Compras en Finanzas.');
    return alcance;
  }
  consultarFuente() {
    const { desde, permitidas, primerId } = this.exigirAlcance();
    return desde === undefined ? this.client.listar(permitidas, undefined, primerId) : this.client.listar(undefined, desde);
  }

  consultarCatalogo() { return this.client.listarCatalogo(); }
  private async resultado(q: Consulta, id: string): Promise<ResultadoOrdenCompras> {
    const [r] = await q.query(`SELECT c.id_oc::text,c.id_cxp::text,o.id_operacion::text,
      jsonb_build_object('estado',c.estado,'monto_total',c.monto_total::text,'saldo_pendiente',c.saldo_pendiente::text) AS obligacion,
      jsonb_build_object('estado',o.estado,'motivo_rechazo',CASE WHEN o.estado='rechazada' THEN a.observacion END,
        'id_mov_fin',m.id_mov_fin::text,'monto_registrado',COALESCE(m.monto,0)::numeric(15,2)::text,
        'fecha_ejecucion',o.fecha_ejecucion) AS pago
      FROM finanzas.orden_compra_importada i JOIN finanzas.cuenta_pagar c USING(id_cxp)
      JOIN LATERAL (SELECT * FROM finanzas.operacion_financiera WHERE id_cxp=c.id_cxp ORDER BY id_operacion DESC LIMIT 1) o ON true
      LEFT JOIN finanzas.autorizacion_financiera a USING(id_operacion)
      LEFT JOIN finanzas.movimiento_financiero m USING(id_operacion) WHERE i.id_oc=$1`, [id]);
    if (!r) throw new NotFoundException('OC todavía no importada mediante el contrato REST.');
    return r;
  }
  async consultar(id: string) { await this.exigirMigracion(); return this.resultado(this.db, id); }
  async importar(id: string) {
    await this.exigirMigracion();
    const { desde, permitidas, primerId } = this.exigirAlcance();
    if (desde === undefined && !ordenEnSeleccion(Number(id), permitidas, primerId)) {
      throw new ForbiddenException('La OC no está incluida en la selección de importación de Finanzas.');
    }
    const r = await this.client.orden(id, desde);
    return conErroresDb(this.logger, () => this.idempotencia.procesar<ResultadoOrdenCompras>({
      emisor: 'compras', tipo: 'oc.completada.rest', claveEvento: `oc-rest:${id}`, claveNegocio: id, evento: r, negocio: r,
    }, async m => {
      const [c] = await m.query(`INSERT INTO finanzas.cuenta_pagar(id_oc,monto_total,saldo_pendiente,fecha_emision)
        VALUES($1,$2,$2,($3::timestamptz AT TIME ZONE 'America/Santiago')::date)
        ON CONFLICT(id_oc) DO NOTHING RETURNING id_cxp`, [id, r.monto_total.toFixed(2), r.fecha_emision]);
      if (!c) throw new ConflictException('La OC ya tiene una obligación anterior. Requiere conciliación; no se cambia su historial.');
      await m.query(`INSERT INTO finanzas.orden_compra_importada(id_oc,id_cxp,fuente) VALUES($1,$2,$3::jsonb)`, [id, c.id_cxp, JSON.stringify(r)]);
      await m.query(`INSERT INTO finanzas.operacion_financiera(id_cxp,monto,descripcion)
        VALUES($1,$2,$3)`, [c.id_cxp, r.monto_total.toFixed(2), `Pago completo ${r.folio} · ${r.razon_social}`]);
      return { creado: true, datos: await this.resultado(m, id) };
    }, m => this.resultado(m, id)));
  }
  /** true solo para cuentas del nuevo contrato; el flujo histórico conserva su adaptador. */
  async validarCuentaImportada(idCxp: string): Promise<boolean> {
    if (!await this.disponible()) return false;
    const [i] = await this.db.query('SELECT fuente FROM finanzas.orden_compra_importada WHERE id_cxp=$1', [idCxp]);
    if (!i) return false;
    const actual = await this.client.orden(String(i.fuente.id_oc));
    if (canonico(actual) !== canonico(i.fuente)) throw new ConflictException('La OC cambió en Compras. Revisa la obligación antes de pagar; no se sobrescribe.');
    return true;
  }
  async sincronizar() {
    await this.exigirMigracion();
    const resultados: { id_oc: number; creado?: boolean; id_operacion?: string; error?: string; estado_http?: number }[] = [];
    const { desde, permitidas, primerId } = this.exigirAlcance();
    let ids: string[];
    if (desde !== undefined) {
      ids = await this.sinImportar(await this.client.listarIdsDesde(desde));
    } else if (primerId !== undefined) {
      ids = await this.sinImportar(await this.client.listarIdsSeleccionadas(permitidas, primerId));
    } else {
      ids = (await this.client.listar(permitidas)).map(orden => String(orden.id_oc));
    }
    for (const id of ids) {
      try {
        const resultado = await this.importar(id);
        resultados.push({ id_oc: Number(id), creado: resultado.creado, id_operacion: resultado.datos.id_operacion });
      } catch (e) {
        resultados.push({ id_oc: Number(id), error: e instanceof HttpException ? e.message : 'No se pudo importar la OC.', estado_http: e instanceof HttpException ? e.getStatus() : 500 });
      }
    }
    return { resultados };
  }
  private async sinImportar(ids: string[]): Promise<string[]> {
    if (!ids.length) return ids;
    const registradas: { id_oc: string }[] = await this.db.query(
      'SELECT id_oc::text FROM finanzas.orden_compra_importada WHERE id_oc = ANY($1::bigint[])', [ids],
    );
    const existentes = new Set(registradas.map(orden => orden.id_oc));
    return ids.filter(id => !existentes.has(id));
  }
  onApplicationBootstrap() {
    if (!this.client.habilitado || this.config.get('COMPRAS_REST_SYNC_ENABLED') !== 'true') return;
    if (!this.alcance().configurado) {
      this.logger.warn('Sincronización de Compras detenida: falta configurar el alcance de importación.');
      return;
    }
    const intervalo = Number(this.config.get('COMPRAS_REST_SYNC_INTERVALO_MS') ?? 60000);
    if (!Number.isInteger(intervalo) || intervalo < 5000 || intervalo > 3600000) throw new Error('Intervalo de Compras REST inválido.');
    this.timer = setInterval(() => {
      if (this.sincronizando) return;
      this.sincronizando = true;
      void this.sincronizar().then(r => {
        if (r.resultados.some(x => x.error)) this.logger.warn('Hay OC pendientes de revisión.');
      }).catch(() => this.logger.warn('No se pudo sincronizar Compras. Se reintentará en el siguiente ciclo.'))
        .finally(() => { this.sincronizando = false; });
    }, intervalo);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
}
