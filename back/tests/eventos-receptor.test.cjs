require('reflect-metadata');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Module, ValidationPipe } = require('@nestjs/common');
const { ConfigService } = require('@nestjs/config');
const { NestFactory } = require('@nestjs/core');
const { DataSource } = require('typeorm');
const { FinanzasV2Module } = require('../dist/Finanzas/v2/finanzas-v2.module');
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

async function iniciar(t, procesador) {
  const config = { APP_ENV: 'test', DB_NAME: 'erp_local', DB_HOST: '127.0.0.1', MOCK_AUTH_ENABLED: 'true' };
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
  class DependenciasPrueba {}
  class ReceptorAislado {}
  class ModuloPrueba {}
  Module({
    imports: Reflect.getMetadata('imports', FinanzasV2Module),
    controllers: Reflect.getMetadata('controllers', FinanzasV2Module),
    providers: Reflect.getMetadata('providers', FinanzasV2Module).filter(p => p.provide !== PROCESADOR_EVENTOS_ERP),
  })(ReceptorAislado);
  Module({
    imports: [{ module: DependenciasPrueba, global: true, providers, exports: providers.map(p => p.provide) }, ReceptorAislado],
  })(ModuloPrueba);
  const app = await NestFactory.create(ModuloPrueba, { logger: false, abortOnError: false });
  t.after(() => app.close());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  return {
    config, db,
    get: path => fetch(base + path),
    post: (body, { path = ruta, tipo = 'application/json', headers } = {}) => fetch(base + path, {
      method: 'POST', headers: { 'Content-Type': tipo, ...headers }, body,
    }),
  };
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
