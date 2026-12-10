const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { Client } = require('pg');
const jwt = require('jsonwebtoken');
const { prepararPagoPostventa } = require('./postventa-qa.cjs');

if (process.env.FINANZAS_TEST_ISOLATED !== '1' || !['erp_local', 'postventa_sso_qa'].includes(process.env.DB_NAME)
    || !['db', '127.0.0.1'].includes(process.env.DB_HOST)) {
  throw new Error('Esta suite solo admite PostgreSQL efímero.');
}

const db = new Client({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME, port: Number(process.env.DB_PORT ?? 5432) });
const ruta = '/integracion/eventos';
const fecha = '2026-12-08T15:00:00.000Z';
const evento = (id_reembolso, monto) => ({ id_evento: randomUUID(), fuente: 'postventa', tipo: 'reembolso.solicitado',
  version: 1, fecha, datos: { id_reembolso, monto } });
const directa = (id, monto) => ({ id, id_venta: 7007, id_pedido: 97007, monto, estado: 'Pendiente', motivo: 'Devolución', fecha_solicitud: fecha });
const fila = async (sql, args) => (await db.query(sql, args)).rows[0];
const estado = () => fila("SELECT saldo_actual, (SELECT count(*)::int FROM finanzas.autorizacion_financiera) autorizaciones, "
  + "(SELECT count(*)::int FROM finanzas.movimiento_financiero) movimientos FROM finanzas.v_saldo_caja");

test('Reembolsos con JWT de RRHH, servicio emisor y PostgreSQL aislado', async t => {
  await db.connect();
  const secretoJwt = randomUUID() + randomUUID();
  const apiKey = randomUUID().replaceAll('-', '');
  const secretoCallback = randomUUID();
  const token = jwt.sign({ sub: 1, role: 'ADMIN' }, secretoJwt, { algorithm: 'HS256', expiresIn: '8h' });
  const vencido = jwt.sign({ sub: 1, role: 'ADMIN' }, secretoJwt, { algorithm: 'HS256', expiresIn: -1 });
  let jefatura = true;
  let rrhhDisponible = true;
  const respuestas = new Map();
  const consultas = new Map();
  const callbacks = [];
  const servidor = createServer(async (req, res) => {
    function enviar(status, body = {}) {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    }
    if (req.url.includes('/eligibility?')) return enviar(200, { moduleId: 'finanzas', employeeId: 1,
      requiredRole: 'JEFE_FINANZAS', allowed: req.headers['x-module-api-key'] === apiKey });
    if (req.url.startsWith('/auth/') || req.url === '/hr/dashboard') {
      if (!rrhhDisponible) return enviar(503);
      try { jwt.verify(req.headers.authorization?.slice(7), secretoJwt, { algorithms: ['HS256'] }); }
      catch { return enviar(401); }
      return req.url === '/hr/dashboard'
        ? enviar(200, { account: { source: 'db', id: 1, employeeId: 1, username: 'qa', roles: jefatura ? ['JEFE_FINANZAS'] : ['OPERADOR_FINANZAS'] } })
        : enviar(200, { moduleId: 'finanzas', allowed: true });
    }
    if (req.url === '/ventas/7007') return enviar(200, { id: '7007', habilitada: true });
    const [, id, callback] = /^\/api\/postventa\/reembolsos\/(\d+)(\/notificacion-finanzas)?$/.exec(req.url) ?? [];
    if (!id) return enviar(404);
    if (callback) {
      let cuerpo = '';
      for await (const chunk of req) cuerpo += chunk;
      callbacks.push({ cuerpo, clave: req.headers['idempotency-key'],
        firma: req.headers['x-finanzas-firma'], envioSesion: Boolean(req.headers.authorization || req.headers.cookie) });
      return enviar(callbacks.length === 1 ? 503 : 200);
    }
    consultas.set(id, (consultas.get(id) ?? 0) + 1);
    if (req.headers.authorization !== 'Bearer ' + token || req.headers['x-api-key']) return enviar(401);
    const detalle = respuestas.get(id);
    if (!detalle) return enviar(404);
    const { status = 200, cortarConexion, ...campos } = detalle;
    if (cortarConexion) return req.destroy();
    return enviar(status, { id, habilitada: true, id_venta: '7007', id_pedido: '97007', id_pago: 'QA-POSTVENTA-7007',
      motivo: 'Devolución', moneda: 'CLP', estado: 'aprobado', fecha_solicitud: fecha, ...campos });
  });
  await new Promise(resolve => servidor.listen(0, '127.0.0.1', resolve));
  let app;
  t.after(async () => {
    await app?.close();
    await new Promise(resolve => servidor.close(resolve));
    await db.end();
  });

  const origen = 'http://127.0.0.1:' + servidor.address().port;
  Object.assign(process.env, {
    DB_SSL: 'false', DB_SCHEMA: 'finanzas', APP_ENV: 'production', MOCK_AUTH_ENABLED: 'false',
    INTEGRATION_MODE: 'http', RRHH_API_URL: origen, RRHH_MODULE_API_KEY: apiKey, JWT_SECRET: secretoJwt,
    ERP_API_KEY_POSTVENTA: apiKey, ECOMMERCE_AUTORIZADOR_ID: '1', FINANZAS_TEST_TOKEN: token,
    INTEGRATION_REEMBOLSO_ADAPTER: 'http-bridge', INTEGRATION_REEMBOLSO_URL: origen + '/api/postventa/reembolsos',
    INTEGRATION_VENTA_ADAPTER: 'http-bridge', INTEGRATION_VENTA_URL: origen + '/ventas',
    RRHH_ENABLED: 'false', RRHH_SYNC_ENABLED: 'false', RRHH_RESULTADOS_ENABLED: 'false', COMPRAS_REST_ENABLED: 'false',
    OUTBOX_PUBLICADOR_ENABLED: 'true', OUTBOX_VENTAS_URL: '', OUTBOX_COMPRAS_URL: '', OUTBOX_RRHH_URL: '',
    OUTBOX_INTERVALO_MS: '500', OUTBOX_ESPERA_BASE_MS: '100',
    OUTBOX_POSTVENTA_URL: origen + '/api/postventa/reembolsos/{id_reembolso}/notificacion-finanzas', OUTBOX_SECRETO: secretoCallback,
  });
  const { ValidationPipe } = require('@nestjs/common');
  const { NestFactory } = require('@nestjs/core');
  const { AppModule } = require('../dist/app.module');
  const { firmarCuerpo } = require('../dist/Finanzas/v2/outbox/notificacion');
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.listen(0, '127.0.0.1');
  const base = (await app.getUrl()) + '/api/finanzas';
  const bearer = Authorization => ({ Authorization: 'Bearer ' + Authorization });
  const clave = { 'X-Api-Key': apiKey };
  const req = async (path, body, auth = bearer(token)) => {
    const res = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...auth }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  async function esperar(promesa, status, codigo) {
    const respuesta = await promesa;
    assert.equal(respuesta.status, status, JSON.stringify(respuesta.body));
    if (codigo) assert.equal(respuesta.body.codigo, codigo);
    return respuesta.body;
  }
  const recibir = e => req(ruta, e, clave);
  const plano = '/integracion/postventa/reembolsos';
  const revision = (id, auth) => req('/operaciones/' + id + '/revision-reembolso', undefined, auth);
  const aprobar = (id, auth) => req('/operaciones/' + id + '/decision', { decision: 'aprobada', metodo_pago: 'transferencia' }, auth);
  const vinculo = id => fila('SELECT estado,id_cobro_origen FROM finanzas.operacion_financiera WHERE id_operacion=$1', [id]);
  await prepararPagoPostventa(base, 7007);

  await t.test('alta concurrente e idempotencia por UUID y negocio sin llamadas ni reservas', async () => {
    const antes = await estado();
    const e = evento(9201, 25000);
    const resultados = await Promise.all([recibir(e), req('/operaciones', e.datos), recibir(e)]);
    assert.deepEqual(resultados.map(r => r.status).sort(), [200, 200, 201], JSON.stringify(resultados));
    const op = resultados[0].body.resultado;
    assert.ok(resultados.every(r => (r.body.resultado ?? r.body).id_operacion === op.id_operacion));
    assert.equal(op.validacion_reembolso, 'pendiente');
    assert.deepEqual(await vinculo(op.id_operacion), { estado: 'pendiente', id_cobro_origen: null });
    assert.equal(consultas.size, 0);
    assert.deepEqual(await estado(), antes);
    await esperar(recibir({ ...e, datos: { ...e.datos, monto: 24000 } }), 409, 'ID_EVENTO_REUTILIZADO');
    await esperar(recibir(evento(9201, 24000)), 409, 'ID_REEMBOLSO_REUTILIZADO');
    await esperar(recibir(evento(9201, 25000)), 200);
    await esperar(req(ruta, evento(9201, 25000)), 403);
    await esperar(aprobar(op.id_operacion, clave), 401);
    await assert.rejects(db.query("SELECT finanzas.decidir_operacion($1,1,true,NULL,'transferencia')", [op.id_operacion]),
      error => error.hint === 'REEMBOLSO_HISTORICO_SIN_VINCULO');
    assert.deepEqual(await estado(), antes);
  });

  await t.test('la sesión debe estar vigente y la jefatura se comprueba en RRHH en cada solicitud', async () => {
    const op = (await esperar(recibir(evento(9201, 25000)), 200)).resultado;
    const antes = await estado();
    await esperar(revision(op.id_operacion, bearer(vencido)), 401);
    await esperar(aprobar(op.id_operacion, bearer(vencido)), 401);
    jefatura = false;
    await esperar(revision(op.id_operacion), 403);
    await esperar(aprobar(op.id_operacion), 403);
    jefatura = true;
    rrhhDisponible = false;
    await esperar(aprobar(op.id_operacion), 503);
    rrhhDisponible = true;
    assert.equal(consultas.size, 0);
    assert.deepEqual(await estado(), antes);
  });

  await t.test('fallos externos y discrepancias protegen el alta plana incluso después de revisar', async () => {
    const antes = await estado();
    const datos = directa(9301, '1000.00');
    const op = await esperar(req(plano, datos), 201);
    assert.equal((await esperar(req(plano, datos), 200)).id_operacion, op.id_operacion);
    await esperar(req(plano, { ...datos, id_pedido: 98000 }), 409, 'ID_REEMBOLSO_REUTILIZADO');
    respuestas.set('9301', { monto: 1000 });
    assert.equal((await esperar(revision(op.id_operacion), 200)).saldo_reembolsable, '100000.00');
    for (const [cambio, status, codigo] of [
      [{ status: 503 }, 503, 'REEMBOLSO_NO_VERIFICABLE'],
      [{ cortarConexion: true }, 503, 'REEMBOLSO_NO_VERIFICABLE'],
      [{ status: 401 }, 401], [{ status: 403 }, 403],
      [{ monto: 1001 }, 409, 'MONTO_REEMBOLSO_INCONSISTENTE'],
      [{ moneda: 'USD' }, 503, 'REEMBOLSO_NO_VERIFICABLE'],
      [{ habilitada: false }, 409, 'REEMBOLSO_NO_APROBADO'],
      [{ estado: 'pendiente' }, 409, 'REEMBOLSO_NO_APROBADO'],
      [{ id_pago: 'NO-EXISTE' }, 404, 'PAGO_ORIGINAL_NO_ENCONTRADO'],
      [{ id_pedido: '98000' }, 409, 'REFERENCIAS_REEMBOLSO_INCONSISTENTES'],
    ]) {
      respuestas.set('9301', { monto: 1000, ...cambio });
      await esperar(aprobar(op.id_operacion), status, codigo);
      assert.deepEqual(await vinculo(op.id_operacion), { estado: 'pendiente', id_cobro_origen: null });
      assert.deepEqual(await estado(), antes);
    }
    respuestas.set('9301', { monto: 1000 });
    const ejecutada = await esperar(aprobar(op.id_operacion), 200);
    assert.equal(ejecutada.movimiento.monto, '1000.00');
    assert.equal((await esperar(req(plano, datos), 200)).estado, 'ejecutada');
    for (let i = 0; i < 30 && callbacks.length < 2; i++) await delay(150);
    assert.equal(callbacks.length, 2);
    assert.ok(callbacks[0].clave);
    assert.deepEqual(callbacks[0], callbacks[1]);
    assert.equal(callbacks[0].envioSesion, false);
    assert.equal(callbacks[0].firma, firmarCuerpo(callbacks[0].cuerpo, secretoCallback));
  });

  await t.test('fallo al confirmar Inbox revierte la recepción, solicitud y Outbox', async () => {
    const e = evento(9211, 9500);
    await db.query("CREATE FUNCTION finanzas.qa_fallar_reembolso() RETURNS trigger LANGUAGE plpgsql AS $$ "
      + "BEGIN RAISE EXCEPTION 'Fallo de prueba del Inbox' USING ERRCODE='23514'; END $$; "
      + "CREATE CONSTRAINT TRIGGER qa_fallar_reembolso AFTER INSERT ON finanzas.evento_inbox DEFERRABLE INITIALLY DEFERRED "
      + "FOR EACH ROW WHEN (NEW.fuente='postventa' AND NEW.referencia_externa='9211') EXECUTE FUNCTION finanzas.qa_fallar_reembolso();");
    try {
      await esperar(recibir(e), 400, 'DATOS_INVALIDOS');
      assert.equal(await fila('SELECT id_operacion FROM finanzas.operacion_financiera WHERE id_reembolso=9211'), undefined);
    } finally {
      await db.query('DROP TRIGGER qa_fallar_reembolso ON finanzas.evento_inbox; DROP FUNCTION finanzas.qa_fallar_reembolso()');
    }
    const op = (await esperar(recibir(e), 201)).resultado;
    const rechazada = await esperar(req('/operaciones/' + op.id_operacion + '/decision',
      { decision: 'rechazada', observacion: 'Documentación incompleta' }), 200);
    assert.equal(rechazada.movimiento, null);
    assert.deepEqual(await vinculo(op.id_operacion), { estado: 'rechazada', id_cobro_origen: null });
  });

  await t.test('autorizaciones concurrentes descuentan el saldo solo durante la ejecución', async () => {
    const antes = await estado();
    const a = (await esperar(recibir(evento(9204, 50000)), 201)).resultado;
    const b = (await esperar(recibir(evento(9205, 50000)), 201)).resultado;
    respuestas.set('9204', { monto: 50000 });
    respuestas.set('9205', { monto: 50000 });
    for (const op of [a, b]) {
      const detalle = await esperar(revision(op.id_operacion), 200);
      assert.equal(detalle.saldo_reembolsable, '99000.00');
    }
    const resultados = await Promise.all([aprobar(a.id_operacion), aprobar(b.id_operacion), aprobar(a.id_operacion)]);
    assert.deepEqual(resultados.map(r => r.status).sort(), [200, 409, 409], JSON.stringify(resultados));
    assert.ok(resultados.some(r => r.body.codigo === 'SALDO_REEMBOLSABLE_INSUFICIENTE'));
    assert.deepEqual(await estado(), { saldo_actual: (Number(antes.saldo_actual) - 50000).toFixed(2),
      autorizaciones: antes.autorizaciones + 1, movimientos: antes.movimientos + 1 });
    const guardado = await fila("SELECT count(*)::int AS n FROM (SELECT contenido FROM finanzas.evento_recibido "
      + "UNION ALL SELECT resultado FROM finanzas.procesamiento_externo UNION ALL SELECT payload FROM finanzas.evento_outbox) eventos "
      + "WHERE contenido::text LIKE '%' || $1 || '%'", [token]);
    assert.equal(guardado.n, 0);
  });
});
