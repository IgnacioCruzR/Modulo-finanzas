import type { NotificacionPago } from '../contratos/integracion-compras.contrato';

/** Contrato real del receptor RRHH 398e528. paidAmount significa egreso local. */
export interface ResultadoParaRrhh {
  eventId: string;
  payrollId: number;
  financialOperationId: string;
  status: 'pendiente' | 'autorizada' | 'rechazada';
  paidAmount?: number;
  executionDate?: string;
  financialMovementId?: string;
  rejectionReason?: string;
}
export class ResultadoRrhhIncompatible extends Error {}
export function prepararResultadoRrhh(evento: NotificacionPago): ResultadoParaRrhh {
  const d=evento.datos;
  const id=Number(d.referencias?.id_liquidacion);
  const tipo=d.estado==='pendiente'?'pago.solicitado':d.estado==='ejecutada'?'pago.ejecutado':'pago.rechazado';
  if(evento.destinatario!=='rrhh'||d.origen!=='remuneracion'||!Number.isSafeInteger(id)||id<=0
    ||!d.id_operacion||!evento.id_evento||!['pendiente','ejecutada','rechazada'].includes(d.estado)||evento.tipo!==tipo){
    throw new ResultadoRrhhIncompatible('El evento no corresponde a un resultado de remuneración válido.');
  }
  const resultado:ResultadoParaRrhh={eventId:evento.id_evento,payrollId:id,financialOperationId:d.id_operacion,
    status:d.estado==='ejecutada'?'autorizada':d.estado};
  if(d.estado==='ejecutada'){
    const monto=Number(d.monto);
    const fecha=new Date(d.fecha_ejecucion ?? '');
    if(!Number.isFinite(monto)||monto<=0||monto>=1e8||!Number.isFinite(fecha.getTime())||!d.movimiento?.id_mov_fin){
      throw new ResultadoRrhhIncompatible('El egreso requiere monto, fecha y movimiento confirmados.');
    }
    const partes=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(fecha);
    const valor=(tipo:string)=>partes.find(p=>p.type===tipo)!.value;
    resultado.paidAmount=monto;
    resultado.executionDate=`${valor('year')}-${valor('month')}-${valor('day')}`;
    resultado.financialMovementId=d.movimiento.id_mov_fin;
  }
  if(d.estado==='rechazada'){
    const motivo=d.autorizacion?.observacion?.trim();
    if(!motivo||motivo.length>255)throw new ResultadoRrhhIncompatible('El receptor RRHH requiere un motivo de 1 a 255 caracteres.');
    resultado.rejectionReason=motivo;
  }
  return resultado;
}
