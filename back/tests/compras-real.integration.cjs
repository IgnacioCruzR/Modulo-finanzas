const {test}=require('node:test');const assert=require('node:assert/strict');const {Client}=require('pg');
const puertoFuente=Number(process.env.COMPRAS_REAL_PUERTO_FUENTE_QA||3181);
if(process.env.FINANZAS_TEST_ISOLATED!=='1'||process.env.DB_HOST!=='db'||process.env.DB_NAME!=='erp_local'||!Number.isInteger(puertoFuente)||puertoFuente<1024||puertoFuente>65535||process.env.COMPRAS_REST_BASE_URL!==`http://host.docker.internal:${puertoFuente}`)throw new Error('Solo entorno Docker QA de Compras real.');
const base='http://127.0.0.1:3000/api/finanzas';const origen=process.env.COMPRAS_REST_BASE_URL;
const auth=require('./auth-helper.cjs').crearFetchAutenticado(base);
const db=new Client({host:'db',database:'erp_local',user:process.env.DB_USER,password:process.env.DB_PASSWORD});
async function req(path,body,status=200){const r=await auth(base+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const value=await r.json();assert.equal(r.status,status,JSON.stringify(value));return value;}
const importar=(id,status=201)=>req(`/integracion/compras/ordenes/${id}/importar`,{},status);
const resultado=id=>req(`/integracion/compras/ordenes/${id}`);
async function huella(){return (await db.query(`SELECT jsonb_build_object('cuentas',(SELECT count(*) FROM finanzas.cuenta_pagar),'operaciones',(SELECT count(*) FROM finanzas.operacion_financiera),'autorizaciones',(SELECT count(*) FROM finanzas.autorizacion_financiera),'movimientos',(SELECT count(*) FROM finanzas.movimiento_financiero),'eventos',(SELECT count(*) FROM finanzas.evento_recibido),'saldo',(SELECT saldo_actual FROM finanzas.v_saldo_caja)) AS h`)).rows[0].h;}

test('Backends reales Compras y Finanzas, redes separadas, selección e historial',async t=>{
 await db.connect();
 try{
  if(process.env.COMPRAS_REAL_FASE==='fuera-linea'){
   const r=await resultado(203),antes=await huella();
   await req('/operaciones/'+r.id_operacion+'/decision',{decision:'aprobada',metodo_pago:'transferencia'},503);
   assert.deepEqual(await huella(),antes);assert.equal((await resultado(203)).pago.estado,'pendiente');return;
  }
  if(process.env.COMPRAS_REAL_FASE==='verificar'){
   const antes=await huella();assert.equal(antes.cuentas,3);assert.equal(antes.operaciones,3);assert.equal(antes.movimientos,1);assert.equal(antes.autorizaciones,2);assert.equal(antes.saldo,9881000);
   const pagada=await importar(201,200),rechazada=await importar(202,200),pendiente=await importar(203,200);
   assert.equal(pagada.obligacion.estado,'pagada');assert.equal(pagada.pago.estado,'ejecutada');assert.equal(pagada.pago.monto_registrado,'119000.00');assert.ok(pagada.pago.id_mov_fin);
   assert.equal(rechazada.obligacion.estado,'pendiente');assert.equal(rechazada.obligacion.saldo_pendiente,'238000.00');assert.equal(rechazada.pago.estado,'rechazada');assert.equal(rechazada.pago.motivo_rechazo,'Prueba con Compras real: antecedentes pendientes');assert.equal(rechazada.pago.id_mov_fin,null);
   assert.equal(pendiente.pago.estado,'pendiente');assert.equal(pendiente.obligacion.saldo_pendiente,'119000.00');
   const sync=await req('/integracion/compras/sincronizar',{});assert.ok(sync.resultados.every(r=>r.creado===false));assert.deepEqual(await huella(),antes);
   await req('/operaciones/'+pagada.id_operacion+'/decision',{decision:'aprobada',metodo_pago:'transferencia'},409);assert.deepEqual(await huella(),antes);return;
  }
  await t.test('contrato real, clave obligatoria y separación de usuarios/servicio',async()=>{
   const ruta=origen+'/api/integracion/finanzas/ordenes';
   for(const headers of [{},{'X-Api-Key':'incorrecta'},{'X-Empleado-Id':'501'}])assert.equal((await fetch(ruta,{headers})).status,401);
   const headers={'X-Api-Key':process.env.COMPRAS_REST_API_KEY};
   const r=await fetch(ruta+'?habilitada=true',{headers});assert.equal(r.status,200);const lista=await r.json();assert.equal(lista.length,120);assert.ok(lista.every(x=>x.habilitada_pago===true&&x.estado==='COMPLETADA'));
   const detalle=await (await fetch(ruta+'/201',{headers})).json();assert.equal(detalle.id_oc,201);assert.equal(detalle.razon_social,'Proveedor ficticio de integración');assert.equal(detalle.monto_total,119000);assert.equal(detalle.fecha_emision,'2026-12-01T10:00:00-03:00');assert.equal(detalle.fecha_recepcion_real,'2026-12-05');
   for(const id of [220,999999])assert.equal((await fetch(ruta+'/'+id,{headers})).status,404);
   for(const id of [221,222,223]){const oc=await (await fetch(ruta+'/'+id,{headers})).json();assert.equal(oc.habilitada_pago,false);}
  });
  await t.test('solo tres OC seleccionadas: el histórico de 120 OC no genera deudas',async()=>{
   const estado=await req('/integracion/compras/estado');assert.equal(estado.seleccion_configurada,true);assert.deepEqual(estado.oc_permitidas,['201','202','203']);
   const lista=await req('/integracion/compras/ordenes');assert.deepEqual(lista.map(r=>r.id_oc),[201,202,203]);
   const antes=await huella();assert.equal(antes.cuentas,0);
   for(const id of [100,101,150,219,220])await importar(id,403);
   assert.deepEqual(await huella(),antes);
   assert.equal((await db.query("SELECT to_regclass('compras.compras_oc') AS tabla")).rows[0].tabla,null);
  });
  await t.test('importaciones concurrentes y sincronización real producen tres pendientes sin egresos',async()=>{
   const respuestas=await Promise.all(Array.from({length:6},()=>auth(base+'/integracion/compras/ordenes/201/importar',{method:'POST'})));
   assert.equal(respuestas.filter(r=>r.status===201).length,1);assert.equal(respuestas.filter(r=>r.status===200).length,5);
   const datos=await Promise.all(respuestas.map(r=>r.json()));assert.equal(new Set(datos.map(r=>r.id_operacion)).size,1);
   const sync=await req('/integracion/compras/sincronizar',{});assert.equal(sync.resultados.filter(r=>r.creado).length,2);
   const h=await huella();assert.equal(h.cuentas,3);assert.equal(h.operaciones,3);assert.equal(h.movimientos,0);assert.equal(h.saldo,10000000);
   assert.deepEqual((await db.query('SELECT id_oc::text FROM finanzas.cuenta_pagar ORDER BY id_oc')).rows.map(r=>r.id_oc),['201','202','203']);
  });
 }finally{await db.end();}
});
