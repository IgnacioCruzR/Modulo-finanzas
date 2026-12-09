const { test }=require('node:test');
const assert=require('node:assert/strict');
const { Client }=require('pg');
if(process.env.FINANZAS_TEST_ISOLATED!=='1'||process.env.DB_HOST!=='db'||process.env.DB_NAME!=='erp_local'||!['http://rrhh:3000','http://host.docker.internal:3002'].includes(process.env.RRHH_BASE_URL))throw new Error('Solo contenedores de pruebas.');
const base='http://127.0.0.1:3000/api/finanzas';
const authenticated=require('./auth-helper.cjs').crearFetchAutenticado(base);
const db=new Client({host:'db',database:'erp_local',user:process.env.DB_USER,password:process.env.DB_PASSWORD});
const hrDb=process.env.RRHH_TEST_DB_HOST?new Client({host:process.env.RRHH_TEST_DB_HOST,port:15435,database:'erp_local',user:'erp_user',password:'qa-local'}):db;
async function req(path,body,status=200){
  const r=await authenticated(base+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const value=await r.json(); assert.equal(r.status,status,JSON.stringify(value));return value;
}
const importar=(id,status=201)=>req(`/integracion/rrhh/liquidaciones/${id}/importar`,{},status);
const decidir=(id,body,status=200)=>req(`/operaciones/${id}/decision`,body,status);
const saldo=async()=>(await req('/caja/saldo')).saldo_actual;
async function esperar(check){
  for(let i=0;i<80;i++){if(await check())return;await new Promise(resolve=>setTimeout(resolve,100));}
  assert.fail('No llegó el resultado financiero a RRHH dentro del plazo.');
}
test('Finanzas y código real de RRHH: consulta, idempotencia, decisiones, permisos y caja',async t=>{
  await db.connect();
  if(hrDb!==db)await hrDb.connect();
  try{
    if(process.env.RRHH_TRAS_REINICIO==='1'){
      const antes=await saldo();
      const movimientos=(await db.query('SELECT count(*)::int n FROM finanzas.movimiento_financiero')).rows[0].n;
      const r=await importar(501,200);assert.equal(r.estado,'ejecutada');
      assert.equal(await saldo(),antes);
      assert.equal((await db.query('SELECT count(*)::int n FROM finanzas.movimiento_financiero')).rows[0].n,movimientos);
      assert.equal((await req('/integracion/rrhh/liquidaciones/501/resultado')).autorizador_rrhh.employeeId,'42');
      return;
    }
    await t.test('lee liquidaciones aprobadas de RRHH sin importar pendientes',async()=>{
      const r=await req('/integracion/rrhh/liquidaciones');
      assert.equal(r.length,5);assert.ok(r.every(x=>x.approvalStatus==='Aprobada'));
      await importar(502,409);
      assert.equal((await db.query('SELECT count(*)::int n FROM finanzas.remuneracion_rrhh')).rows[0].n,0);
    });
    let op;
    await t.test('seis importaciones concurrentes crean una sola operación, sin mover caja',async()=>{
      const antes=await saldo();
      const respuestas=await Promise.all(Array.from({length:6},async()=>{
        const r=await authenticated(base+'/integracion/rrhh/liquidaciones/501/importar',{method:'POST'});
        return {status:r.status,datos:await r.json()};
      }));
      assert.deepEqual(respuestas.map(r=>r.status).sort(),[200,200,200,200,200,201]);
      assert.equal(new Set(respuestas.map(r=>r.datos.id_operacion)).size,1);
      op=respuestas[0].datos;assert.equal(op.origen,'remuneracion');assert.equal(op.monto,'850000.50');
      assert.equal(op.referencias.id_liquidacion,'501');assert.equal(await saldo(),antes);
      assert.equal((await req('/operaciones?origen=remuneracion')).length,1);
      await esperar(async()=>(await hrDb.query('SELECT estado_autorizacion_financiera FROM rrhh.liquidacion WHERE id_liquidacion=501')).rows[0].estado_autorizacion_financiera==='pendiente');
    });
    await t.test('autoriza con identidad RRHH distinta de la local y deja evidencia/eventos',async()=>{
      const antes=Number(await saldo());
      const ejecutada=await decidir(op.id_operacion,{decision:'aprobada'});
      assert.equal(ejecutada.estado,'ejecutada');assert.equal(ejecutada.autorizacion.id_autorizador,'1');
      assert.equal(ejecutada.movimiento.tipo_flujo,'egreso');
      const resultado=await req('/integracion/rrhh/liquidaciones/501/resultado');
      assert.equal(resultado.autorizador_rrhh.employeeId,'42');
      assert.equal(resultado.remuneracion.registeredAmount,'850000.50');
      assert.equal(resultado.remuneracion.paidAmount,null);
      assert.equal(Number(await saldo()),antes-850000.50);
      assert.equal((await importar(501,200)).estado,'ejecutada');
      await decidir(op.id_operacion,{decision:'aprobada'},409);
      const eventos=await req('/eventos?destinatario=rrhh');
      assert.deepEqual(eventos.eventos.filter(e=>e.datos.id_operacion===op.id_operacion).map(e=>e.tipo),['pago.solicitado','pago.ejecutado']);
      assert.ok(eventos.eventos.every(e=>e.destinatario==='rrhh'));
      await esperar(async()=>(await hrDb.query('SELECT estado_autorizacion_financiera FROM rrhh.liquidacion WHERE id_liquidacion=501')).rows[0].estado_autorizacion_financiera==='autorizada');
      const recibido=(await hrDb.query('SELECT * FROM rrhh.liquidacion WHERE id_liquidacion=501')).rows[0];
      assert.equal(recibido.id_operacion_financiera,op.id_operacion);
      assert.equal(recibido.id_movimiento_financiero,ejecutada.movimiento.id_mov_fin);
      assert.equal(recibido.monto_pagado,'850000.50');assert.ok(recibido.fecha_ejecucion_pago);
      assert.equal(recibido.estado_aprobacion,'aprobada');
    });
    await t.test('fecha futura y falta de caja revierten autorización y movimiento',async()=>{
      const futuro=await importar(503);const insuficiente=await importar(504);const antes=await saldo();
      for(const id of [futuro.id_operacion,insuficiente.id_operacion]){
        await decidir(id,{decision:'aprobada'},409);
        const r=await req('/operaciones/'+id);assert.equal(r.estado,'pendiente');assert.equal(r.autorizacion,null);assert.equal(r.movimiento,null);
      }
      assert.equal(await saldo(),antes);
    });
    await t.test('una cuenta RRHH bloqueada impide decidir; el rechazo válido no mueve caja',async()=>{
      const rechazo=await importar(505);const antes=await saldo();
      await hrDb.query("UPDATE rrhh.usuario SET estado='bloqueado' WHERE id_empleado=42");
      await decidir(rechazo.id_operacion,{decision:'rechazada',observacion:'No corresponde'},409);
      assert.equal((await req('/operaciones/'+rechazo.id_operacion)).autorizacion,null);
      await hrDb.query("UPDATE rrhh.usuario SET estado='activo' WHERE id_empleado=42");
      const r=await decidir(rechazo.id_operacion,{decision:'rechazada',observacion:'No corresponde'});
      assert.equal(r.estado,'rechazada');assert.equal(r.movimiento,null);assert.equal(await saldo(),antes);
      assert.equal((await importar(505,200)).estado,'rechazada');
      await esperar(async()=>(await hrDb.query('SELECT estado_autorizacion_financiera FROM rrhh.liquidacion WHERE id_liquidacion=505')).rows[0].estado_autorizacion_financiera==='rechazada');
      const recibido=(await hrDb.query('SELECT * FROM rrhh.liquidacion WHERE id_liquidacion=505')).rows[0];
      assert.equal(recibido.motivo_rechazo,'No corresponde');assert.equal(recibido.id_movimiento_financiero,null);
    });
    await t.test('si cambia la fuente se bloquean reimportación y aprobación',async()=>{
      const cambio=await importar(506);
      await hrDb.query('UPDATE rrhh.liquidacion SET monto_liquido=101 WHERE id_liquidacion=506');
      await importar(506,409);
      await decidir(cambio.id_operacion,{decision:'aprobada'},503);
      const r=await req('/operaciones/'+cambio.id_operacion);assert.equal(r.estado,'pendiente');assert.equal(r.movimiento,null);
    });
    await t.test('SQL protege monto íntegro, origen e integridad de la evidencia',async()=>{
      const run=async sql=>{
        await db.query('BEGIN');try{await assert.rejects(async()=>{await db.query(sql);await db.query('SET CONSTRAINTS ALL IMMEDIATE');});}
        finally{await db.query('ROLLBACK');}
      };
      await run('UPDATE finanzas.operacion_financiera SET id_remuneracion=NULL WHERE id_operacion='+op.id_operacion);
      await run('DELETE FROM finanzas.autorizacion_rrhh');
      await run("INSERT INTO finanzas.operacion_financiera(id_remuneracion,monto) SELECT id_remuneracion,1 FROM finanzas.remuneracion_rrhh LIMIT 1");
      const estado=await req('/integracion/rrhh/estado');assert.equal(estado.devolucion_resultados,'envio-automatico-configurado');
    });
    await t.test('pérdida de respuesta y reenvío conservan un solo evento receptor y ningún egreso nuevo',async()=>{
      const {randomUUID}=require('node:crypto');
      const {ConfigService}=require('@nestjs/config');
      const {RrhhClient}=require('../dist/Finanzas/v2/rrhh/rrhh.client');
      const {construirNotificacion}=require('../dist/Finanzas/v2/outbox/notificacion');
      const cliente=new RrhhClient(new ConfigService(process.env));
      const fila=(await db.query("SELECT * FROM finanzas.evento_outbox WHERE agregado_id=$1 AND tipo_evento='pago.ejecutado'",[op.id_operacion])).rows[0];
      const evento=construirNotificacion({...fila,id_evento:randomUUID()});
      const antes=await saldo();
      const originalFetch=global.fetch;
      let perdida=false;
      const mock=t.mock.method(global,'fetch',async(...args)=>{
        const respuesta=await originalFetch(...args);
        if(String(args[0]).includes('resultado-financiero')&&!perdida){perdida=true;await respuesta.json();throw new Error('Respuesta perdida después del COMMIT receptor');}
        return respuesta;
      });
      try{
        await assert.rejects(cliente.enviarResultado(evento));
        assert.equal((await cliente.enviarResultado(evento)).duplicate,true);
      }finally{mock.mock.restore();}
      assert.equal((await hrDb.query('SELECT count(*)::int n FROM rrhh.liquidacion_evento_financiero WHERE id_evento=$1',[evento.id_evento])).rows[0].n,1);
      assert.equal(await saldo(),antes);
    });
  }finally{if(hrDb!==db)await hrDb.end();await db.end();}
});
