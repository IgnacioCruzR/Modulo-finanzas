import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { FacturaValidadaRespuesta, ResultadoPago } from '../contratos/integracion-compras.contrato';
import { conErroresDb } from '../errores-db';
import { IntegracionExternaService } from '../integracion-externa.service';
import { FiltrosFacturaDto, PATRON_REFERENCIA, RecibirFacturaValidadaDto, SolicitudPagoComprasDto } from './compras.dto';
import { IdempotenciaService } from '../idempotencia/idempotencia.service';

type Consulta = Pick<EntityManager, 'query'> | Pick<DataSource, 'query'>;
export interface Resultado<T> { creado: boolean; datos: T }

const VISTA_FACTURA = `
  SELECT f.*, f.fecha_emision::text AS fecha_emision, f.fecha_vencimiento::text AS fecha_vencimiento,
    COALESCE(SUM(o.monto) FILTER (WHERE o.estado = 'ejecutada'), 0)::numeric(15,2)::text AS monto_pagado,
    COALESCE(SUM(o.monto) FILTER (WHERE o.estado = 'pendiente'), 0)::numeric(15,2)::text AS monto_en_proceso,
    (f.monto_total - COALESCE(SUM(o.monto) FILTER (WHERE o.estado IN ('pendiente','ejecutada')), 0))::numeric(15,2)::text AS saldo_disponible,
    json_build_object('id_cxp', c.id_cxp::text, 'estado', c.estado,
      'monto_total', c.monto_total::text, 'saldo_pendiente', c.saldo_pendiente::text) AS obligacion
  FROM finanzas.factura_proveedor f
  JOIN finanzas.cuenta_pagar c ON c.id_cxp = f.id_cxp
  LEFT JOIN finanzas.solicitud_pago s ON s.id_factura = f.id_factura
  LEFT JOIN finanzas.operacion_financiera o ON o.id_operacion = s.id_operacion`;

/**
 * Integración con Compras: recepción de facturas validadas y solicitudes de pago.
 * Ambas entradas son idempotentes por la clave del módulo origen. Las reglas de
 * saldo se repiten en la base (disparadores de 08) para cubrir accesos concurrentes.
 */
@Injectable()
export class IntegracionComprasService {
  private readonly logger = new Logger(IntegracionComprasService.name);
  constructor(private readonly db: DataSource, private readonly externos: IntegracionExternaService,
    private readonly idempotencia: IdempotenciaService) {}

  /** true si 08_integracion_compras.sql está aplicada. */
  async disponible(): Promise<boolean> {
    const [{ ok }] = await this.db.query(`SELECT to_regclass('finanzas.solicitud_pago') IS NOT NULL AND to_regclass('finanzas.evento_outbox') IS NOT NULL AS ok`);
    return ok;
  }

  // ------------------------------------------------------------- facturas
  async recibirFactura(d: RecibirFacturaValidadaDto, transaccion?: EntityManager): Promise<Resultado<FacturaValidadaRespuesta>> {
    const tipo = d.tipo_dte ?? 33;
    const exento = d.monto_exento ?? 0;
    if (d.monto_neto + exento + d.monto_iva !== d.monto_total) throw new BadRequestException('monto_total debe ser monto_neto + monto_exento + monto_iva.');
    if (tipo === 34 && (d.monto_neto !== 0 || d.monto_iva !== 0)) throw new BadRequestException('Una factura exenta (34) no tiene monto neto ni IVA.');
    if (tipo === 33 && d.monto_neto === 0) throw new BadRequestException('Una factura afecta (33) requiere monto neto.');
    if (d.fecha_vencimiento && d.fecha_vencimiento < d.fecha_emision) throw new BadRequestException('El vencimiento no puede ser anterior a la emisión.');
    if (d.fecha_validacion.slice(0, 10) < d.fecha_emision) throw new BadRequestException('La validación no puede ser anterior a la emisión.');
    if (new Date(d.fecha_validacion).getTime() > Date.now() + 5 * 60_000) throw new BadRequestException('fecha_validacion no puede estar en el futuro.');

    return conErroresDb(this.logger, () => this.idempotencia.procesar<FacturaValidadaRespuesta>({
      emisor: 'compras', tipo: 'factura.validada', claveEvento: `factura:${d.id_factura_compras}`,
      claveNegocio: `${d.rut_proveedor}:${tipo}:${d.folio}`,
      evento: d, negocio: { ...d, tipo_dte: tipo, monto_exento: exento },
    }, async m => {
      // Un reenvío idéntico responde sin volver a consultar Compras.
      const previa = await this.facturaPrevia(m, d, tipo, exento);
      if (previa) return previa;
      await this.externos.validar('orden_compra', d.id_oc);
      // Si la OC aún no tiene obligación, se crea por el total de esta factura.
      await m.query(
        `INSERT INTO finanzas.cuenta_pagar(id_oc, monto_total, saldo_pendiente, fecha_emision, fecha_vencimiento)
         VALUES ($1, $2, $2, $3::date, $4::date) ON CONFLICT (id_oc) DO NOTHING`,
        [d.id_oc, d.monto_total.toFixed(2), d.fecha_emision, d.fecha_vencimiento ?? null]);
      const [cxp] = await m.query('SELECT id_cxp FROM finanzas.cuenta_pagar WHERE id_oc = $1 FOR UPDATE', [d.id_oc]);
      const concurrente = await this.facturaPrevia(m, d, tipo, exento);
      if (concurrente) return concurrente;
      const [{ id_factura }] = await m.query(
        `INSERT INTO finanzas.factura_proveedor(id_factura_compras, id_cxp, id_oc, id_proveedor, rut_proveedor, tipo_dte, folio,
           monto_neto, monto_exento, monto_iva, monto_total, fecha_emision, fecha_vencimiento, fecha_validacion, id_validador)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::date,$13::date,$14::timestamptz,$15) RETURNING id_factura`,
        [d.id_factura_compras, cxp.id_cxp, d.id_oc, d.id_proveedor, d.rut_proveedor, tipo, d.folio,
          d.monto_neto.toFixed(2), exento.toFixed(2), d.monto_iva.toFixed(2), d.monto_total.toFixed(2),
          d.fecha_emision, d.fecha_vencimiento ?? null, d.fecha_validacion, d.id_validador]);
      return { creado: true, datos: await this.vistaFactura(m, id_factura) };
    }, (m, original) => this.vistaFactura(m, original.id_factura), { transaccion, opcional: true }));
  }

  private async facturaPrevia(q: Consulta, d: RecibirFacturaValidadaDto, tipo: number, exento: number) {
    const [previa] = await q.query(
      `SELECT *, fecha_emision::text AS fecha_emision, fecha_vencimiento::text AS fecha_vencimiento
       FROM finanzas.factura_proveedor WHERE id_factura_compras = $1`, [d.id_factura_compras]);
    if (!previa) return null;
    if (!mismaFactura(previa, d, tipo, exento)) throw new ConflictException('id_factura_compras ya fue recibida con otros datos.');
    return { creado: false, datos: await this.vistaFactura(q, previa.id_factura) };
  }

  obtenerFacturaCompras(idFacturaCompras: string) {
    return conErroresDb(this.logger, async () => {
      const [f] = await this.db.query(`${VISTA_FACTURA} WHERE f.id_factura_compras = $1 GROUP BY f.id_factura, c.id_cxp`, [idFacturaCompras]);
      if (!f) throw new NotFoundException('Factura no recibida por Finanzas.');
      return f as FacturaValidadaRespuesta;
    });
  }

  listarFacturas(filtros: FiltrosFacturaDto) {
    return conErroresDb(this.logger, () => this.db.query(
      `${VISTA_FACTURA} WHERE ($1::bigint IS NULL OR f.id_oc = $1) AND ($2::bigint IS NULL OR f.id_proveedor = $2)
       GROUP BY f.id_factura, c.id_cxp ORDER BY f.id_factura DESC`,
      [filtros.orden_compra ?? null, filtros.proveedor ?? null]));
  }

  private async vistaFactura(q: Consulta, id: string): Promise<FacturaValidadaRespuesta> {
    const [f] = await q.query(`${VISTA_FACTURA} WHERE f.id_factura = $1 GROUP BY f.id_factura, c.id_cxp`, [id]);
    return f;
  }

  // ------------------------------------------------------------- solicitudes
  async solicitarPago(d: SolicitudPagoComprasDto, transaccion?: EntityManager): Promise<Resultado<ResultadoPago>> {
    const monto = d.monto.toFixed(2);
    return conErroresDb(this.logger, () => this.idempotencia.procesar<ResultadoPago>({
      emisor: 'compras', tipo: 'pago.solicitado', claveEvento: `solicitud:${d.referencia_externa}`,
      claveNegocio: d.referencia_externa, evento: d, negocio: d,
    }, async m => {
      const previa = await this.solicitudPrevia(m, d, monto);
      if (previa) return previa;
      const [f] = await m.query(
        'SELECT id_factura, id_cxp, id_oc, tipo_dte, folio FROM finanzas.factura_proveedor WHERE id_factura_compras = $1', [d.id_factura_compras]);
      if (!f) throw new NotFoundException('Factura no recibida por Finanzas.');
      await this.externos.validar('orden_compra', f.id_oc);
      const [c] = await m.query(
        'SELECT estado, ($2::numeric > saldo_pendiente) AS excede FROM finanzas.cuenta_pagar WHERE id_cxp = $1 FOR UPDATE', [f.id_cxp, monto]);
      const concurrente = await this.solicitudPrevia(m, d, monto);
      if (concurrente) return concurrente;
      if (!c || c.estado === 'anulada' || c.estado === 'pagada' || c.excede) {
        throw new ConflictException('La obligación no admite este importe o no tiene saldo pendiente.');
      }
      const [caja] = await m.query('SELECT activa FROM finanzas.cuenta_financiera WHERE id_cuenta = 1');
      if (!caja?.activa) throw new ConflictException('Caja inexistente o inactiva.');
      const descripcion = d.descripcion || `Pago factura ${f.tipo_dte} N° ${f.folio}, OC ${f.id_oc}`;
      const [{ id_operacion }] = await m.query(
        'INSERT INTO finanzas.operacion_financiera(id_cxp, monto, metodo_pago, descripcion) VALUES ($1,$2,$3,$4) RETURNING id_operacion',
        [f.id_cxp, monto, d.metodo_pago ?? null, descripcion]);
      // El disparador valida estado, pertenencia de la factura y saldo disponible.
      await m.query(
        `INSERT INTO finanzas.solicitud_pago(id_operacion, modulo_origen, referencia_externa, id_factura, id_solicitante)
         VALUES ($1, 'compras', $2, $3, $4)`,
        [id_operacion, d.referencia_externa, f.id_factura, d.id_solicitante ?? null]);
      return { creado: true, datos: await this.resultado(m, id_operacion) };
    }, (m, original) => this.resultado(m, original.id_operacion), { transaccion, opcional: true }));
  }

  private async solicitudPrevia(q: Consulta, d: SolicitudPagoComprasDto, monto: string) {
    const [previa] = await q.query(
      `SELECT s.id_operacion, f.id_factura_compras::text AS id_factura_compras, o.monto::text AS monto
       FROM finanzas.solicitud_pago s JOIN finanzas.operacion_financiera o USING (id_operacion)
       LEFT JOIN finanzas.factura_proveedor f ON f.id_factura = s.id_factura
       WHERE s.modulo_origen = 'compras' AND s.referencia_externa = $1`, [d.referencia_externa]);
    if (!previa) return null;
    if (previa.id_factura_compras !== String(d.id_factura_compras) || previa.monto !== monto) {
      throw new ConflictException('referencia_externa ya fue usada con otra factura o monto.');
    }
    return { creado: false, datos: await this.resultado(q, previa.id_operacion) };
  }

  async consultarSolicitud(referencia: string): Promise<ResultadoPago> {
    if (!PATRON_REFERENCIA.test(referencia)) throw new BadRequestException('referencia_externa inválida.');
    return conErroresDb(this.logger, async () => {
      const [fila] = await this.db.query(
        `SELECT finanzas.datos_resultado_pago(o.id_operacion, o.estado) AS datos
         FROM finanzas.solicitud_pago s JOIN finanzas.operacion_financiera o USING (id_operacion)
         WHERE s.modulo_origen = 'compras' AND s.referencia_externa = $1`, [referencia]);
      if (!fila) throw new NotFoundException('Solicitud de pago no encontrada.');
      return fila.datos as ResultadoPago;
    });
  }

  private async resultado(q: Consulta, idOperacion: string): Promise<ResultadoPago> {
    const [fila] = await q.query(
      'SELECT finanzas.datos_resultado_pago(id_operacion, estado) AS datos FROM finanzas.operacion_financiera WHERE id_operacion = $1', [idOperacion]);
    return fila.datos;
  }
}

/** Compara un reenvío con la factura almacenada (BIGINT y NUMERIC llegan como texto). */
function mismaFactura(f: Record<string, unknown>, d: RecibirFacturaValidadaDto, tipo: number, exento: number): boolean {
  return String(f.id_oc) === String(d.id_oc)
    && String(f.id_proveedor) === String(d.id_proveedor)
    && f.rut_proveedor === d.rut_proveedor
    && Number(f.tipo_dte) === tipo
    && String(f.folio) === String(d.folio)
    && Number(f.monto_neto) === d.monto_neto
    && Number(f.monto_exento) === exento
    && Number(f.monto_iva) === d.monto_iva
    && Number(f.monto_total) === d.monto_total
    && f.fecha_emision === d.fecha_emision
    && (f.fecha_vencimiento ?? null) === (d.fecha_vencimiento ?? null)
    && new Date(f.fecha_validacion as string).getTime() === new Date(d.fecha_validacion).getTime()
    && String(f.id_validador) === String(d.id_validador);
}
