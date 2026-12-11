require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { Module, ValidationPipe } = require('@nestjs/common');
const { ConfigService } = require('@nestjs/config');
const { APP_GUARD, NestFactory } = require('@nestjs/core');
const { JwtService } = require('@nestjs/jwt');
const { PassportModule } = require('@nestjs/passport');
const { DataSource } = require('typeorm');
const { JwtAuthGuard } = require('../dist/auth/jwt-auth.guard');
const { JwtStrategy } = require('../dist/auth/jwt.strategy');
const { RolesGuard } = require('../dist/auth/roles.guard');
const { FinanzasV2Module } = require('../dist/Finanzas/v2/finanzas-v2.module');
const { SeguimientosCrmService } = require('../dist/Finanzas/v2/crm/crm.service');
const { PROCESADOR_EVENTOS_ERP } = require('../dist/Finanzas/v2/eventos/eventos-receptor.port');

const ruta = '/api/finanzas/integracion/eventos';
const rutaCrm = '/api/finanzas/integracion/crm/seguimientos';
const evento = () => ({
  id_evento: '6f1d2c9a-3b7e-4c11-9a0e-5d2f8b7c4e21', tipo: 'cobro.confirmado', version: 1,
  fecha: '2026-12-01T10:00:05-03:00', fuente: 'ecommerce',
  datos: {
    id_venta: 3001, id_pedido: 9001, id_cliente: 55, id_pago: 'PAY-2026-0001', monto_total: 45990,
    metodo_pago: 'transferencia', estado_pago: 'pagada',
    fecha_confirmacion: '2026-12-01T09:58:00-03:00', referencia_transaccion: 'TRX-ABC123',
  },
});

const eventoCrm = () => ({
  id: randomUUID(), source: 'crm', type: 'seguimiento.creado', version: '1.0', occurredAt: '2026-12-01T13:00:00Z',
  payload: { idSeguimientoCrm: 17, idInteraccion: 18, idCliente: 1, idEmpleado: 1,
    fechaProgramada: '2026-12-02', accionRequerida: 'Coordinar con Finanzas', estado: 'pendiente' },
});
const clavePrueba = () => randomBytes(32).toString('hex');

async function iniciar(t, procesador, { configuracion, crm } = {}) {
  const config = { APP_ENV: 'test', DB_NAME: 'erp_local', DB_HOST: '127.0.0.1', MOCK_AUTH_ENABLED: 'true', JWT_SECRET: clavePrueba(),
    ...configuracion };
  const jwt = new JwtService({ secret: config.JWT_SECRET });
  const token = role => jwt.sign({ sub: 1, username: 'qa', role }, { expiresIn: '5m' });
  const db = {
    entityMetadatas: [], options: { type: 'postgres' }, getRepository: () => ({}),
    query: t.mock.fn(async () => []),
    transaction: t.mock.fn(() => assert.fail('La prueba HTTP no debe abrir transacciones financieras.')),
  };
  const providers = [
    { provide: ConfigService, useValue: { get: key => config[key] } },
    { provide: DataSource, useValue: db },
  ];
  if (procesador) providers.push({ provide: PROCESADOR_EVENTOS_ERP, useValue: procesador });
  if (crm) providers.push({ provide: SeguimientosCrmService, useValue: crm });
  class DependenciasPrueba {}
  class ReceptorAislado {}
  class ModuloPrueba {}
  Module({
    imports: Reflect.getMetadata('imports', FinanzasV2Module),
    controllers: Reflect.getMetadata('controllers', FinanzasV2Module),
    providers: Reflect.getMetadata('providers', FinanzasV2Module)
      .filter(p => p.provide !== PROCESADOR_EVENTOS_ERP && (!crm || p !== SeguimientosCrmService)),
  })(ReceptorAislado);
  Module({
    imports: [PassportModule.register({ defaultStrategy: 'jwt' }),
      { module: DependenciasPrueba, global: true, providers, exports: providers.map(p => p.provide) }, ReceptorAislado],
    providers: [JwtStrategy, JwtAuthGuard, RolesGuard,
      { provide: APP_GUARD, useExisting: JwtAuthGuard }, { provide: APP_GUARD, useExisting: RolesGuard }],
  })(ModuloPrueba);
  const app = await NestFactory.create(ModuloPrueba, { logger: false, abortOnError: false });
  t.after(() => app.close());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  return {
    config, db,
    get: (path, { usuario = 'ADMIN', headers } = {}) => fetch(base + path, { headers: { ...credencial(usuario), ...headers } }),
    post: (body, { path = ruta, tipo = 'application/json', usuario = 'ADMIN', headers } = {}) => fetch(base + path, {
      method: 'POST', headers: { 'Content-Type': tipo, ...credencial(usuario), ...headers }, body,
    }),
  };
  function credencial(usuario) {
    return usuario ? { Authorization: `Bearer ${token(usuario)}` } : {};
  }
}

async function comprobarError(response, statusCode, codigo) {
  assert.equal(response.status, statusCode);
  const body = await response.json();
  assert.equal(body.statusCode, statusCode);
  assert.equal(body.codigo, codigo);
  assert.equal(typeof body.message, 'string');
}

function comprobarSinEfectos(db, procesar) {
  assert.equal(db.query.mock.callCount(), 0);
  assert.equal(db.transaction.mock.callCount(), 0);
  if (procesar) assert.equal(procesar.mock.callCount(), 0);
}

test('el receptor entrega el sobre válido a un procesador simulado con contexto local', async t => {
  const procesar = t.mock.fn(async () => ({ creado: true, resultado: { estado: 'simulado' } }));
  const { post, db } = await iniciar(t, { procesar });
  const e = evento();
  const response = await post(JSON.stringify(e), {
    tipo: 'application/json; charset=UTF-8', headers: { 'X-Servicio-Id': 'identidad-declarada' },
  });
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { id_evento: e.id_evento, resultado: { estado: 'simulado' } });
  assert.equal(procesar.mock.callCount(), 1);
  const [entrada, emisor] = procesar.mock.calls[0].arguments;
  assert.deepEqual({ ...entrada }, e);
  assert.deepEqual(emisor, { modo: 'local' });
  comprobarSinEfectos(db);
});

test('el receptor devuelve 200 si el procesador simulado informa un resultado existente', async t => {
  const { post } = await iniciar(t, { procesar: async () => ({ creado: false, resultado: { estado: 'existente' } }) });
  const e = evento();
  const response = await post(JSON.stringify(e));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id_evento: e.id_evento, resultado: { estado: 'existente' } });
});

test('los cuerpos vacíos, malformados o de otro medio se rechazan con código estable', async t => {
  const procesar = t.mock.fn();
  const { post, db } = await iniciar(t, { procesar });
  for (const body of [undefined, '', '{"dato":', '{}', '[]', 'null', '42']) {
    await comprobarError(await post(body), 400, 'FORMATO_INVALIDO');
  }
  await comprobarError(await post(JSON.stringify(evento()), { tipo: 'text/plain' }), 415, 'TIPO_CONTENIDO_NO_SOPORTADO');
  await comprobarError(await post('{}', { tipo: 'application/json; charset=windows-1252' }), 415, 'TIPO_CONTENIDO_NO_SOPORTADO');
  await comprobarError(await post(JSON.stringify({ ...evento(), datos: { texto: 'x'.repeat(110_000) } })), 413, 'CUERPO_DEMASIADO_GRANDE');
  comprobarSinEfectos(db, procesar);
});

test('los campos obligatorios, desconocidos e incompatibles se validan antes de delegar', async t => {
  const procesar = t.mock.fn();
  const { post, db } = await iniciar(t, { procesar });
  for (const campo of Object.keys(evento())) {
    const e = evento();
    delete e[campo];
    await comprobarError(await post(JSON.stringify(e)), 400, 'FORMATO_INVALIDO');
  }
  for (const cambio of [
    { id_autorizador: 1 }, { ['__proto__']: {} }, { constructor: 'extra' }, { id_evento: 'invalido' },
    { tipo: false }, { fuente: '' }, { fecha: '2026-12-01T10:00:05' }, { fecha: '2026-02-30T10:00:05Z' },
    { version: '1' }, { version: 0 }, { version: 1.5 }, { datos: null }, { datos: [] }, { datos: 'texto' },
  ]) {
    await comprobarError(await post(JSON.stringify({ ...evento(), ...cambio })), 400, 'FORMATO_INVALIDO');
  }
  comprobarSinEfectos(db, procesar);
});

test('las combinaciones ausentes del catálogo de entrada se rechazan', async t => {
  const procesar = t.mock.fn();
  const { post, db } = await iniciar(t, { procesar });
  for (const cambio of [{ fuente: 'compras' }, { version: 2 }, { fuente: 'finanzas', tipo: 'pago.solicitado' }]) {
    await comprobarError(await post(JSON.stringify({ ...evento(), ...cambio })), 400, 'EVENTO_NO_SOPORTADO');
  }
  comprobarSinEfectos(db, procesar);
});

test('sin procesador, las entradas catalogadas reciben 503 sin efectos financieros', async t => {
  const { post, db } = await iniciar(t);
  for (const [fuente, tipo] of [
    ['ecommerce', 'cobro.confirmado'], ['compras', 'factura.validada'],
    ['compras', 'pago.solicitado'], ['postventa', 'reembolso.solicitado'],
  ]) {
    await comprobarError(await post(JSON.stringify({ ...evento(), fuente, tipo })), 503, 'PROCESADOR_NO_DISPONIBLE');
  }
  comprobarSinEfectos(db);
});

test('el guard bloquea la ruta fuera del entorno autorizado aunque exista un procesador', async t => {
  const procesar = t.mock.fn();
  const { config, post, db } = await iniciar(t, { procesar });
  const local = { ...config };
  for (const cambio of [
    { APP_ENV: 'production' }, { MOCK_AUTH_ENABLED: 'false' },
    { DB_HOST: 'base-externa.example' }, { DB_NAME: 'otra_base' },
  ]) {
    Object.assign(config, local, cambio);
    await comprobarError(await post(JSON.stringify(evento())), 403, 'NO_AUTORIZADO');
  }
  comprobarSinEfectos(db, procesar);
});

test('CRM reutiliza el bloqueo local y nunca usa los encabezados como identidad', async t => {
  const { config, post, db } = await iniciar(t);
  const local = { ...config };
  for (const cambio of [
    { APP_ENV: 'production' }, { MOCK_AUTH_ENABLED: 'false' },
    { DB_HOST: 'base-externa.example' }, { DB_NAME: 'otra_base' },
  ]) {
    Object.assign(config, local, cambio);
    await comprobarError(await post('{}', { path: rutaCrm, headers: { 'X-Servicio-Id': 'crm' } }), 403, 'NO_AUTORIZADO');
  }
  Object.assign(config, local);
  await comprobarError(await post('{', { path: rutaCrm }), 400, 'FORMATO_INVALIDO');
  comprobarSinEfectos(db);
});

test('cada clave autentica su módulo en el receptor asignado con el modo simulado desactivado', async t => {
  const claveErp = clavePrueba();
  const claveCrm = clavePrueba();
  const claveCompras = clavePrueba();
  const clavePostventa = clavePrueba();
  const procesar = t.mock.fn(async () => ({ creado: true, resultado: {} }));
  const recibir = t.mock.fn(async () => ({ creado: true, datos: {} }));
  const { post, db } = await iniciar(t, { procesar }, { crm: { recibir }, configuracion: {
    MOCK_AUTH_ENABLED: 'false', ERP_API_KEY_ECOMMERCE: claveErp, ERP_API_KEY_CRM: claveCrm,
    ERP_API_KEY_COMPRAS: claveCompras, ERP_API_KEY_POSTVENTA: clavePostventa,
  } });
  const emisor = { usuario: null, headers: { 'X-Api-Key': claveErp, 'X-Servicio-Id': 'compras' } };
  assert.equal((await post(JSON.stringify(evento()), emisor)).status, 201);
  assert.deepEqual(procesar.mock.calls[0].arguments[1], {
    modo: 'servicio', id_servicio: 'ecommerce', permisos: [{ fuente: 'ecommerce', tipo: 'cobro.confirmado', version: 1 }],
  });
  assert.equal((await post(JSON.stringify(eventoCrm()), { path: rutaCrm, usuario: null, headers: { 'X-Api-Key': claveCrm } })).status, 201);
  assert.equal(recibir.mock.calls[0].arguments[0].fuente, 'crm');
  assert.equal(recibir.mock.calls[0].arguments[0].version, 1);
  for (const [fuente, tipo, clave] of [
    ['compras', 'factura.validada', claveCompras], ['compras', 'pago.solicitado', claveCompras],
    ['postventa', 'reembolso.solicitado', clavePostventa],
  ]) {
    const respuesta = await post(JSON.stringify({ ...evento(), fuente, tipo }), { usuario: null, headers: { 'X-Api-Key': clave } });
    assert.equal(respuesta.status, 201);
    assert.equal(procesar.mock.calls.at(-1).arguments[1].id_servicio, fuente);
  }
  comprobarSinEfectos(db);
});

test('las claves rechazan suplantación de fuente, otro canal y eventos fuera de su permiso', async t => {
  const claveErp = clavePrueba();
  const claveCrm = clavePrueba();
  const procesar = t.mock.fn();
  const recibir = t.mock.fn();
  const { post, db } = await iniciar(t, { procesar }, { crm: { recibir }, configuracion: {
    ERP_API_KEY_ECOMMERCE: claveErp, ERP_API_KEY_CRM: claveCrm,
  } });
  const opcionesErp = { usuario: null, headers: { 'X-Api-Key': claveErp } };
  await comprobarError(await post(JSON.stringify({ ...evento(), fuente: 'postventa' }), opcionesErp), 403, 'FUENTE_NO_AUTORIZADA');
  await comprobarError(await post(JSON.stringify({ ...evento(), tipo: 'pago.ejecutado' }), opcionesErp), 403, 'EVENTO_NO_AUTORIZADO');
  await comprobarError(await post(JSON.stringify({ ...evento(), version: 2 }), opcionesErp), 403, 'EVENTO_NO_AUTORIZADO');
  await comprobarError(await post(JSON.stringify(eventoCrm()), { ...opcionesErp, path: rutaCrm }), 403, 'NO_AUTORIZADO');
  const opcionesCrm = { usuario: null, headers: { 'X-Api-Key': claveCrm } };
  await comprobarError(await post(JSON.stringify(evento()), opcionesCrm), 403, 'NO_AUTORIZADO');
  for (const cambio of [{ source: 'ecommerce' }, { type: 'seguimiento.actualizado' }, { version: '2.0' }]) {
    await comprobarError(await post(JSON.stringify({ ...eventoCrm(), ...cambio }), { ...opcionesCrm, path: rutaCrm }), 400, 'FORMATO_INVALIDO');
  }
  assert.equal(recibir.mock.callCount(), 0);
  comprobarSinEfectos(db, procesar);
});

test('credenciales inválidas o compartidas se rechazan aun con JWT administrador', async t => {
  const compartida = clavePrueba();
  const procesar = t.mock.fn();
  const { post, db } = await iniciar(t, { procesar }, { configuracion: {
    ERP_API_KEY_ECOMMERCE: compartida, ERP_API_KEY_CRM: compartida,
  } });
  for (const clave of ['', clavePrueba(), compartida, `${compartida}, ${compartida}`]) {
    await comprobarError(await post(JSON.stringify(evento()), { headers: { 'X-Api-Key': clave } }), 401, 'NO_AUTENTICADO');
  }
  await comprobarError(await post(JSON.stringify(evento()), { usuario: null, headers: { 'X-Servicio-Id': 'ecommerce' } }), 401, 'NO_AUTENTICADO');
  comprobarSinEfectos(db, procesar);
});

test('una clave de recepción no abre decisiones financieras ni rutas de usuario', async t => {
  const clave = clavePrueba();
  const { post, get, db } = await iniciar(t, undefined, { configuracion: { ERP_API_KEY_CRM: clave } });
  const opciones = { usuario: null, headers: { 'X-Api-Key': clave } };
  const path = '/api/finanzas/operaciones/1/decision';
  assert.equal((await post('{"decision":"aprobada"}', { ...opciones, path })).status, 401);
  assert.equal((await post('{"decision":"aprobada"}', { ...opciones, path, usuario: 'CAJERO' })).status, 403);
  assert.equal((await get('/api/finanzas/notificaciones/crm', opciones)).status, 401);
  await comprobarError(await post(JSON.stringify(eventoCrm()), { path: rutaCrm, usuario: 'CAJERO' }), 403, 'NO_AUTORIZADO');
  comprobarSinEfectos(db);
});

test('el módulo conserva rutas anteriores y sus formatos de respuesta', async t => {
  const { get, post, db } = await iniciar(t);
  const pull = await get('/api/finanzas/eventos?destinatario=compras');
  assert.equal(pull.status, 200);
  assert.deepEqual(await pull.json(), { eventos: [], ultima_secuencia: null });
  assert.equal(db.query.mock.callCount(), 1);
  assert.equal((await get(ruta)).status, 404);

  const compras = await post('{}', { path: '/api/finanzas/integracion/compras/solicitudes-pago' });
  assert.equal(compras.status, 400);
  assert.equal((await compras.json()).codigo, undefined);
  const ecommerce = await post('{}', { path: '/api/finanzas/integracion/ecommerce/cobros' });
  assert.equal(ecommerce.status, 400);
  assert.equal((await ecommerce.json()).codigo, 'FORMATO_INVALIDO');
  assert.equal(db.query.mock.callCount(), 1);
  assert.equal(db.transaction.mock.callCount(), 0);
});

test('el catálogo de Compras lista todas las OC publicadas sin aplicar el alcance de importación', async t => {
  const { get, db } = await iniciar(t, undefined, { configuracion: {
    COMPRAS_REST_ENABLED: 'true', COMPRAS_REST_BASE_URL: 'http://compras.test',
    COMPRAS_REST_API_KEY: 'clave-qa', COMPRAS_REST_OC_ID_DESDE: '350',
  } });
  const ordenAnterior = { id_oc: 348, folio: 'OC-2026-00348', estado: 'COMPLETADA',
    monto_total: 124712, razon_social: 'Proveedor de prueba', fecha_recepcion_real: '2026-12-11' };
  const ordenEmitida = { ...ordenAnterior, id_oc: 351, folio: 'OC-2026-00351',
    estado: 'EMITIDA', fecha_recepcion_real: null };
  const peticionReal = global.fetch;
  let consultas = 0;
  t.mock.method(global, 'fetch', async (url, opciones) => {
    const destino = new URL(url);
    if (destino.hostname !== 'compras.test') return peticionReal(url, opciones);
    consultas += 1;
    assert.equal(destino.pathname, '/api/integracion/finanzas/ordenes');
    assert.equal(destino.search, '');
    assert.equal(opciones.headers['X-Api-Key'], 'clave-qa');
    return Response.json([{ ...ordenAnterior, rut_proveedor: 'dato omitido' }, ordenEmitida]);
  });

  const rutaCatalogo = '/api/finanzas/integracion/compras/ordenes/catalogo';
  assert.equal((await get(rutaCatalogo, { usuario: null })).status, 401);
  assert.equal((await get(rutaCatalogo, { usuario: 'CAJERO' })).status, 403);
  assert.equal(consultas, 0);
  const resultado = await get(rutaCatalogo);
  assert.equal(resultado.status, 200);
  assert.deepEqual(await resultado.json(), [ordenEmitida, ordenAnterior]);
  assert.equal(consultas, 1);
  comprobarSinEfectos(db);
});
