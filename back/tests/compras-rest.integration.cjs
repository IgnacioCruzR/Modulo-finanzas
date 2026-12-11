require('reflect-metadata');
const {test}=require('node:test');const assert=require('node:assert/strict');const {Client}=require('pg');
if(process.env.FINANZAS_TEST_ISOLATED!=='1'||process.env.DB_HOST!=='db'||process.env.DB_NAME!=='erp_local'||process.env.COMPRAS_REST_BASE_URL!=='http://compras:3100')throw new Error('Solo PostgreSQL y Compras simuladas aislados.');
const base='http://127.0.0.1:3000/api/finanzas';
const auth=require('./auth-helper.cjs').crearFetchAutenticado(base);
const db=new Client({host:'db',database:'erp_local',user:process.env.DB_USER,password:process.env.DB_PASSWORD});
async function req(path,body,status=200){const r=await auth(base+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const value=await r.json();assert.equal(r.status,status,JSON.stringify(value));return value;}
const importar=(id,status=201)=>req(`/integracion/compras/ordenes/${id}/importar`,{},status);
const resultado=id=>req(`/integracion/compras/ordenes/${id}`);
const decidir=(id,decision='aprobada',status=200)=>req(`/operaciones/${id}/decision`,decision==='aprobada'?{decision,metodo_pago:'transferencia'}:{decision,observacion:'Documentación pendiente de revisar'},status);
const control=body=>fetch('http://compras:3100/__qa',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(r=>{assert.equal(r.status,200);});
async function huella(){return (await db.query(`SELECT jsonb_build_object('cuentas',(SELECT count(*) FROM finanzas.cuenta_pagar),'importaciones',(SELECT count(*) FROM finanzas.orden_compra_importada),'operaciones',(SELECT count(*) FROM finanzas.operacion_financiera),'autorizaciones',(SELECT count(*) FROM finanzas.autorizacion_financiera),'movimientos',(SELECT count(*) FROM finanzas.movimiento_financiero),'procesos',(SELECT count(*) FROM finanzas.procesamiento_externo),'eventos',(SELECT count(*) FROM finanzas.evento_recibido),'outbox',(SELECT count(*) FROM finanzas.evento_outbox),'saldo',(SELECT saldo_actual FROM finanzas.v_saldo_caja)) AS h`)).rows[0].h;}
async function sqlRechazado(sql){await assert.rejects(()=>db.query(sql));}

test('Compras REST: ciclo financiero, atomicidad, concurrencia e historial',async t=>{
 await db.connect();
 try{
  if(process.env.COMPRAS_REST_TRAS_REINICIO==='1'){
   const antes=await huella();const r=await importar(14,200);assert.equal(r.pago.estado,'ejecutada');
   const rechazo=await importar(15,200);assert.equal(rechazo.pago.estado,'rechazada');assert.deepEqual(await huella(),antes);return;
  }
  await t.test('consulta protegida y cajero sin acceso a la integración',async()=>{
   assert.equal((await fetch(base+'/integracion/compras/ordenes/14')).status,401);
   const login=await fetch('http://127.0.0.1:3000/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'cajero',password:'Cajero123!'})});
   const {access_token}=await login.json();assert.ok(access_token);
   assert.equal((await fetch(base+'/integracion/compras/ordenes/14',{headers:{Authorization:'Bearer '+access_token}})).status,403);
   await req('/integracion/compras/ordenes/14',undefined,404);
   await importar(100,403);
  });
  await t.test('seis importaciones concurrentes crean una deuda y una operación pendiente, sin factura ni egreso',async()=>{
   const antes=await huella();
   const respuestas=await Promise.all(Array.from({length:6},()=>auth(base+'/integracion/compras/ordenes/14/importar',{method:'POST'})));
   assert.equal(respuestas.filter(r=>r.status===201).length,1);assert.equal(respuestas.filter(r=>r.status===200).length,5);
   const datos=await Promise.all(respuestas.map(r=>r.json()));assert.equal(new Set(datos.map(r=>r.id_operacion)).size,1);
   const despues=await huella();assert.equal(despues.cuentas-antes.cuentas,1);assert.equal(despues.operaciones-antes.operaciones,1);assert.equal(despues.movimientos,antes.movimientos);assert.equal(despues.saldo,antes.saldo);
   assert.equal((await db.query('SELECT count(*)::int n FROM finanzas.factura_proveedor')).rows[0].n,0);
  });
  await t.test('no admite pagos parciales ni otra operación mientras la anterior está pendiente',async()=>{
   const r=await resultado(14);const antes=await huella();
   await req('/operaciones',{id_cxp:Number(r.id_cxp),monto:1,metodo_pago:'efectivo'},409);
   const duplicadas=await Promise.all(Array.from({length:5},()=>auth(base+'/operaciones',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id_cxp:Number(r.id_cxp),monto:119000})})));
   assert.ok(duplicadas.every(r=>r.status===409));assert.deepEqual(await huella(),antes);
   await sqlRechazado(`INSERT INTO finanzas.operacion_financiera(id_cxp,monto) VALUES(${r.id_cxp},1)`);
  });
  await t.test('clave exclusiva de Compras consulta el resultado y no habilita escrituras',async()=>{
   const ruta=base+'/integracion/compras/ordenes/14';
   const clave=process.env.COMPRAS_RESULTADOS_API_KEY;
   const claveEventos=process.env.ERP_API_KEY_COMPRAS;
   const claveEcommerce=process.env.ERP_API_KEY_ECOMMERCE;
   assert.ok(clave && claveEventos && claveEcommerce);
   const antes=await huella();
   const lectura=await fetch(ruta,{headers:{'X-Api-Key':clave}});
   assert.equal(lectura.status,200);
   const datos=await lectura.json();
   assert.deepEqual(datos,await resultado(14));
   assert.equal((await fetch(base+'/integracion/compras/ordenes/999999',{headers:{'X-Api-Key':clave}})).status,404);
   const incorrecta={'X-Api-Key':'a'.repeat(64)};
   assert.equal((await fetch(ruta,{headers:incorrecta})).status,401);
   assert.equal((await auth(ruta,{headers:incorrecta})).status,401);
   for(const otra of [claveEventos,claveEcommerce]){
    const headers={'X-Api-Key':otra,'X-Servicio-Id':'compras'};
    assert.equal((await fetch(ruta,{headers})).status,403);
   }
   assert.equal((await fetch(ruta,{headers:{'X-Servicio-Id':'compras'}})).status,401);
   const headers={'X-Api-Key':clave,'Content-Type':'application/json'};
   assert.equal((await fetch(base+'/integracion/compras/estado',{headers})).status,401);
   for(const [path,body,status] of [
    ['/integracion/compras/ordenes/15/importar',{},401],
    ['/integracion/compras/sincronizar',{},401],
    ['/operaciones',{id_cxp:Number(datos.id_cxp),monto:119000},401],
    [`/operaciones/${datos.id_operacion}/decision`,{decision:'aprobada',metodo_pago:'transferencia'},401],
    ['/integracion/eventos',{},403],
   ]){
    assert.equal((await fetch(base+path,{method:'POST',headers,body:JSON.stringify(body)})).status,status);
   }
   assert.deepEqual(await huella(),antes);
  });
  await t.test('aprobar paga el total una sola vez y permite consultar el resultado actual',async()=>{
   const r=await resultado(14);const saldo=(await huella()).saldo;await decidir(r.id_operacion);
   const pagada=await resultado(14);assert.equal(pagada.obligacion.estado,'pagada');assert.equal(pagada.obligacion.saldo_pendiente,'0.00');
   assert.equal(pagada.pago.estado,'ejecutada');assert.equal(pagada.pago.monto_registrado,'119000.00');assert.ok(pagada.pago.id_mov_fin);assert.ok(pagada.pago.fecha_ejecucion);
   assert.equal(Number(saldo)-Number((await huella()).saldo),119000);
   const antes=await huella();await decidir(r.id_operacion,'aprobada',409);await importar(14,200);assert.deepEqual(await huella(),antes);
  });
  await t.test('rechazar conserva la deuda pendiente y sincronizar no reabre la solicitud',async()=>{
   const r=await importar(15);const antes=await huella();await decidir(r.id_operacion,'rechazada');
   const rechazado=await resultado(15);assert.equal(rechazado.obligacion.estado,'pendiente');assert.equal(rechazado.obligacion.saldo_pendiente,'119000.00');assert.equal(rechazado.pago.estado,'rechazada');assert.equal(rechazado.pago.motivo_rechazo,'Documentación pendiente de revisar');assert.equal(rechazado.pago.id_mov_fin,null);
   assert.equal((await huella()).saldo,antes.saldo);
   const tras=await huella();const sync=await req('/integracion/compras/sincronizar',{});assert.ok(sync.resultados.every(x=>x.creado===false));assert.deepEqual(await huella(),tras);
  });
  await t.test('el formulario ofrece reintentos y conserva las cuentas históricas solo con su adaptador configurado', async () => {
   const ruta = '/cuentas-pagar/disponibles-para-solicitud';
   const disponibles = await req(ruta);
   assert.deepEqual(disponibles.map(c => [c.id_oc, c.pago_total_requerido]), [['15', true], ['7001', false]]);
   const { FinanzasV2Service } = require('../dist/Finanzas/v2/finanzas-v2.service');
   const consultas = { query: async (sql, params) => (await db.query(sql, params)).rows };
   const historicoPendiente = { tieneAdaptador: () => false };
   const comprasRest = { habilitada: true, disponible: async () => true, validarCuentaImportada: async () => false };
   const finanzas = new FinanzasV2Service(consultas, historicoPendiente, undefined, undefined, comprasRest);
   assert.deepEqual((await finanzas.listarCuentasParaSolicitud()).map(c => c.id_oc), ['15']);
   const anterior = (await req('/cuentas-pagar?orden_compra=7001'))[0];
   assert.equal(anterior.id_oc, '7001');
   await assert.rejects(() => finanzas.crearOperacion({ id_cxp: Number(anterior.id_cxp), monto: 100 }),
    error => error.getStatus() === 503 && error.message.includes('OC #7001 requiere conciliación'));
  });
  await t.test('revalida OC: cancelada, modificada y servidor caído bloquean pago sin efectos',async()=>{
   const c=await importar(16),m=await importar(17),f=await importar(21);
   const antes=await huella();
   await control({id:16,cambios:{estado:'CANCELADA',habilitada_pago:false}});await decidir(c.id_operacion,'aprobada',409);
   await control({id:17,cambios:{impuesto:20000,monto_total:120000}});await decidir(m.id_operacion,'aprobada',409);await importar(17,409);
   await control({fallo:503});await decidir(f.id_operacion,'aprobada',503);await importar(19,503);await control({fallo:0});
   assert.deepEqual(await huella(),antes);
   await control({id:16,cambios:{estado:'COMPLETADA',habilitada_pago:true}});await control({id:17,cambios:{impuesto:19000,monto_total:119000}});
  });
  await t.test('caja insuficiente revierte autorización y movimiento',async()=>{
   const r=await importar(18);const antes=await huella();await decidir(r.id_operacion,'aprobada',409);assert.deepEqual(await huella(),antes);
   assert.equal((await resultado(18)).pago.estado,'pendiente');
  });
  await t.test('fallo durante persistencia revierte cuenta, operación, outbox e idempotencia; el reintento recupera',async()=>{
   const antes=await huella();
   await db.query(`CREATE FUNCTION finanzas.fallo_qa_oc() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.contenido->>'id_oc'='22' THEN RAISE EXCEPTION 'Fallo QA antes del COMMIT'; END IF; RETURN NEW; END $$; CREATE TRIGGER fallo_qa_oc BEFORE INSERT ON finanzas.procesamiento_externo FOR EACH ROW EXECUTE FUNCTION finanzas.fallo_qa_oc()`);
   try{await importar(22,409);assert.deepEqual(await huella(),antes);}finally{await db.query('DROP TRIGGER fallo_qa_oc ON finanzas.procesamiento_externo; DROP FUNCTION finanzas.fallo_qa_oc()');}
   assert.equal((await importar(22)).pago.estado,'pendiente');
  });
  await t.test('obligaciones anteriores no se adoptan ni sobrescriben, y los snapshots no se editan',async()=>{
   await db.query('INSERT INTO finanzas.cuenta_pagar(id_oc,monto_total,saldo_pendiente) VALUES(99,119000,119000)');
   const antes=await huella();await importar(99,409);assert.deepEqual(await huella(),antes);
   await sqlRechazado("UPDATE finanzas.orden_compra_importada SET fuente=fuente||'{\"monto_total\":1}'::jsonb WHERE id_oc=14");
   await sqlRechazado('DELETE FROM finanzas.orden_compra_importada WHERE id_oc=14');
   await sqlRechazado('UPDATE finanzas.operacion_financiera SET monto=1 WHERE id_operacion='+(await resultado(14)).id_operacion);
  });
  await t.test('nuevo intento manual conserva rechazo anterior y las consultas externas usan solo GET y clave correcta',async()=>{
   const anterior=await importar(20);await decidir(anterior.id_operacion,'rechazada');
   const nueva=await req('/operaciones',{id_cxp:Number(anterior.id_cxp),monto:119000,metodo_pago:'transferencia'},201);
   assert.notEqual(nueva.id_operacion,anterior.id_operacion);await decidir(nueva.id_operacion);
   assert.equal((await resultado(20)).pago.estado,'ejecutada');
   assert.equal((await req('/operaciones/'+anterior.id_operacion)).estado,'rechazada');
   const llamadas=await (await fetch('http://compras:3100/__qa')).json();assert.ok(llamadas.llamadas.length>0);assert.ok(llamadas.llamadas.every(x=>x.metodo==='GET'&&x.clave_valida));
   assert.ok(!llamadas.llamadas.some(x=>x.ruta.includes('qa-compras-solo-local')));
  });
 }finally{await db.end();}
});
