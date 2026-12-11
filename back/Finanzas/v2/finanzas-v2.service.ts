import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { conErroresDb } from './errores-db';
import { CrearCuentaCobrarDto, CrearCuentaPagarDto, CrearOperacionDto, DecisionOperacionDto, FiltrosCuentaDto, FiltrosOperacionDto } from './finanzas-v2.dto';
import { IntegracionExternaService } from './integracion-externa.service';
import { ConflictoIdempotenciaException, IdempotenciaService } from './idempotencia/idempotencia.service';
import type { SolicitudPostventaDto } from './postventa/postventa.dto';
import { IntegracionRrhhService } from './rrhh/rrhh.service';
import { OrdenesComprasRestService } from './compras/ordenes-rest.service';
import type { ReembolsoPostventa } from './contratos/integracion-postventa.contrato';
type TipoCuenta = 'cobrar' | 'pagar';
const CUENTAS = {
  cobrar: { tabla: 'finanzas.cuenta_cobrar', pk: 'id_cxc', origen: 'id_venta' },
  pagar: { tabla: 'finanzas.cuenta_pagar', pk: 'id_cxp', origen: 'id_oc' },
} as const;
interface OperacionFila {
  id_operacion: string; id_cxc: string | null; id_cxp: string | null; id_reembolso: string | null;
  id_cobro_origen: string | null; id_remuneracion?: string | null;
  monto: string; metodo_pago: string | null; estado: string;
}
interface ReembolsoFila {
  id_operacion: string; id_reembolso: string; id_cobro_origen: string | null; monto: string;
  id_venta_reembolso: string | null; id_pedido_reembolso: string | null; huella_reembolso: Buffer | null;
}
type SolicitudReembolso = Pick<CrearOperacionDto, 'monto' | 'metodo_pago' | 'descripcion'> & { id_reembolso: number };
type ReferenciasPostventa = Pick<SolicitudPostventaDto, 'id_venta' | 'id_pedido'>;
const TIPO_REEMBOLSO_DIRECTO = 'reembolso.directo';
const ORIGEN_REMUNERACION = "to_jsonb(operacion_financiera)->>'id_remuneracion'";
const CAMPOS_OPERACION = `id_operacion,id_cxc,id_cxp,id_reembolso,monto,metodo_pago,estado,fecha_solicitud,fecha_ejecucion,descripcion,
  ${ORIGEN_REMUNERACION} AS id_remuneracion, CASE WHEN id_reembolso IS NOT NULL AND estado='pendiente'
    AND to_jsonb(operacion_financiera)->>'huella_reembolso' IS NOT NULL
    AND to_jsonb(operacion_financiera)->>'id_cobro_origen' IS NULL THEN 'pendiente' END AS validacion_reembolso`;
const CONFLICTOS_REEMBOLSO = new Set([
  'REEMBOLSO_HISTORICO_SIN_VINCULO', 'PAGO_ORIGINAL_NO_EJECUTADO', 'REEMBOLSO_TOTAL_NO_ADMITIDO', 'SALDO_REEMBOLSABLE_INSUFICIENTE',
]);
@Injectable()
export class FinanzasV2Service {
  private readonly logger = new Logger(FinanzasV2Service.name);
  constructor(private readonly db: DataSource, private readonly externos: IntegracionExternaService,
    private readonly rrhh: IntegracionRrhhService, private readonly idempotencia: IdempotenciaService,
    private readonly comprasRest: OrdenesComprasRestService) {}
  private operation<T>(action: () => Promise<T>): Promise<T> {
    return conErroresDb(this.logger, async () => {
      try { return await action(); } catch (error) {
        const pg = (error as { driverError?: { code: string; hint?: string; message: string } })?.driverError;
        if (pg?.code === 'P0001' && pg.hint && CONFLICTOS_REEMBOLSO.has(pg.hint)) {
          throw new ConflictException({ statusCode: 409, codigo: pg.hint, message: pg.message });
        }
        throw error;
      }
    });
  }
  health() {
    return this.operation(async () => {
      // Falla también si solo se aplicó el esquema anterior.
      await this.db.query('SELECT id_operacion FROM finanzas.operacion_financiera LIMIT 0');
      return { estado: 'ok', modelo: 'finanzas-central', integracion: this.externos.modo, modo: 'transaccional' };
    });
  }
  listarCuentas(tipo: TipoCuenta, filtros: FiltrosCuentaDto) {
    const c = CUENTAS[tipo];
    if ((tipo === 'cobrar' && filtros.orden_compra !== undefined) || (tipo === 'pagar' && filtros.venta !== undefined)) throw new BadRequestException('El filtro no corresponde a este tipo de cuenta.');
    return this.operation(() => this.db.query(
      `SELECT *,fecha_emision::text AS fecha_emision,fecha_vencimiento::text AS fecha_vencimiento FROM ${c.tabla}
       WHERE ($1::text IS NULL OR estado=$1) AND ($2::bigint IS NULL OR ${c.origen}=$2) ORDER BY ${c.pk} DESC`,
      [filtros.estado ?? null, (tipo === 'cobrar' ? filtros.venta : filtros.orden_compra) ?? null]));
  }
  listarCuentasParaSolicitud() {
    return this.operation(async () => {
      const migracion = await this.comprasRest.disponible();
      const importada = migracion ? 'i.id_cxp IS NOT NULL' : 'FALSE';
      const vinculo = migracion ? 'LEFT JOIN finanzas.orden_compra_importada i USING (id_cxp)' : '';
      return this.db.query(
        `SELECT c.*, c.fecha_vencimiento::text AS fecha_vencimiento, ${importada} AS pago_total_requerido
         FROM finanzas.cuenta_pagar c ${vinculo}
         WHERE c.estado IN ('pendiente', 'parcial') AND c.saldo_pendiente > 0
         AND CASE WHEN ${importada} THEN $1::boolean AND NOT EXISTS (
           SELECT 1 FROM finanzas.operacion_financiera o
           WHERE o.id_cxp=c.id_cxp AND o.estado IN ('pendiente', 'ejecutada')
         ) ELSE $2::boolean END
         ORDER BY c.id_cxp DESC`, [this.comprasRest.habilitada, this.externos.tieneAdaptador('orden_compra')]);
    });
  }
  obtenerCuenta(tipo: TipoCuenta, id: string) {
    return this.operation(async () => {
      const c = CUENTAS[tipo];
      const [cuenta] = await this.db.query(`SELECT *,fecha_emision::text AS fecha_emision,fecha_vencimiento::text AS fecha_vencimiento FROM ${c.tabla} WHERE ${c.pk}=$1`, [id]);
      if (!cuenta) throw new NotFoundException('Cuenta no encontrada.');
      return cuenta;
    });
  }
  crearCuenta(tipo: TipoCuenta, d: CrearCuentaCobrarDto | CrearCuentaPagarDto) {
    return this.operation(async () => {
      const c = CUENTAS[tipo];
      const id = tipo === 'cobrar' ? (d as CrearCuentaCobrarDto).id_venta : (d as CrearCuentaPagarDto).id_oc;
      await this.externos.validar(tipo === 'cobrar' ? 'venta' : 'orden_compra', id);
      const [{ valido }] = await this.db.query('SELECT $2::date IS NULL OR $2::date>=COALESCE($1::date,CURRENT_DATE) AS valido', [d.fecha_emision ?? null, d.fecha_vencimiento ?? null]);
      if (!valido) throw new BadRequestException('El vencimiento no puede ser anterior a la emisión.');
      const [cuenta] = await this.db.query(
        `INSERT INTO ${c.tabla}(${c.origen},monto_total,saldo_pendiente,fecha_emision,fecha_vencimiento)
         VALUES($1,$2,$2,COALESCE($3::date,CURRENT_DATE),$4::date) RETURNING *`,
        [id, d.monto_total.toFixed(2), d.fecha_emision ?? null, d.fecha_vencimiento ?? null]);
      return cuenta;
    });
  }
  listarOperaciones(f: FiltrosOperacionDto) {
    return this.operation(() => this.db.query(
      `SELECT ${CAMPOS_OPERACION} FROM finanzas.operacion_financiera WHERE ($1::text IS NULL OR estado=$1)
       AND ($2::text IS NULL OR CASE WHEN id_cxc IS NOT NULL THEN 'cobro' WHEN id_cxp IS NOT NULL THEN 'proveedor'
         WHEN ${ORIGEN_REMUNERACION} IS NOT NULL THEN 'remuneracion' ELSE 'reembolso' END=$2)
       ORDER BY id_operacion DESC`, [f.estado ?? null, f.origen ?? null]));
  }
  private async detalle(m: EntityManager, id: string) {
    const [o] = await m.query(`SELECT ${CAMPOS_OPERACION} FROM finanzas.operacion_financiera WHERE id_operacion=$1`, [id]);
    if (!o) throw new NotFoundException('Operación no encontrada.');
    const [autorizacion] = await m.query('SELECT * FROM finanzas.autorizacion_financiera WHERE id_operacion=$1', [id]);
    const [movimiento] = await m.query('SELECT * FROM finanzas.movimiento_financiero WHERE id_operacion=$1', [id]);
    return { ...o, autorizacion: autorizacion ?? null, movimiento: movimiento ?? null };
  }
  obtenerOperacion(id: string) {
    return this.operation(() => this.db.transaction('REPEATABLE READ', m => this.detalle(m, id)));
  }
  private async validarOrigenExterno(o: Pick<OperacionFila, 'id_cxc' | 'id_cxp'>) {
    if (o.id_cxp && this.comprasRest && await this.comprasRest.validarCuentaImportada(o.id_cxp)) return;
    const tipo: TipoCuenta = o.id_cxc != null ? 'cobrar' : 'pagar';
    const c = CUENTAS[tipo];
    const [cuenta] = await this.db.query(`SELECT ${c.origen} AS origen FROM ${c.tabla} WHERE ${c.pk}=$1`, [o.id_cxc ?? o.id_cxp]);
    if (!cuenta) throw new NotFoundException('Obligación no encontrada.');
    if (tipo === 'pagar' && !this.externos.tieneAdaptador('orden_compra')) {
      throw new ServiceUnavailableException(`La cuenta de la OC #${cuenta.origen} requiere conciliación con Compras antes de registrar o aprobar un pago.`);
    }
    await this.externos.validar(tipo === 'cobrar' ? 'venta' : 'orden_compra', cuenta.origen);
  }
  private async validarObligacion(m: EntityManager, o: Pick<OperacionFila, 'id_cxc' | 'id_cxp' | 'monto'>) {
    if (o.id_cxc == null && o.id_cxp == null) return;
    const c = CUENTAS[o.id_cxc != null ? 'cobrar' : 'pagar'];
    const [cuenta] = await m.query(`SELECT estado,($2::numeric>saldo_pendiente) AS excede FROM ${c.tabla} WHERE ${c.pk}=$1 FOR UPDATE`, [o.id_cxc ?? o.id_cxp, o.monto]);
    if (!cuenta) throw new NotFoundException('Obligación no encontrada.');
    if (cuenta.estado === 'anulada' || cuenta.estado === 'pagada' || cuenta.excede) throw new ConflictException('La obligación no admite este importe o no tiene saldo pendiente.');
  }
  crearOperacion(d: CrearOperacionDto) {
    if ([d.id_cxc, d.id_cxp, d.id_reembolso].filter(v => v != null).length !== 1) throw new BadRequestException('Indica exactamente un origen: id_cxc, id_cxp o id_reembolso.');
    if (d.id_reembolso != null) return this.registrarReembolso({ ...d, id_reembolso: d.id_reembolso });
    const o = { id_cxc: d.id_cxc == null ? null : String(d.id_cxc), id_cxp: d.id_cxp == null ? null : String(d.id_cxp), monto: d.monto.toFixed(2) };
    return this.operation(async () => {
      await this.validarOrigenExterno(o);
      return this.db.transaction(async m => {
        await this.validarObligacion(m, o);
        await this.exigirCaja(m);
        const [{ id_operacion }] = await m.query(
          'INSERT INTO finanzas.operacion_financiera(id_cxc,id_cxp,monto,metodo_pago,descripcion) VALUES($1,$2,$3,$4,$5) RETURNING id_operacion',
          [o.id_cxc, o.id_cxp, o.monto, d.metodo_pago ?? null, d.descripcion || null]);
        return { creado: true, datos: await this.detalle(m, id_operacion) };
      });
    });
  }

  private async exigirCaja(m: EntityManager) {
    const [caja] = await m.query('SELECT activa FROM finanzas.cuenta_financiera WHERE id_cuenta=1');
    if (!caja?.activa) throw new ConflictException('Caja inexistente o inactiva.');
  }

  private async exigirMigracionPostventa(q: Pick<EntityManager, 'query'>) {
    const [{ disponible }] = await q.query("SELECT to_regprocedure('finanzas.comprobar_saldo_reembolsable(bigint,bigint,numeric,boolean)') IS NOT NULL AS disponible");
    if (!disponible) throw new ServiceUnavailableException({
      statusCode: 503, codigo: 'REEMBOLSO_NO_CONFIGURADO', message: 'Falta aplicar la migración 18 de Postventa.',
    });
  }

  private async consultarSolicitudReembolso(o: ReembolsoFila) {
    await this.exigirMigracionPostventa(this.db);
    if (o.id_cobro_origen == null && o.huella_reembolso == null) throw new ConflictException({
      statusCode: 409, codigo: 'REEMBOLSO_HISTORICO_SIN_VINCULO', message: 'Conciliar el reembolso con su pago antes de autorizarlo.',
    });
    const solicitud = await this.externos.obtenerReembolso(o.id_reembolso);
    if (solicitud.monto !== Number(o.monto)) throw new ConflictException({
      statusCode: 409, codigo: 'MONTO_REEMBOLSO_INCONSISTENTE', message: 'El monto difiere del registrado en Postventa.',
    });
    return solicitud;
  }

  private async resolverCobroReembolso(q: Pick<EntityManager, 'query'>, o: ReembolsoFila, solicitud: ReembolsoPostventa) {
    if ((o.id_venta_reembolso != null && o.id_venta_reembolso !== solicitud.id_venta)
      || (o.id_pedido_reembolso != null && o.id_pedido_reembolso !== solicitud.id_pedido)) throw new ConflictException({
      statusCode: 409, codigo: 'REFERENCIAS_REEMBOLSO_INCONSISTENTES', message: 'La venta o el pedido difieren de la solicitud recibida.',
    });
    const cobros: { id_cobro: string; id_pago: string }[] = await q.query(
      `SELECT c.id_cobro, s.referencia_externa AS id_pago FROM finanzas.cobro_ecommerce c
       JOIN finanzas.solicitud_pago s USING (id_solicitud)
       WHERE s.modulo_origen='ventas' AND c.id_venta=$1 AND c.id_pedido=$2 LIMIT 2`, [solicitud.id_venta, solicitud.id_pedido]);
    if (!cobros.length) throw new NotFoundException({
      statusCode: 404, codigo: 'PAGO_ORIGINAL_NO_ENCONTRADO', message: 'El pago original no está registrado en Finanzas.',
    });
    if (cobros.length > 1) throw new ConflictException({
      statusCode: 409, codigo: 'PAGO_ORIGINAL_AMBIGUO', message: 'Hay más de un cobro para la venta y el pedido. Concilia el pago original.',
    });
    const [pago] = cobros;
    if (o.id_cobro_origen != null && o.id_cobro_origen !== pago.id_cobro) throw new ConflictException({
      statusCode: 409, codigo: 'REFERENCIAS_REEMBOLSO_INCONSISTENTES', message: 'La venta y el pedido difieren del cobro vinculado.',
    });
    return pago;
  }

  revisarReembolso(id: string, verificadoPorRrhh: boolean) {
    if (!verificadoPorRrhh) throw new ForbiddenException('La revisión de reembolsos requiere una sesión vigente de RRHH.');
    return this.operation(async () => {
      const [o] = await this.db.query('SELECT * FROM finanzas.operacion_financiera WHERE id_operacion=$1 AND id_reembolso IS NOT NULL', [id]);
      if (!o) throw new NotFoundException('Reembolso no encontrado.');
      if (o.estado !== 'pendiente') throw new ConflictException('El reembolso ya tiene una decisión.');
      const solicitud = await this.consultarSolicitudReembolso(o);
      const { id_cobro, id_pago } = await this.resolverCobroReembolso(this.db, o, solicitud);
      const [{ saldo_reembolsable }] = await this.db.query(`SELECT finanzas.comprobar_saldo_reembolsable($1,$2,$3,false)
        AS saldo_reembolsable`, [id_cobro, id, o.monto]);
      return { ...solicitud, id_pago, saldo_reembolsable };
    });
  }

  recibirReembolsoPostventa(d: SolicitudPostventaDto) {
    const datos = { ...d, monto: Number(d.monto), motivo: d.motivo.trim(), fecha_solicitud: new Date(d.fecha_solicitud).toISOString() };
    const id = String(datos.id);
    return this.operation(async () => {
      try {
        return await this.idempotencia.procesar({
          emisor: 'postventa', tipo: TIPO_REEMBOLSO_DIRECTO, claveEvento: `${TIPO_REEMBOLSO_DIRECTO}:${id}`,
          claveNegocio: id, evento: datos, negocio: datos,
        }, m => this.registrarReembolso({ id_reembolso: datos.id, monto: datos.monto, descripcion: datos.motivo }, m, datos),
        (m, resultado) => this.detalle(m, resultado.id_operacion));
      } catch (error) {
        if (!(error instanceof ConflictoIdempotenciaException)) throw error;
        throw new ConflictException({
          statusCode: 409, codigo: 'ID_REEMBOLSO_REUTILIZADO', message: 'El id de Postventa ya existe con otro contenido.',
        });
      }
    });
  }

  registrarReembolso(d: SolicitudReembolso, transaccion?: EntityManager, directa?: ReferenciasPostventa) {
    if (!Number.isSafeInteger(d.monto) || d.monto <= 0) throw new BadRequestException({
      statusCode: 400, codigo: 'MONTO_REEMBOLSO_INVALIDO', message: 'El monto del reembolso debe ser un entero positivo en CLP.',
    });
    const id = String(d.id_reembolso);
    const descripcion = d.descripcion?.trim() || null;
    const contenido = [d.monto, d.metodo_pago ?? null, descripcion];
    if (directa) contenido.push(directa.id_venta, directa.id_pedido);
    const huella = createHash('sha256').update(JSON.stringify(contenido)).digest();
    const guardar = async (m: EntityManager) => {
      await this.exigirMigracionPostventa(m);

      // El bloqueo de la clave de negocio cubre ambas rutas, incluso con UUID distintos.
      await m.query("SELECT pg_advisory_xact_lock(hashtext('finanzas.reembolso'), hashtext($1))", [id]);
      const [previo] = await m.query(
        'SELECT id_operacion, huella_reembolso=$2 AS coincide FROM finanzas.operacion_financiera WHERE id_reembolso=$1', [id, huella]);
      if (previo) {
        if (!previo.coincide) throw new ConflictException({
          statusCode: 409, codigo: 'ID_REEMBOLSO_REUTILIZADO', message: 'El id_reembolso ya existe con otro contenido o requiere conciliación histórica.',
        });
        return { creado: false, datos: await this.detalle(m, previo.id_operacion) };
      }

      const [{ id_operacion }] = await m.query(
        `INSERT INTO finanzas.operacion_financiera(id_reembolso,huella_reembolso,monto,metodo_pago,descripcion,id_venta_reembolso,id_pedido_reembolso)
         VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id_operacion`,
        [id, huella, d.monto, d.metodo_pago ?? null, descripcion, directa?.id_venta ?? null, directa?.id_pedido ?? null]);
      await m.query("INSERT INTO finanzas.solicitud_pago(id_operacion,modulo_origen,referencia_externa) VALUES($1,'postventa',$2)", [id_operacion, id]);
      return { creado: true, datos: await this.detalle(m, id_operacion) };
    };
    return this.operation(() => transaccion ? guardar(transaccion) : this.db.transaction('READ COMMITTED', guardar));
  }

  decidirOperacion(id: string, d: DecisionOperacionDto, autorizador: number, verificadoPorRrhh = false) {
    if (d.decision === 'rechazada' && !d.observacion?.trim()) throw new BadRequestException('Debes indicar el motivo del rechazo.');
    if (d.decision === 'rechazada' && d.metodo_pago !== undefined) throw new BadRequestException('El rechazo no recibe método de pago.');
    return this.operation(async () => {
      const [o] = await this.db.query('SELECT * FROM finanzas.operacion_financiera WHERE id_operacion=$1', [id]);
      if (!o) throw new NotFoundException('Operación no encontrada.');
      if (o.estado !== 'pendiente') throw new ConflictException('La operación ya tiene una decisión.');
      if (o.id_reembolso != null && !verificadoPorRrhh) {
        throw new ForbiddenException('La decisión de un reembolso requiere una sesión vigente de RRHH.');
      }
      if (o.id_remuneracion && d.decision === 'rechazada' && (d.observacion?.trim().length ?? 0) > 255) {
        throw new BadRequestException('El motivo de rechazo de una remuneración admite hasta 255 caracteres, conforme a RRHH.');
      }
      const idEmpleadoRrhh = o.id_remuneracion
        ? (verificadoPorRrhh ? autorizador : await this.rrhh.validarAutorizador(autorizador))
        : null;
      if (!o.id_remuneracion && !verificadoPorRrhh) await this.externos.validar('usuario', autorizador);
      let solicitudReembolso: ReembolsoPostventa | undefined;
      if (d.decision === 'aprobada') {
        if (!(d.metodo_pago ?? o.metodo_pago)) throw new BadRequestException('La ejecución requiere método de pago.');
        if (o.id_reembolso != null) {
          solicitudReembolso = await this.consultarSolicitudReembolso(o);
        } else if (o.id_remuneracion) await this.rrhh.validarVigencia(o.id_remuneracion);
        else await this.validarOrigenExterno(o);
      }
      return this.db.transaction('READ COMMITTED', async m => {
        if (solicitudReembolso) {
          // Respeta el orden de bloqueo de decidir_operacion. El vínculo se revierte si falla la decisión.
          await m.query('SELECT pg_advisory_xact_lock(71007,1)');
          const [actual] = await m.query('SELECT * FROM finanzas.operacion_financiera WHERE id_operacion=$1 FOR UPDATE', [id]);
          if (actual.estado !== 'pendiente') throw new ConflictException('La operación ya tiene una decisión.');
          const { id_cobro } = await this.resolverCobroReembolso(m, actual, solicitudReembolso);
          if (actual.id_cobro_origen == null) {
            await m.query('UPDATE finanzas.operacion_financiera SET id_cobro_origen=$2 WHERE id_operacion=$1', [id, id_cobro]);
          }
        }
        // La función SQL adquiere siempre primero el candado de caja y revalida las filas.
        await m.query('SELECT finanzas.decidir_operacion($1,$2,$3,$4,$5)',
          [id, autorizador, d.decision === 'aprobada', d.observacion?.trim() || null, d.metodo_pago ?? null]);
        if (idEmpleadoRrhh) await m.query(`INSERT INTO finanzas.autorizacion_rrhh(id_autorizacion,id_empleado_rrhh,rol)
          SELECT id_autorizacion,$2,'JEFE_FINANZAS' FROM finanzas.autorizacion_financiera WHERE id_operacion=$1`,[id,idEmpleadoRrhh]);
        return this.detalle(m, id);
      });
    });
  }
  saldo() {
    return this.operation(async () => {
      const [caja] = await this.db.query('SELECT * FROM finanzas.v_saldo_caja WHERE id_cuenta=1');
      if (!caja) throw new NotFoundException('Caja no encontrada.');
      return caja;
    });
  }

  resumenDashboard(meses = 12) {
    return this.operation(async () => {
      const [resumen] = await this.db.query(`
        WITH periodo AS (
          SELECT date_trunc('month', CURRENT_TIMESTAMP AT TIME ZONE $1::text) AS mes_actual
        ), mensual AS (
          SELECT mes,
            COALESCE(SUM(m.monto) FILTER (WHERE m.tipo_flujo = 'ingreso'), 0) AS ingresos,
            COALESCE(SUM(m.monto) FILTER (WHERE m.tipo_flujo = 'egreso'), 0) AS egresos
          FROM periodo
          CROSS JOIN LATERAL generate_series(
            mes_actual - ($2::int - 1) * INTERVAL '1 month', mes_actual, INTERVAL '1 month'
          ) AS meses(mes)
          LEFT JOIN finanzas.movimiento_financiero m ON m.id_cuenta = 1
            AND m.fecha_movimiento >= (mes AT TIME ZONE $1::text)
            AND m.fecha_movimiento < ((mes + INTERVAL '1 month') AT TIME ZONE $1::text)
            AND m.fecha_movimiento <= CURRENT_TIMESTAMP
          GROUP BY mes
        )
        SELECT SUM(ingresos)::text AS ingresos, SUM(egresos)::text AS egresos,
          (SUM(ingresos) - SUM(egresos))::text AS flujo_neto,
          json_agg(json_build_object('mes', to_char(mes, 'YYYY-MM'),
            'ingresos', ingresos::text, 'egresos', egresos::text) ORDER BY mes) AS meses,
          (SELECT saldo_actual::text FROM finanzas.v_saldo_caja WHERE id_cuenta = 1) AS saldo_actual,
          (SELECT COALESCE(SUM(saldo_pendiente), 0)::text FROM finanzas.cuenta_cobrar
            WHERE estado IN ('pendiente', 'parcial')) AS por_cobrar,
          (SELECT COALESCE(SUM(saldo_pendiente), 0)::text FROM finanzas.cuenta_pagar
            WHERE estado IN ('pendiente', 'parcial')) AS por_pagar,
          (SELECT COUNT(*)::int FROM finanzas.operacion_financiera WHERE estado = 'pendiente') AS operaciones_pendientes
        FROM mensual`, ['America/Santiago', meses]);
      return resumen;
    });
  }

  movimientos() { return this.operation(() => this.db.query('SELECT * FROM finanzas.movimiento_financiero ORDER BY id_mov_fin DESC')); }
}
