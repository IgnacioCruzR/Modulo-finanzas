import { HttpException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { PATRON_REFERENCIA } from '../compras/compras.dto';
import type { Resultado } from '../compras/integracion-compras.service';
import type { EstadoAutorizacion, ResultadoCobro } from '../contratos/integracion-ecommerce.contrato';
import { conErroresDb } from '../errores-db';
import { EventoInboxService } from '../eventos/evento-inbox.service';
import { IntegracionExternaService } from '../integracion-externa.service';
import { CobroRegistrado, descripcionCobro, estadoOperacion, fechaEmision, idUsuarioValido, mismoCobro, noEsFuturo } from './cobro';
import { CobroConfirmadoDatosDto, EventoCobroConfirmadoDto, FiltrosCobroDto } from './ecommerce.dto';
import { ErrorCobroException, traducirErrorDb } from './errores-cobro';
import { ConflictoIdempotenciaException, IdempotenciaService } from '../idempotencia/idempotencia.service';

type Consulta = Pick<EntityManager, 'query'> | Pick<DataSource, 'query'>;
export type EstadoIntegracionEcommerce = 'activa' | 'migracion-09-pendiente' | 'migracion-10-pendiente';

/** Candado transaccional de caja de decidir_operacion (06): se toma antes de bloquear filas. */
const CANDADO_CAJA = 'SELECT pg_advisory_xact_lock(71007, 1)';

/**
 * ResultadoCobro: la misma función que usa el Outbox (10), así la respuesta de la API y la
 * notificación tienen exactamente el mismo formato.
 */
const VISTA_COBRO = `
  SELECT finanzas.datos_resultado_pago(o.id_operacion, o.estado) AS datos
  FROM finanzas.cobro_ecommerce c
  JOIN finanzas.solicitud_pago s ON s.id_solicitud = c.id_solicitud
  JOIN finanzas.operacion_financiera o ON o.id_operacion = s.id_operacion`;

/** Solicitud previa con el mismo id_pago. id_venta es null si la solicitud no es un cobro de E-Commerce. */
const COBRO_PREVIO = `
  SELECT o.id_operacion, c.id_venta::text AS id_venta, c.id_pedido::text AS id_pedido, c.id_cliente::text AS id_cliente,
         c.metodo_pago, c.referencia_transaccion, o.monto::text AS monto
  FROM finanzas.solicitud_pago s
  JOIN finanzas.operacion_financiera o USING (id_operacion)
  LEFT JOIN finanzas.cobro_ecommerce c ON c.id_solicitud = s.id_solicitud
  WHERE s.modulo_origen = 'ventas' AND s.referencia_externa = $1`;

/**
 * Integración con E-Commerce: recepción y procesamiento de cobros confirmados.
 * Idempotente por id_pago. Tarjeta: se autoriza y ejecuta en la misma transacción.
 * Transferencia: queda pendiente hasta la decisión de un analista (POST /operaciones/:id/decision).
 * Todos los errores llevan un código estable (§4 del contrato, ErrorCobroException).
 * Las reglas se repiten en la base (disparadores de 09/10) para cubrir accesos concurrentes.
 */
@Injectable()
export class IntegracionEcommerceService {
  private readonly logger = new Logger(IntegracionEcommerceService.name);
  private migracionVerificada = false;

  constructor(
    private readonly db: DataSource,
    private readonly externos: IntegracionExternaService,
    private readonly config: ConfigService,
    private readonly inbox: EventoInboxService,
    private readonly idempotencia: IdempotenciaService,
  ) {}

  /** Estado de las migraciones 09 (tabla de cobros) y 10 (errores y notificaciones). */
  async estado(): Promise<EstadoIntegracionEcommerce> {
    const [{ m09, m10 }] = await this.db.query(`
      SELECT to_regclass('finanzas.cobro_ecommerce') IS NOT NULL AS m09,
             (to_regprocedure('finanzas.datos_resultado_pago_pre_rrhh(bigint,text)') IS NOT NULL OR
             COALESCE(position('cobro_ecommerce' IN pg_get_functiondef(to_regprocedure('finanzas.datos_resultado_pago(bigint,text)'))) > 0, false)) AS m10`);
    return !m09 ? 'migracion-09-pendiente' : !m10 ? 'migracion-10-pendiente' : 'activa';
  }

  // ------------------------------------------------------------- recepción
  async recibirCobro(e: EventoCobroConfirmadoDto, exigirInbox = false): Promise<Resultado<ResultadoCobro>> {
    const d = e.datos;
    if (!noEsFuturo(d.fecha_confirmacion)) throw new ErrorCobroException(400, 'FORMATO_INVALIDO', 'fecha_confirmacion no puede estar en el futuro.');

    return this.operacion(async () => {
      await this.exigirMigracion();
      const aplicar = (transaccion: EntityManager) => this.idempotencia.procesar<ResultadoCobro>({
        emisor: 'ecommerce', tipo: e.tipo, claveEvento: e.id_evento, claveNegocio: d.id_pago,
        evento: e, negocio: d,
      }, m => this.procesarCobro(e, m), (m, original) => this.resultado(m, original.id_operacion), { transaccion, opcional: true });
      return this.inbox.registrar(e, d.id_pago, aplicar, exigirInbox ? undefined : () => this.db.transaction(aplicar));
    });
  }

  private async procesarCobro(e: EventoCobroConfirmadoDto, m: EntityManager): Promise<Resultado<ResultadoCobro>> {
    const d = e.datos;
    // Los cobros anteriores al Inbox conservan el pago y la confirmación de su UUID original.
    const [origen] = await m.query(
      `SELECT s.referencia_externa, c.fecha_confirmacion=$2::timestamptz AS misma_confirmacion
       FROM finanzas.cobro_ecommerce c JOIN finanzas.solicitud_pago s USING (id_solicitud)
       WHERE c.id_evento_origen=$1`, [e.id_evento, d.fecha_confirmacion]);
    if (origen && (origen.referencia_externa !== d.id_pago || !origen.misma_confirmacion)) {
      throw new ErrorCobroException(409, 'CONFLICTO', 'id_evento ya fue usado con otros datos de cobro.');
    }
    // Un reenvío idéntico responde sin volver a consultar E-Commerce.
    const previo = await this.cobroPrevio(m, d);
    if (previo) return previo;

    await this.validarVenta(d.id_venta);
    const tarjeta = d.metodo_pago === 'tarjeta';
    const autorizador = tarjeta ? await this.autorizadorSistema() : null;
    const monto = d.monto_total.toFixed(2);

    if (tarjeta) await m.query(CANDADO_CAJA);
    // Si la venta aún no tiene cuenta por cobrar, se crea por el total del cobro.
    await m.query(
      `INSERT INTO finanzas.cuenta_cobrar(id_venta, monto_total, saldo_pendiente, fecha_emision)
       VALUES ($1, $2, $2, $3::date) ON CONFLICT (id_venta) DO NOTHING`,
      [d.id_venta, monto, fechaEmision(d.fecha_confirmacion)]);
    const [cxc] = await m.query(
      'SELECT id_cxc, estado, monto_total::text AS monto_total FROM finanzas.cuenta_cobrar WHERE id_venta = $1 FOR UPDATE', [d.id_venta]);

    // Un reenvío concurrente del mismo id_pago pudo confirmarse mientras se esperaba el bloqueo.
    const concurrente = await this.cobroPrevio(m, d);
    if (concurrente) return concurrente;

    if (cxc.estado === 'anulada') throw new ErrorCobroException(409, 'VENTA_ANULADA', 'La cuenta por cobrar de la venta está anulada.');
    if (cxc.estado !== 'pendiente') throw new ErrorCobroException(409, 'VENTA_YA_COBRADA', 'La venta ya fue cobrada.');
    if (cxc.monto_total !== monto) {
      throw new ErrorCobroException(409, 'COBRO_PARCIAL',
        `El monto del cobro (${monto}) no coincide con el total de la venta (${cxc.monto_total}); no se aceptan pagos parciales.`);
    }
    const [vigente] = await m.query(
      `SELECT 1 FROM finanzas.operacion_financiera WHERE id_cxc = $1 AND estado IN ('pendiente', 'ejecutada') LIMIT 1`, [cxc.id_cxc]);
    if (vigente) throw new ErrorCobroException(409, 'VENTA_YA_COBRADA', 'La venta ya tiene un cobro vigente.');
    const [caja] = await m.query('SELECT activa FROM finanzas.cuenta_financiera WHERE id_cuenta = 1');
    if (!caja?.activa) throw new ErrorCobroException(409, 'CAJA_NO_DISPONIBLE', 'Caja inexistente o inactiva.');

    const [{ id_operacion }] = await m.query(
      'INSERT INTO finanzas.operacion_financiera(id_cxc, monto, metodo_pago, descripcion) VALUES ($1, $2, $3, $4) RETURNING id_operacion',
      [cxc.id_cxc, monto, d.metodo_pago, descripcionCobro(d.id_pedido, d.id_venta)]);
    // Los disparadores de 08 y 10 validan origen, estado, pedido/venta y cobro vigente.
    const [{ id_solicitud }] = await m.query(
      `INSERT INTO finanzas.solicitud_pago(id_operacion, modulo_origen, referencia_externa) VALUES ($1, 'ventas', $2) RETURNING id_solicitud`,
      [id_operacion, d.id_pago]);
    await m.query(
      `INSERT INTO finanzas.cobro_ecommerce(id_solicitud, id_venta, id_pedido, id_cliente, metodo_pago,
         referencia_transaccion, fecha_confirmacion, id_evento_origen)
       VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8)`,
      [id_solicitud, d.id_venta, d.id_pedido, d.id_cliente, d.metodo_pago, d.referencia_transaccion, d.fecha_confirmacion, e.id_evento]);

    // La pasarela ya cobró: Finanzas solo registra el ingreso. Autoriza, ejecuta y genera el movimiento.
    if (tarjeta) await m.query('SELECT finanzas.decidir_operacion($1, $2, true, NULL, $3)', [id_operacion, autorizador, 'tarjeta']);
    return { creado: true, datos: await this.resultado(m, id_operacion) };
  }

  // ------------------------------------------------------------- consultas
  async consultarCobro(idPago: string): Promise<ResultadoCobro> {
    if (!PATRON_REFERENCIA.test(idPago)) throw new ErrorCobroException(400, 'FORMATO_INVALIDO', 'id_pago inválido.');
    return this.operacion(async () => {
      await this.exigirMigracion();
      const [fila] = await this.db.query(`${VISTA_COBRO} WHERE s.modulo_origen = 'ventas' AND s.referencia_externa = $1`, [idPago]);
      if (!fila) throw new ErrorCobroException(404, 'COBRO_NO_ENCONTRADO', 'Cobro no registrado en Finanzas.');
      return fila.datos as ResultadoCobro;
    });
  }

  listarCobros(f: FiltrosCobroDto): Promise<ResultadoCobro[]> {
    return this.operacion(async () => {
      await this.exigirMigracion();
      const filas: { datos: ResultadoCobro }[] = await this.db.query(
        `${VISTA_COBRO}
         WHERE ($1::text IS NULL OR o.estado = $1) AND ($2::text IS NULL OR c.metodo_pago = $2)
           AND ($3::bigint IS NULL OR c.id_venta = $3) AND ($4::bigint IS NULL OR c.id_pedido = $4)
         ORDER BY c.id_cobro DESC`,
        [f.estado ? estadoOperacion(f.estado as EstadoAutorizacion) : null, f.metodo_pago ?? null, f.venta ?? null, f.pedido ?? null]);
      return filas.map(r => r.datos);
    });
  }

  // ------------------------------------------------------------- auxiliares
  /** Errores propios de la integración con código; el resto sigue el tratamiento general de la API. */
  private operacion<T>(accion: () => Promise<T>): Promise<T> {
    return conErroresDb(this.logger, async () => {
      try { return await accion(); } catch (error) {
        if (error instanceof ConflictoIdempotenciaException) {
          throw new ErrorCobroException(409, error.ambito === 'negocio' ? 'ID_PAGO_REUTILIZADO' : 'CONFLICTO', error.message);
        }
        throw traducirErrorDb(error) ?? error;
      }
    });
  }

  private async cobroPrevio(q: Consulta, d: CobroConfirmadoDatosDto): Promise<Resultado<ResultadoCobro> | null> {
    const [previo] = await q.query(COBRO_PREVIO, [d.id_pago]) as (CobroRegistrado & { id_operacion: string })[];
    if (!previo) return null;
    if (previo.id_venta == null || !mismoCobro(previo, d)) {
      throw new ErrorCobroException(409, 'ID_PAGO_REUTILIZADO', 'id_pago ya fue recibido con otros datos.');
    }
    return { creado: false, datos: await this.resultado(q, previo.id_operacion) };
  }

  private async resultado(q: Consulta, idOperacion: string): Promise<ResultadoCobro> {
    const [fila] = await q.query(`${VISTA_COBRO} WHERE o.id_operacion = $1`, [idOperacion]);
    return fila.datos;
  }

  /** Valida la venta solo por el endpoint de E-Commerce (adaptador), nunca leyendo sus tablas. */
  private async validarVenta(idVenta: number): Promise<void> {
    try {
      await this.externos.validar('venta', idVenta);
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      const status = error.getStatus();
      if (status === 400) throw new ErrorCobroException(400, 'VENTA_INEXISTENTE', 'La venta no existe en E-Commerce.');
      if (status === 409) throw new ErrorCobroException(409, 'VENTA_NO_HABILITADA', 'La venta no está habilitada para cobrar en E-Commerce.');
      throw new ErrorCobroException(503, 'VENTA_NO_VERIFICABLE', `No se pudo verificar la venta con E-Commerce: ${error.message}`);
    }
  }

  /** Usuario de sistema que autoriza los cobros con tarjeta (punto abierto 7 del contrato). */
  private async autorizadorSistema(): Promise<string> {
    const bruto = this.config.get<string | number>('ECOMMERCE_AUTORIZADOR_ID');
    const id = idUsuarioValido(bruto == null ? undefined : String(bruto));
    if (!id) {
      throw new ErrorCobroException(503, 'INTEGRACION_NO_CONFIGURADA', 'Falta ECOMMERCE_AUTORIZADOR_ID para autorizar cobros con tarjeta.');
    }
    try {
      await this.externos.validar('usuario', id);
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      throw new ErrorCobroException(503, 'INTEGRACION_NO_CONFIGURADA', `El usuario de sistema ${id} no puede autorizar cobros: ${error.message}`);
    }
    return id;
  }

  private async exigirMigracion(): Promise<void> {
    if (this.migracionVerificada) return;
    const estado = await this.estado();
    if (estado !== 'activa') {
      throw new ErrorCobroException(503, 'INTEGRACION_NO_CONFIGURADA', `Integración E-Commerce no disponible: ${estado}.`);
    }
    this.migracionVerificada = true;
  }
}
