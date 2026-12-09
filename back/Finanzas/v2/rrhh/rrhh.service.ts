import { Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { conErroresDb } from '../errores-db';
import { canonico, IdempotenciaService } from '../idempotencia/idempotencia.service';
import { LiquidacionRrhh, RrhhClient } from './rrhh.client';

@Injectable()
export class IntegracionRrhhService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger=new Logger(IntegracionRrhhService.name);
  private temporizador?: NodeJS.Timeout;
  private sincronizando=false;
  constructor(private readonly db:DataSource,private readonly client:RrhhClient,
    private readonly idempotencia:IdempotenciaService,private readonly config:ConfigService) {}
  async estado() {
    const [{ existe }]=await this.db.query("SELECT to_regclass('finanzas.remuneracion_rrhh') IS NOT NULL AS existe");
    return { habilitada:this.client.habilitado,migracion:existe?'aplicada':'12-pendiente',
      sincronizacion_automatica:this.config.get('RRHH_SYNC_ENABLED')==='true',
      devolucion_resultados:this.client.habilitado&&this.config.get('RRHH_RESULTADOS_ENABLED')==='true'
        ?(this.config.get('OUTBOX_PUBLICADOR_ENABLED')==='true'?'envio-automatico-configurado':'publicador-deshabilitado')
        :'consulta-disponible-envio-deshabilitado' };
  }
  private async exigirMigracion() {
    if ((await this.estado()).migracion!=='aplicada') throw new ServiceUnavailableException('Falta aplicar 12_integracion_rrhh.sql en la base de pruebas.');
  }
  consultarFuente() { return this.client.liquidaciones(); }
  private async resultado(m: Pick<EntityManager,'query'> | Pick<DataSource,'query'>, id: string) {
    const [fila]=await m.query('SELECT finanzas.datos_resultado_pago(id_operacion,estado) AS datos FROM finanzas.operacion_financiera WHERE id_operacion=$1',[id]);
    if (!fila) throw new NotFoundException('Operación no encontrada.');
    return fila.datos;
  }
  async importar(id:string) {
    await this.exigirMigracion();
    const liquidacion=await this.client.liquidacion(id);
    return this.registrar(liquidacion);
  }
  private registrar(r:LiquidacionRrhh) {
    return conErroresDb(this.logger,()=>this.idempotencia.procesar<{id_operacion:string}>({
      emisor:'rrhh',tipo:'liquidacion.aprobada',claveEvento:`liquidacion:${r.id}`,claveNegocio:String(r.id),evento:r,negocio:r,
    },async m=>{
      const [rem]=await m.query(`INSERT INTO finanzas.remuneracion_rrhh
        (id_liquidacion,id_empleado,id_contrato,periodo,monto_liquido,fecha_programada_pago,fuente)
        VALUES($1,$2,$3,$4,$5,$6::date,$7::jsonb) RETURNING id_remuneracion`,
        [r.id,r.employeeId,r.contractId,r.period,r.netAmount.toFixed(2),r.scheduledPaymentDate,JSON.stringify(r)]);
      const [o]=await m.query(`INSERT INTO finanzas.operacion_financiera(id_remuneracion,monto,metodo_pago,descripcion)
        VALUES($1,$2,'transferencia',$3) RETURNING id_operacion`,[rem.id_remuneracion,r.netAmount.toFixed(2),`Remuneración ${r.period}, empleado ${r.employeeId}, liquidación ${r.id}`]);
      return {creado:true,datos:await this.resultado(m,o.id_operacion)};
    },(m,original)=>this.resultado(m,original.id_operacion)));
  }
  async validarVigencia(idRemuneracion:string) {
    const [r]=await this.db.query('SELECT fuente FROM finanzas.remuneracion_rrhh WHERE id_remuneracion=$1',[idRemuneracion]);
    if (!r) throw new NotFoundException('Remuneración no encontrada.');
    const actual=await this.client.liquidacion(String(r.fuente.id));
    if (canonico(actual)!==canonico(r.fuente)) {
      throw new ServiceUnavailableException('La liquidación cambió en RRHH; no se puede ejecutar la solicitud anterior.');
    }
  }
  validarAutorizador(idLocal:number) { return this.client.validarAutorizador(idLocal); }
  async consultar(id:string) {
    await this.exigirMigracion();
    const [o]=await this.db.query(`SELECT o.id_operacion FROM finanzas.operacion_financiera o
      JOIN finanzas.remuneracion_rrhh r USING(id_remuneracion) WHERE r.id_liquidacion=$1`,[id]);
    if (!o) throw new NotFoundException('Liquidación todavía no importada.');
    return this.resultado(this.db,o.id_operacion);
  }
  async sincronizar() {
    await this.exigirMigracion();
    const resultados=[];
    for (const r of await this.client.liquidaciones()) {
      try { const resultado=await this.registrar(r); resultados.push({id_liquidacion:r.id,creado:resultado.creado,id_operacion:resultado.datos.id_operacion}); }
      catch { resultados.push({id_liquidacion:r.id,error:'No se importó. Revisa si la referencia cambió o existe un conflicto.'}); }
    }
    return {resultados};
  }
  onApplicationBootstrap() {
    if (this.config.get('RRHH_SYNC_ENABLED')!=='true' || !this.client.habilitado) return;
    const intervalo=Number(this.config.get('RRHH_SYNC_INTERVALO_MS') ?? 30000);
    if (!Number.isInteger(intervalo) || intervalo<5000 || intervalo>3600000) throw new Error('Intervalo RRHH inválido.');
    this.temporizador=setInterval(()=>{
      if (this.sincronizando) return;
      this.sincronizando=true;
      void this.sincronizar().then(r=>{
        if (r.resultados.some(x=>'error' in x)) this.logger.warn('Hay liquidaciones no importadas. Revisar conflictos de RRHH.');
      }).catch(()=>this.logger.warn('No se pudo sincronizar RRHH. Se reintentará en el siguiente ciclo.'))
        .finally(()=>{this.sincronizando=false;});
    },intervalo);
    this.temporizador.unref();
  }
  onModuleDestroy() { if(this.temporizador) clearInterval(this.temporizador); }
}
