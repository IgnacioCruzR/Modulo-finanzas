import type { NotificacionPago } from '../contratos/integracion-compras.contrato';
import type { ResultadoParaRrhh } from '../contratos/integracion-rrhh.contrato';

export type { ResultadoParaRrhh } from '../contratos/integracion-rrhh.contrato';

export class ResultadoRrhhIncompatible extends Error {}

export function prepararResultadoRrhh(evento: NotificacionPago): ResultadoParaRrhh {
  const d = evento.datos;
  const id = Number(d.referencias?.id_liquidacion);
  const tipo = d.estado === 'pendiente' ? 'pago.solicitado' : d.estado === 'ejecutada' ? 'pago.ejecutado' : 'pago.rechazado';
  if (evento.destinatario !== 'rrhh' || d.origen !== 'remuneracion' || d.moneda !== 'CLP' || !Number.isSafeInteger(id) || id <= 0
    || !d.id_operacion || d.id_operacion !== evento.agregado.id || !evento.id_evento
    || !['pendiente', 'ejecutada', 'rechazada'].includes(d.estado) || evento.tipo !== tipo) {
    throw new ResultadoRrhhIncompatible('El evento no corresponde a un resultado de remuneración válido.');
  }
  const resultado = { eventId: evento.id_evento, payrollId: id, financialOperationId: d.id_operacion };
  if (d.estado === 'ejecutada') {
    const monto = Number(d.monto);
    const fecha = new Date(d.fecha_ejecucion ?? '');
    if (!Number.isFinite(monto) || monto <= 0 || monto >= 1e8 || !Number.isFinite(fecha.getTime())
      || d.movimiento?.tipo_flujo !== 'egreso' || !d.movimiento.id_mov_fin) {
      throw new ResultadoRrhhIncompatible('El egreso requiere monto, fecha y movimiento confirmados.');
    }
    const partes = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(fecha);
    const valor = (tipo: string) => partes.find(p => p.type === tipo)!.value;
    return {
      ...resultado, status: 'autorizada', paidAmount: monto,
      executionDate: `${valor('year')}-${valor('month')}-${valor('day')}`, financialMovementId: d.movimiento.id_mov_fin,
    };
  }
  if (d.estado === 'rechazada') {
    const motivo = d.autorizacion?.observacion?.trim();
    if (!motivo || motivo.length > 255) throw new ResultadoRrhhIncompatible('El receptor RRHH requiere un motivo de 1 a 255 caracteres.');
    return { ...resultado, status: 'rechazada', rejectionReason: motivo };
  }
  return { ...resultado, status: 'pendiente' };
}
