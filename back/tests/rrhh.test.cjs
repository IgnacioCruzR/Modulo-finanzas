require('reflect-metadata');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const { ConfigService } = require('@nestjs/config');
const { JwtService } = require('@nestjs/jwt');
const { RrhhClient: ClienteSesionRrhh } = require('../dist/auth/rrhh.client');
const {RrhhClient,validarLiquidacion}=require('../dist/Finanzas/v2/rrhh/rrhh.client');
const {prepararResultadoRrhh,ResultadoRrhhIncompatible}=require('../dist/Finanzas/v2/rrhh/resultado-rrhh');
const {OutboxService}=require('../dist/Finanzas/v2/outbox/outbox.service');
const liquidacion={id:501,employeeId:50,contractId:75,period:'2026-11',netAmount:850000.50,scheduledPaymentDate:'2026-12-10',approvalStatus:'Aprobada'};
const config=extras=>({get:key=>({RRHH_ENABLED:'true',RRHH_BASE_URL:'http://rrhh.test:3002',RRHH_ACCESS_TOKEN:'qa-token',RRHH_MODULE_API_KEY:'q'.repeat(64),RRHH_AUTORIZADORES_MAP:'{"1":42}',...extras})[key]});

test('SSO RRHH verifica HS256 e identidad y autoriza con el rol vigente', async t => {
  const jwt = new JwtService();
  const secret = 'secreto-local-de-pruebas';
  const cliente = new ClienteSesionRrhh(new ConfigService({ RRHH_API_URL: 'http://rrhh.test', JWT_SECRET: secret }));
  const identidad = { sub: 42, employeeId: 42, source: 'db', username: 'qa', roles: ['JEFE_FINANZAS'] };
  const firmar = (payload, options) => jwt.sign(payload, { secret, algorithm: 'HS256', expiresIn: '8h', ...options });
  const token = firmar(identidad);
  let account = { id: 42, employeeId: 42, username: 'qa', source: 'db', roles: ['ANALISTA_FINANZAS'] };
  const llamadas = [];
  t.mock.method(global, 'fetch', async (url, init) => {
    llamadas.push(url.pathname);
    assert.equal(init.headers.Authorization, `Bearer ${token}`);
    return Response.json(url.pathname.startsWith('/auth/') ? { moduleId: 'finanzas', allowed: true } : { account });
  });

  const invalidos = [
    firmar({ ...identidad, sub: '42' }), firmar({ ...identidad, employeeId: 43 }),
    firmar({ ...identidad, source: 'demo' }), firmar(identidad, { algorithm: 'HS384' }),
    firmar(identidad, { expiresIn: -1 }), jwt.sign(identidad, { secret, algorithm: 'HS256' }),
    firmar(identidad, { secret: 'otra-clave' }),
  ];
  for (const invalido of invalidos) {
    await assert.rejects(cliente.verificarSesion(invalido), error => error.getStatus() === 401);
  }
  assert.deepEqual(llamadas, []);

  assert.equal((await cliente.verificarSesion(token)).role, 'CAJERO');
  assert.deepEqual(llamadas, ['/auth/modules/finanzas/access', '/hr/dashboard']);
  account = { ...account, roles: ['JEFE_FINANZAS'] };
  assert.equal((await cliente.verificarSesion(token)).role, 'ADMIN');
  account = { ...account, id: 43, employeeId: 43 };
  await assert.rejects(cliente.verificarSesion(token), error => error.getStatus() === 401);
});

test('RRHH: valida el contrato real, decimales y fechas sin aceptar datos pendientes',()=>{
  assert.deepEqual(validarLiquidacion(liquidacion),liquidacion);
  for(const cambio of [{approvalStatus:'Pendiente'},{id:'501'},{employeeId:0},{netAmount:1.001},{netAmount:NaN},{period:'2026-13'},{scheduledPaymentDate:'2026-02-30'}]){
    assert.throws(()=>validarLiquidacion({...liquidacion,...cambio}),e=>e.getStatus()===503);
  }
});
test('RRHH: Bearer para liquidaciones y clave de módulo para rol; no envía credenciales a redirects',async t=>{
  const cliente=new RrhhClient(config());
  const calls=[];
  t.mock.method(global,'fetch',async(url,init)=>{
    calls.push({url:String(url),init});assert.equal(init.redirect,'error');
    if(url.pathname==='/hr/liquidaciones')return Response.json([liquidacion]);
    return Response.json({moduleId:'finanzas',employeeId:42,requiredRole:'JEFE_FINANZAS',allowed:true,reason:'ELIGIBLE'});
  });
  assert.deepEqual(await cliente.liquidaciones(),[liquidacion]);
  assert.equal(calls[0].init.headers.Authorization,'Bearer qa-token');
  assert.equal(await cliente.validarAutorizador(1),42);
  assert.equal(calls[1].init.headers['X-Caller-Module'],'finanzas');
  assert.equal(calls[1].init.headers.Authorization,undefined);
  assert.ok(calls[1].url.includes('/employees/42/eligibility?requiredRole=JEFE_FINANZAS'));
});
test('RRHH: sin mapa explícito, clave, o configuración no intenta la conexión',async t=>{
  t.mock.method(global,'fetch',()=>assert.fail('No debe consultar sin configurar'));
  for(const extras of [{RRHH_AUTORIZADORES_MAP:'{}'},{RRHH_AUTORIZADORES_MAP:'invalido'},{RRHH_MODULE_API_KEY:'corta'}]){
    await assert.rejects(new RrhhClient(config(extras)).validarAutorizador(1),e=>e.getStatus()===503);
  }
  await assert.rejects(new RrhhClient(config({RRHH_ENABLED:'false'})).liquidaciones(),e=>e.getStatus()===503);
});
test('RRHH: falla cerrado ante respuesta errónea, suplantación de identidad o rol no permitido',async t=>{
  const cliente=new RrhhClient(config());
  const fetch=t.mock.method(global,'fetch',async()=>Response.json({moduleId:'finanzas',employeeId:99,requiredRole:'JEFE_FINANZAS',allowed:true,reason:'ELIGIBLE'}));
  await assert.rejects(cliente.validarAutorizador(1),e=>e.getStatus()===503);
  fetch.mock.mockImplementation(async()=>Response.json({moduleId:'finanzas',employeeId:42,requiredRole:'JEFE_FINANZAS',allowed:false,reason:'ROLE_NOT_ASSIGNED'}));
  await assert.rejects(cliente.validarAutorizador(1),e=>e.getStatus()===409);
  fetch.mock.mockImplementation(async()=>Response.json({error:'no autorizado'},{status:401}));
  await assert.rejects(cliente.liquidaciones(),e=>e.getStatus()===503);
  fetch.mock.mockImplementation(async()=>{throw new Error('Sin conexión');});
  await assert.rejects(cliente.liquidaciones(),e=>e.getStatus()===503);
});
const eventoResultado=(estado='ejecutada')=>({id_evento:'6f1d2c9a-3b7e-4c11-9a0e-5d2f8b7c4e21',
  destinatario:'rrhh',tipo:estado==='ejecutada'?'pago.ejecutado':estado==='rechazada'?'pago.rechazado':'pago.solicitado',
  agregado:{tipo:'operacion_financiera',id:'34'},
  datos:{id_operacion:'34',origen:'remuneracion',estado,monto:'850000.50',moneda:'CLP',referencias:{id_liquidacion:'501'},
    fecha_ejecucion:estado==='ejecutada'?'2026-12-10T01:30:00Z':null,
    movimiento:estado==='ejecutada'?{id_mov_fin:'27',tipo_flujo:'egreso'}:null,
    autorizacion:estado==='rechazada'?{observacion:'No corresponde'}:null}});
test('resultado RRHH: formato exacto, estados, monto y fecha en calendario chileno',()=>{
  const e=eventoResultado();
  assert.deepEqual(prepararResultadoRrhh(e),{eventId:e.id_evento,payrollId:501,financialOperationId:'34',status:'autorizada',
    paidAmount:850000.50,executionDate:'2026-12-09',financialMovementId:'27'});
  assert.deepEqual(prepararResultadoRrhh(eventoResultado('pendiente')),{eventId:e.id_evento,payrollId:501,financialOperationId:'34',status:'pendiente'});
  assert.deepEqual(prepararResultadoRrhh(eventoResultado('rechazada')),{eventId:e.id_evento,payrollId:501,financialOperationId:'34',status:'rechazada',rejectionReason:'No corresponde'});
  const mala=eventoResultado('rechazada');mala.datos.autorizacion.observacion='x'.repeat(256);
  assert.throws(()=>prepararResultadoRrhh(mala),ResultadoRrhhIncompatible);
});
test('resultado RRHH: rechaza moneda, operación o movimiento inconsistentes',()=>{
  const e=eventoResultado();
  for(const cambio of [{moneda:'USD'},{id_operacion:'35'},{movimiento:{id_mov_fin:'27',tipo_flujo:'ingreso'}}]){
    assert.throws(()=>prepararResultadoRrhh({...e,datos:{...e.datos,...cambio}}),ResultadoRrhhIncompatible);
  }
});
test('resultado RRHH: usa el ID real en la ruta y autentica con JWT de RRHH',async t=>{
  const e=eventoResultado();
  t.mock.method(global,'fetch',async(url,init)=>{
    assert.equal(url.pathname,'/hr/liquidaciones/501/resultado-financiero');
    assert.equal(init.headers.get('Authorization'),'Bearer qa-token');
    assert.equal(JSON.parse(init.body).eventId,e.id_evento);
    assert.equal(init.headers.get('Idempotency-Key'),e.id_evento);
    return Response.json({duplicate:false,payroll:{id:501,financialOperationId:'34',financialAuthorizationStatus:'autorizada',
      paidAmount:850000.50,paymentExecutionDate:'2026-12-09',financialMovementId:'27'}},{status:201});
  });
  assert.deepEqual(await new RrhhClient(config()).enviarResultado(e),{duplicate:false});
});
test('resultado RRHH: renueva un JWT vencido sin cambiar el evento y verifica la confirmación',async t=>{
  const cliente=new RrhhClient(config({RRHH_ACCESS_TOKEN:undefined,RRHH_USERNAME:'cuenta-qa',RRHH_PASSWORD:'clave-qa'}));
  let logins=0;let envios=0;
  const mock=t.mock.method(global,'fetch',async(url,init)=>{
    if(url.pathname==='/auth/login'){logins++;return Response.json({accessToken:'token-'+logins});}
    envios++;assert.equal(JSON.parse(init.body).eventId,eventoResultado().id_evento);
    if(envios===1)return Response.json({message:'Expired'},{status:401});
    assert.equal(init.headers.get('Authorization'),'Bearer token-2');
    return Response.json({duplicate:false,payroll:{id:501,financialOperationId:'34',financialAuthorizationStatus:'autorizada',
      paidAmount:850000.50,paymentExecutionDate:'2026-12-09',financialMovementId:'27'}});
  });
  await cliente.enviarResultado(eventoResultado());assert.equal(logins,2);assert.equal(envios,2);
  mock.mock.mockImplementation(async()=>Response.json({duplicate:false,payroll:{id:999}}));
  await assert.rejects(cliente.enviarResultado(eventoResultado()),ResultadoRrhhIncompatible);
});
test('publicador: JWT basta para el receptor nativo; los otros webhooks conservan la firma obligatoria fuera de local',()=>{
  const cfg=config({APP_ENV:'production',RRHH_RESULTADOS_ENABLED:'true',OUTBOX_PUBLICADOR_ENABLED:'true'});
  assert.equal(new OutboxService({},cfg,new RrhhClient(cfg)).modoPublicador,'activo');
  const mixto=config({APP_ENV:'production',RRHH_RESULTADOS_ENABLED:'true',OUTBOX_PUBLICADOR_ENABLED:'true',OUTBOX_COMPRAS_URL:'https://compras.test/eventos'});
  assert.equal(new OutboxService({},mixto,new RrhhClient(mixto)).modoPublicador,'falta-secreto');
});
