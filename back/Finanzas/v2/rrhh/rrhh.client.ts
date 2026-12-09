import { ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NotificacionPago } from '../contratos/integracion-compras.contrato';
import { prepararResultadoRrhh, ResultadoRrhhIncompatible } from './resultado-rrhh';

export class ErrorHttpRrhh extends ServiceUnavailableException {
  constructor(readonly statusExterno:number){super(`RRHH rechazó la solicitud (HTTP ${statusExterno}).`);}
}

/** Formato real del repositorio Lesgo-RRHH, revisión 71a5c27. */
export interface LiquidacionRrhh {
  id: number; employeeId: number; contractId: number; period: string;
  netAmount: number; scheduledPaymentDate: string; approvalStatus: 'Aprobada';
}
const positivo = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v>0;
export function validarLiquidacion(v: unknown): LiquidacionRrhh {
  const r = v as LiquidacionRrhh;
  if (!r || !positivo(r.id) || !positivo(r.employeeId) || !positivo(r.contractId)
    || !/^\d{4}-(0[1-9]|1[0-2])$/.test(r.period) || r.approvalStatus !== 'Aprobada'
    || typeof r.netAmount !== 'number' || !Number.isFinite(r.netAmount) || r.netAmount<=0 || r.netAmount>=1e8
    || Math.abs(Math.round(r.netAmount*100)/100-r.netAmount)>1e-8
    || typeof r.scheduledPaymentDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.scheduledPaymentDate)
    || !Number.isFinite(Date.parse(r.scheduledPaymentDate))
    || new Date(r.scheduledPaymentDate).toISOString().slice(0,10)!==r.scheduledPaymentDate) {
    throw new ServiceUnavailableException('RRHH devolvió una liquidación incompatible o no aprobada.');
  }
  return { id:r.id,employeeId:r.employeeId,contractId:r.contractId,period:r.period,
    netAmount:r.netAmount,scheduledPaymentDate:r.scheduledPaymentDate,approvalStatus:r.approvalStatus };
}

@Injectable()
export class RrhhClient {
  private token?: { valor: string; vence: number };
  constructor(private readonly config: ConfigService) {}
  get habilitado() { return this.config.get('RRHH_ENABLED') === 'true'; }
  private async request(path: string, init: RequestInit = {}): Promise<unknown> {
    if (!this.habilitado) throw new ServiceUnavailableException('La integración RRHH está deshabilitada.');
    const url = URL.parse(this.config.get<string>('RRHH_BASE_URL') ?? '');
    if (!url || !['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new ServiceUnavailableException('Falta una URL base válida para RRHH.');
    }
    const [pathname,query] = path.split('?');
    url.pathname = url.pathname.replace(/\/+$/,'') + pathname;
    url.search = query ?? '';
    const timeout = Number(this.config.get('INTEGRATION_TIMEOUT_MS') ?? 5000);
    if (!Number.isInteger(timeout) || timeout<1 || timeout>30000) throw new ServiceUnavailableException('Timeout RRHH inválido.');
    try {
      const r = await fetch(url, { ...init, redirect:'error',signal:AbortSignal.timeout(timeout) });
      if (!r.ok) {
        void r.body?.cancel().catch(()=>undefined);
        throw new ErrorHttpRrhh(r.status);
      }
      if (r.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
        void r.body?.cancel().catch(()=>undefined);
        throw new Error('Respuesta HTTP incompatible');
      }
      return await r.json();
    } catch(error) {
      if(error instanceof ErrorHttpRrhh)throw error;
      throw new ServiceUnavailableException('No se pudo consultar RRHH. Revisa servicio, credenciales y conectividad.');
    }
  }
  private async bearer(): Promise<string> {
    const fijo = this.config.get<string>('RRHH_ACCESS_TOKEN');
    if (fijo) return fijo;
    if (this.token && this.token.vence>Date.now()) return this.token.valor;
    const username = this.config.get<string>('RRHH_USERNAME');
    const password = this.config.get<string>('RRHH_PASSWORD');
    if (!username || !password) throw new ServiceUnavailableException('Configura un token o una cuenta de consulta de RRHH.');
    const body = await this.request('/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password})}) as { accessToken?: unknown };
    if (typeof body.accessToken !== 'string' || !body.accessToken) throw new ServiceUnavailableException('RRHH no entregó un token válido.');
    this.token={valor:body.accessToken,vence:Date.now()+5*60_000};
    return body.accessToken;
  }
  private async conBearer(path:string,init:RequestInit={}):Promise<unknown>{
    for(let intento=0;intento<2;intento++){
      const headers=new Headers(init.headers);
      headers.set('Authorization','Bearer '+await this.bearer());
      try{return await this.request(path,{...init,headers});}
      catch(error){
        if(intento===0&&error instanceof ErrorHttpRrhh&&error.statusExterno===401&&!this.config.get('RRHH_ACCESS_TOKEN')){
          this.token=undefined;
        }else throw error;
      }
    }
    throw new ServiceUnavailableException('No se pudo autenticar el envío a RRHH.');
  }
  async enviarResultado(evento:NotificacionPago):Promise<{duplicate:boolean}>{
    const body=prepararResultadoRrhh(evento);
    const respuesta=await this.conBearer(`/hr/liquidaciones/${body.payrollId}/resultado-financiero`,{
      method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':body.eventId},body:JSON.stringify(body),
    }) as {duplicate?:unknown;payroll?:{id?:unknown;financialOperationId?:unknown;financialAuthorizationStatus?:unknown;paidAmount?:unknown;financialMovementId?:unknown;paymentExecutionDate?:unknown;rejectionReason?:unknown}};
    const r=respuesta?.payroll;
    const finalPosterior=respuesta?.duplicate===true&&body.status==='pendiente'&&['autorizada','rechazada'].includes(String(r?.financialAuthorizationStatus));
    if(typeof respuesta?.duplicate!=='boolean'||r?.id!==body.payrollId||r.financialOperationId!==body.financialOperationId
      ||(r.financialAuthorizationStatus!==body.status&&!finalPosterior)
      ||(body.status==='autorizada'&&(r.paidAmount!==body.paidAmount||r.financialMovementId!==body.financialMovementId||r.paymentExecutionDate!==body.executionDate))
      ||(body.status==='rechazada'&&r.rejectionReason!==body.rejectionReason)){
      throw new ResultadoRrhhIncompatible('RRHH no confirmó el resultado financiero enviado.');
    }
    return {duplicate:respuesta.duplicate};
  }
  async liquidaciones(): Promise<LiquidacionRrhh[]> {
    const body = await this.request('/hr/liquidaciones?estado=aprobada',{headers:{Authorization:'Bearer '+await this.bearer()}});
    if (!Array.isArray(body)) throw new ServiceUnavailableException('La respuesta de liquidaciones de RRHH no es una lista.');
    const lista = body.map(validarLiquidacion);
    if (new Set(lista.map(r=>r.id)).size !== lista.length) throw new ServiceUnavailableException('RRHH devolvió IDs de liquidación duplicados.');
    return lista;
  }
  async liquidacion(id: string): Promise<LiquidacionRrhh> {
    const r = (await this.liquidaciones()).find(r=>String(r.id)===id);
    if (!r) throw new ConflictException('La liquidación no está aprobada o ya no está disponible en RRHH.');
    return r;
  }
  async validarAutorizador(idLocal: string | number): Promise<number> {
    let mapa: unknown;
    try { mapa=JSON.parse(this.config.get<string>('RRHH_AUTORIZADORES_MAP') ?? '{}'); }
    catch { throw new ServiceUnavailableException('El mapa de identidades de RRHH no es válido.'); }
    const id = mapa && typeof mapa==='object' && !Array.isArray(mapa)
      ? (mapa as Record<string,unknown>)[String(idLocal)] : undefined;
    if (!positivo(id)) throw new ServiceUnavailableException('El usuario de Finanzas no tiene una identidad RRHH vinculada.');
    const key = this.config.get<string>('RRHH_MODULE_API_KEY');
    if (!key || key.length<64) throw new ServiceUnavailableException('Falta la clave de servicio de Finanzas registrada en RRHH.');
    const body = await this.request(`/hr/modules/finanzas/employees/${id}/eligibility?requiredRole=JEFE_FINANZAS`,
      {headers:{'X-Caller-Module':'finanzas','X-Module-API-Key':key}}) as Record<string,unknown>;
    if (body?.moduleId!=='finanzas' || body.employeeId!==id || body.requiredRole!=='JEFE_FINANZAS' || typeof body.allowed!=='boolean') {
      throw new ServiceUnavailableException('RRHH devolvió una validación de identidad incompatible.');
    }
    if (!body.allowed || body.reason!=='ELIGIBLE') throw new ConflictException('RRHH no habilita a esta persona como JEFE_FINANZAS.');
    return id;
  }
}
