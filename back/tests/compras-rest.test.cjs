require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { OrdenesComprasRestClient, validarOrdenCompraRest, seleccionOrdenesCompras } = require('../dist/Finanzas/v2/compras/ordenes-rest.client');
const { OrdenesComprasRestService } = require('../dist/Finanzas/v2/compras/ordenes-rest.service');
const { OutboxService } = require('../dist/Finanzas/v2/outbox/outbox.service');
const oc = {id_oc:14,folio:'OC-2026-00014',estado:'COMPLETADA',habilitada_pago:true,id_proveedor:2,rut_proveedor:'76086428-5',razon_social:'Proveedor de prueba',subtotal:100000,impuesto:19000,monto_total:119000,moneda:'CLP',fecha_emision:'2026-12-01T10:00:00-03:00',fecha_recepcion_real:'2026-12-05'};
const config = extra => ({ get:k=>({COMPRAS_REST_ENABLED:'true',COMPRAS_REST_BASE_URL:'http://compras.test:3100',COMPRAS_REST_API_KEY:'solo-qa',...extra})[k] });
const response = (data,status=200) => new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});

test('Compras REST: selección vacía no importa nada y rechaza OC fuera de alcance',async()=>{
  assert.equal(seleccionOrdenesCompras(undefined).size,0);
  assert.deepEqual([...seleccionOrdenesCompras('14, 15,14')],['14','15']);
  for(const valor of ['*','0','14,','-1','1.2','1e2','  ',14])assert.throws(()=>seleccionOrdenesCompras(valor));
  const db={query:async()=>[{existe:true}]};
  const client={listar(){throw new Error('No debe consultar Compras');}};
  const vacia=new OrdenesComprasRestService(db,client,{},config());
  await assert.rejects(()=>vacia.importar('14'),e=>e.getStatus()===503);
  await assert.rejects(()=>vacia.sincronizar(),e=>e.getStatus()===503);
  const restringida=new OrdenesComprasRestService(db,client,{},config({COMPRAS_REST_OC_PERMITIDAS:'15'}));
  await assert.rejects(()=>restringida.importar('14'),e=>e.getStatus()===403);
});

test('Compras REST: ignora OC históricas no seleccionadas sin validar sus importes o fechas',async()=>{
  const original=global.fetch;
  try{
    global.fetch=async()=>response([{...oc,id_oc:13,monto_total:119000.5,fecha_recepcion_real:null},oc]);
    assert.deepEqual(await new OrdenesComprasRestClient(config()).listar(new Set(['14'])),[oc]);
    await assert.rejects(()=>new OrdenesComprasRestClient(config()).listar(new Set(['13'])),e=>e.getStatus()===503);
    assert.deepEqual(await new OrdenesComprasRestClient(config()).listar(new Set()),[]);
  }finally{global.fetch=original;}
});

test('Compras REST: el corte usa la fecha de cierre, también en la importación individual', async () => {
  const original = global.fetch;
  const desde = '2026-12-11T12:00:00.000Z';
  const nueva = { ...oc, fecha_completada: desde };
  const historica = { ...oc, id_oc: 13, fecha_completada: '2026-12-11T11:59:59Z' };
  const sinHistorial = { ...oc, id_oc: 12, fecha_completada: null };
  const cliente = new OrdenesComprasRestClient(config());
  try {
    global.fetch = async url => {
      assert.equal(new URL(url).searchParams.get('completada_desde'), desde);
      return response([historica, sinHistorial, nueva, { ...nueva, id_oc: 15, monto_total: 99.5 }]);
    };
    assert.deepEqual(await cliente.listarIdsDesde(desde), ['14', '15']);
    global.fetch = async () => response(historica);
    await assert.rejects(() => cliente.orden('13', desde), e => e.getStatus() === 403);
    global.fetch = async () => response(oc);
    await assert.rejects(() => cliente.orden('14', desde), e => e.getStatus() === 503);
    global.fetch = async () => response(nueva);
    assert.deepEqual(await cliente.orden('14', desde), oc);
    assert.deepEqual(await cliente.orden('14'), oc);
  } finally {
    global.fetch = original;
  }
});

test('Compras REST: la sincronización dinámica omite las registradas y aísla fallos por OC', async () => {
  const desde = '2026-12-11T12:00:00.000Z';
  const db = { query: async (_sql, params) => params ? [{ id_oc: '14' }] : [{ existe: true }] };
  const client = { habilitado: true, listarIdsDesde: async corte => {
    assert.equal(corte, desde);
    return ['14', '15', '16'];
  } };
  const servicio = new OrdenesComprasRestService(db, client, {}, config({
    COMPRAS_REST_OC_COMPLETADAS_DESDE: desde, COMPRAS_REST_SYNC_ENABLED: 'true',
  }));
  servicio.importar = async id => {
    assert.notEqual(id, '14');
    if (id === '15') throw new Error('Datos incompatibles');
    return { creado: true, datos: { id_operacion: '7' } };
  };
  assert.equal((await servicio.estado()).sincronizacion_automatica, true);
  const { resultados } = await servicio.sincronizar();
  assert.deepEqual(resultados.map(({ id_oc, estado_http, creado }) => ({ id_oc, estado_http, creado })), [
    { id_oc: 15, estado_http: 500, creado: undefined },
    { id_oc: 16, estado_http: undefined, creado: true },
  ]);
});

test('Compras REST: sincroniza desde un ID con la API actual y respeta las excepciones explícitas', async t => {
  const cfg = config({ COMPRAS_REST_OC_ID_DESDE: '350', COMPRAS_REST_OC_PERMITIDAS: '348', COMPRAS_REST_SYNC_ENABLED: 'true' });
  const cliente = new OrdenesComprasRestClient(cfg);
  const procesadas = new Set(['348']);
  const db = { query: async (_sql, params) => params
    ? params[0].filter(id => procesadas.has(id)).map(id_oc => ({ id_oc })) : [{ existe: true }] };
  const servicio = new OrdenesComprasRestService(db, cliente, {}, cfg);
  const ordenes = [348, 349, 350].map(id_oc => ({ ...oc, id_oc }));
  t.mock.method(global, 'fetch', async url => {
    assert.equal(url.search, '?habilitada=true');
    return response(ordenes);
  });

  const estado = await servicio.estado();
  assert.equal(estado.oc_id_desde, 350);
  assert.equal(estado.sincronizacion_automatica, true);
  assert.deepEqual((await servicio.consultarFuente()).map(orden => orden.id_oc), [348, 350]);
  await assert.rejects(() => servicio.importar('349'), error => error.getStatus() === 403);

  servicio.importar = async id => {
    assert.equal(procesadas.has(id), false);
    procesadas.add(id);
    return { creado: true, datos: { id_operacion: id } };
  };
  assert.deepEqual((await servicio.sincronizar()).resultados.map(r => r.id_oc), [350]);
  assert.deepEqual((await servicio.sincronizar()).resultados, []);
  ordenes.push({ ...oc, id_oc: 351 });
  assert.deepEqual((await servicio.sincronizar()).resultados.map(r => r.id_oc), [351]);
});

test('Compras REST: exige contrato íntegro, enteros CLP y fechas reales',()=>{
  assert.deepEqual(validarOrdenCompraRest(oc),oc);
  for(const cambio of [{id_oc:'14'},{id_oc:0},{moneda:'USD'},{monto_total:119000.5},{monto_total:120000},{subtotal:-1},{fecha_recepcion_real:'2026-02-30'},{fecha_emision:'2026-02-30T10:00:00-03:00'},{fecha_emision:'2026-12-01'}]){
    assert.throws(()=>validarOrdenCompraRest({...oc,...cambio}),e=>e.getStatus()===503);
  }
  for(const cambio of [{estado:'CON_PROBLEMAS'},{estado:'CANCELADA'},{habilitada_pago:false}])assert.throws(()=>validarOrdenCompraRest({...oc,...cambio}),e=>e.getStatus()===409);
});

test('Compras REST: rutas, clave solo en header y sin seguir redirecciones',async()=>{
  const original=global.fetch; const llamadas=[];
  try{
    global.fetch=async(u,opts)=>{llamadas.push({url:String(u),opts});return response(String(u).endsWith('/14')?oc:[oc]);};
    const c=new OrdenesComprasRestClient(config());
    assert.deepEqual(await c.listar(),[oc]); assert.deepEqual(await c.orden('14'),oc);
    assert.equal(llamadas[0].url,'http://compras.test:3100/api/integracion/finanzas/ordenes?habilitada=true');
    assert.equal(llamadas[1].url,'http://compras.test:3100/api/integracion/finanzas/ordenes/14');
    assert.equal(llamadas[0].opts.headers['X-Api-Key'],'solo-qa');assert.equal(llamadas[0].opts.redirect,'error');
    global.fetch=async()=>response({...oc,id_oc:15});
    await assert.rejects(()=>c.orden('14'),e=>e.getStatus()===503);
  }finally{global.fetch=original;}
});

test('Compras REST: paginación completa y detección de páginas duplicadas o truncadas',async()=>{
  const original=global.fetch;
  try{
    global.fetch=async u=>response({items:[{...oc,id_oc:new URL(u).searchParams.get('page')==='2'?15:14}],total:2,page:Number(new URL(u).searchParams.get('page')||1),pageSize:1});
    assert.equal((await new OrdenesComprasRestClient(config()).listar()).length,2);
    assert.deepEqual((await new OrdenesComprasRestClient(config()).listar(new Set(['15']))).map(r=>r.id_oc),[15]);
    global.fetch=async u=>response({items:[oc],total:2,page:Number(new URL(u).searchParams.get('page')||1),pageSize:1});
    await assert.rejects(()=>new OrdenesComprasRestClient(config()).listar(),e=>e.getStatus()===503);
    global.fetch=async()=>response({items:[],total:2,page:1,pageSize:1});
    await assert.rejects(()=>new OrdenesComprasRestClient(config()).listar(),e=>e.getStatus()===503);
  }finally{global.fetch=original;}
});

test('Compras REST: configuración, credenciales, timeout y fallos no crean una referencia válida',async()=>{
  const original=global.fetch;
  try{
    global.fetch=async()=>{throw new Error('No debe consultar con configuración incompleta');};
    for(const extra of [{COMPRAS_REST_ENABLED:'false'},{COMPRAS_REST_API_KEY:''},{COMPRAS_REST_BASE_URL:'http://user:password@compras.test'},{COMPRAS_REST_TIMEOUT_MS:0}]){
      await assert.rejects(()=>new OrdenesComprasRestClient(config(extra)).orden('14'),e=>e.getStatus()===503);
    }
    for(const status of [401,403,500,302]){
      global.fetch=async()=>response({},status);
      await assert.rejects(()=>new OrdenesComprasRestClient(config()).orden('14'),e=>e.getStatus()===503);
    }
    global.fetch=async()=>response({},404);
    await assert.rejects(()=>new OrdenesComprasRestClient(config()).orden('14'),e=>e.getStatus()===404);
    global.fetch=async()=>{throw new DOMException('timeout','TimeoutError');};
    await assert.rejects(()=>new OrdenesComprasRestClient(config()).orden('14'),e=>e.getStatus()===503);
  }finally{global.fetch=original;}
});

test('Compras REST: no publica webhooks de Compras; conserva otros destinatarios',()=>{
  const cfg=config({OUTBOX_PUBLICADOR_ENABLED:'true',OUTBOX_COMPRAS_URL:'http://compras.test/receptor'});
  assert.equal(new OutboxService({},cfg,{habilitado:false}).modoPublicador,'sin-destinos');
  const mixto=config({OUTBOX_PUBLICADOR_ENABLED:'true',OUTBOX_COMPRAS_URL:'http://compras.test/receptor',OUTBOX_VENTAS_URL:'http://ventas.test/receptor',OUTBOX_SECRETO:'qa'});
  assert.equal(new OutboxService({},mixto,{habilitado:false}).modoPublicador,'activo');
});
