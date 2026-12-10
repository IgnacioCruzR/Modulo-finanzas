import { ServiceUnavailableException } from '@nestjs/common';
import { isISO8601 } from 'class-validator';
import { PATRON_REFERENCIA } from '../compras/compras.dto';
import type { ReembolsoPostventa } from '../contratos/integracion-postventa.contrato';
import type { AdaptadorReferencia, FalloReferencia } from './adaptador-referencia';
import { PuenteHttp } from './puente-http';

function esId(valor: unknown): valor is string {
  return typeof valor === 'string' && /^[1-9]\d{0,18}$/.test(valor) && BigInt(valor) <= 9223372036854775807n;
}

export class PuenteReembolso extends PuenteHttp implements AdaptadorReferencia<ReembolsoPostventa> {
  async consultarDetalle(id: string, token: string): Promise<ReembolsoPostventa | FalloReferencia> {
    const respuesta = await this.obtener(id, token);
    if (typeof respuesta === 'string') return respuesta;
    if (!respuesta.habilitada) return 'no_habilitada';
    const { id_venta, id_pedido, id_pago, monto, moneda, estado, motivo, fecha_solicitud } = respuesta;
    if (!esId(id_venta) || !esId(id_pedido) || typeof id_pago !== 'string' || !PATRON_REFERENCIA.test(id_pago)
      || typeof monto !== 'number' || !Number.isSafeInteger(monto) || monto <= 0 || moneda !== 'CLP'
      || typeof estado !== 'string' || !estado || typeof motivo !== 'string' || !motivo.trim() || motivo.length > 2000
      || typeof fecha_solicitud !== 'string' || !/T.+(?:Z|[+-]\d{2}:\d{2})$/.test(fecha_solicitud)
      || !isISO8601(fecha_solicitud, { strict: true, strictSeparator: true })) {
      throw new ServiceUnavailableException('La respuesta de Postventa es incompatible con el contrato.');
    }
    return { id, habilitada: true, id_venta, id_pedido, id_pago, monto, moneda, estado, motivo, fecha_solicitud };
  }
}
