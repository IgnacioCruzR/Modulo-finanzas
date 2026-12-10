import { ServiceUnavailableException } from '@nestjs/common';
import { isISO8601 } from 'class-validator';
import { ESTADO_PENDIENTE_POSTVENTA, PATRON_MONTO_POSTVENTA, type ReembolsoPostventa } from '../contratos/integracion-postventa.contrato';
import type { AdaptadorReferencia, FalloReferencia, ResultadoReferencia } from './adaptador-referencia';
import { PuenteHttp } from './puente-http';

function esId(valor: unknown): valor is number {
  return typeof valor === 'number' && Number.isSafeInteger(valor) && valor > 0;
}

export class PuenteReembolso extends PuenteHttp implements AdaptadorReferencia<ReembolsoPostventa> {
  override async consultar(id: string): Promise<ResultadoReferencia> {
    const detalle = await this.consultarDetalle(id);
    return typeof detalle === 'string' ? detalle : 'valida';
  }

  async consultarDetalle(id: string): Promise<ReembolsoPostventa | FalloReferencia> {
    const respuesta = await this.obtener(id);
    if (typeof respuesta === 'string') return respuesta;
    const { id_venta, id_pedido, monto, estado, motivo, fecha_solicitud } = respuesta;
    if (!esId(respuesta.id) || String(respuesta.id) !== id || !esId(id_venta) || !esId(id_pedido)
      || typeof monto !== 'string' || !PATRON_MONTO_POSTVENTA.test(monto)
      || typeof estado !== 'string' || !estado || typeof motivo !== 'string' || !motivo.trim() || motivo.length > 2000
      || typeof fecha_solicitud !== 'string' || !/T.+(?:Z|[+-]\d{2}:\d{2})$/.test(fecha_solicitud)
      || !isISO8601(fecha_solicitud, { strict: true, strictSeparator: true })) {
      throw new ServiceUnavailableException('La respuesta de Postventa es incompatible con el contrato.');
    }
    if (estado !== ESTADO_PENDIENTE_POSTVENTA) return 'no_habilitada';
    return { id, id_venta: String(id_venta), id_pedido: String(id_pedido), monto: Number(monto), moneda: 'CLP', estado, motivo, fecha_solicitud };
  }
}
