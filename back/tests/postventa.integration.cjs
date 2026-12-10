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
  const claveRrhh = randomUUID();
  const secretoCallback = randomUUID();
  const identidad = { sub: 1, employeeId: 1, source: 'db', username: 'qa', role: 'Administrador', roles: ['Administrador'] };
  const token = jwt.sign(identidad, secretoJwt, { algorithm: 'HS256', expiresIn: '8h' });
  const vencido = jwt.sign(identidad, secretoJwt, { algorithm: 'HS256', expiresIn: -1 });
  let roles = ['Administrador'];
  let estadoCuenta = 'activo';
  let estadoEmpleado = 'activo';
  let accesoModulo = true;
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
      requiredRole: 'JEFE_FINANZAS', allowed: req.headers['x-module-api-key'] === claveRrhh });
    if (req.url.startsWith('/auth/') || ['/hr/dashboard', '/hr/users'].includes(req.url)) {
      if (!rrhhDisponible) return enviar(503);
      try { jwt.verify(req.headers.authorization?.slice(7), secretoJwt, { algorithms: ['HS256'] }); }
      catch { return enviar(401); }
      if (req.headers['x-module-api-key']) return enviar(401);
      if (req.url === '/hr/users') {
        if (!roles.includes('Administrador')) return enviar(403);
        return enviar(200, [{ id: 1, roles, status: estadoCuenta, employeeStatus: estadoEmpleado }]);
      }
      return req.url === '/hr/dashboard'
        ? enviar(200, { account: { source: 'db', id: 1, employeeId: 1, username: 'qa', roles, inactive: false } })
        : enviar(accesoModulo ? 200 : 403, { moduleId: 'finanzas', allowed: accesoModulo });
    }
    const venta = /^\/ventas\/(7007|7008)$/.exec(req.url)?.[1];
    if (venta) return enviar(200, { id: venta, habilitada: true });
    const [, id, callback] = /^\/api\/postventa\/reembolsos\/(\d+)(\/notificacion-finanzas)?$/.exec(req.url) ?? [];
    if (!id) return enviar(404);
    if (callback) {
      if (req.headers.finance_callback_token !== secretoCallback || req.headers['content-type'] !== 'application/json'
        || req.headers['x-finanzas-firma'] || req.headers['x-api-key'] || req.headers.authorization || req.headers.cookie) return enviar(401);
      let cuerpo = '';
      for await (const chunk of req) cuerpo += chunk;
      const resolucion = await fila(`SELECT o.estado, m.tipo_flujo FROM finanzas.operacion_financiera o
        LEFT JOIN finanzas.movimiento_financiero m USING (id_operacion) WHERE o.id_reembolso=$1`, [id]);
      callbacks.push({ id, cuerpo, clave: req.headers['idempotency-key'], resolucion });
      return callbacks.length === 1 ? res.destroy() : enviar(200);
    }
    consultas.set(id, (consultas.get(id) ?? 0) + 1);
    if (req.headers.authorization || req.headers.cookie || req.headers['x-api-key'] || req.headers.finance_callback_token) return enviar(401);
    const detalle = respuestas.get(id);
    if (!detalle) return enviar(404);
    const { status = 200, cortarConexion, ...campos } = detalle;
    if (cortarConexion) return req.destroy();
    return enviar(status, { id: Number(id), id_venta: 7007, id_pedido: 97007,
      motivo: 'Devolución', estado: 'Pendiente', fecha_solicitud: fecha, ...campos });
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
    INTEGRATION_MODE: 'http', RRHH_API_URL: origen, RRHH_MODULE_API_KEY: claveRrhh, JWT_SECRET: secretoJwt,
    ERP_API_KEY_POSTVENTA: apiKey, ECOMMERCE_AUTORIZADOR_ID: '1', FINANZAS_TEST_TOKEN: token,
    INTEGRATION_REEMBOLSO_ADAPTER: 'http-bridge', INTEGRATION_REEMBOLSO_URL: origen + '/api/postventa/reembolsos',
    INTEGRATION_VENTA_ADAPTER: 'http-bridge', INTEGRATION_VENTA_URL: origen + '/ventas',
    RRHH_ENABLED: 'false', RRHH_SYNC_ENABLED: 'false', RRHH_RESULTADOS_ENABLED: 'false', COMPRAS_REST_ENABLED: 'false',
    OUTBOX_PUBLICADOR_ENABLED: 'true', OUTBOX_VENTAS_URL: '', OUTBOX_COMPRAS_URL: '', OUTBOX_RRHH_URL: '',
    OUTBOX_INTERVALO_MS: '500', OUTBOX_ESPERA_BASE_MS: '100',
    OUTBOX_POSTVENTA_URL: origen + '/api/postventa/reembolsos/{id_reembolso}/notificacion-finanzas',
    FINANCE_CALLBACK_TOKEN: secretoCallback, OUTBOX_SECRETO: '', OUTBOX_MAX_INTENTOS: '3',
  });
  const { ValidationPipe } = require('@nestjs/common');
  const { NestFactory } = require('@nestjs/core');
  const { AppModule } = require('../dist/app.module');
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.listen(0, '127.0.0.1');
  const api = await app.getUrl();
  const base = api + '/api/finanzas';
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
  const rechazar = (id, auth) => req('/operaciones/' + id + '/decision', { decision: 'rechazada', observacion: 'Documentación incompleta' }, auth);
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

  await t.test('Administrador y JEFE_FINANZAS administran Outbox con los permisos vigentes', async () => {
    const sesion = await fetch(api + '/api/auth/me', { headers: bearer(token) });
    assert.equal(sesion.status, 200);
    assert.equal(sesion.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await sesion.json(), { id: 1, username: 'qa', role: 'ADMIN' });
    assert.equal((await esperar(req('/sesion'), 200)).role, 'ADMIN');
    await esperar(req('/eventos?destinatario=ventas'), 200);
    await esperar(req('/eventos/resumen'), 200);
    const eventoFallido = await fila(`UPDATE finanzas.evento_outbox SET estado='fallido'
      WHERE destinatario='ventas' AND tipo_evento='pago.ejecutado' RETURNING id_evento`);
    const rutaReintento = '/eventos/' + eventoFallido.id_evento + '/reintentar';
    await esperar(req('/eventos/resumen', undefined, clave), 401);
    await esperar(req(rutaReintento, {}, clave), 401);
    roles = ['JEFE_FINANZAS'];
    assert.equal((await esperar(req('/sesion'), 200)).role, 'ADMIN');
    await esperar(req('/eventos/resumen'), 200);
    roles = ['ANALISTA_FINANZAS'];
    assert.equal((await esperar(req('/sesion'), 200)).role, 'CAJERO');
    await esperar(req('/eventos/resumen'), 403);
    await esperar(req(rutaReintento, {}), 403);
    roles = ['Administrador'];
    assert.equal((await esperar(req(rutaReintento, {}), 200)).estado, 'pendiente');
    await esperar(req(rutaReintento, {}), 409);
  });

  await t.test('rechaza sesiones vencidas, cuentas inactivas y acceso revocado con el mismo JWT', async () => {
    const op = (await esperar(recibir(evento(9201, 25000)), 200)).resultado;
    const antes = await estado();
    assert.equal((await fetch(api + '/api/auth/me')).status, 401);
    assert.equal((await fetch(api + '/api/auth/me', { headers: bearer(vencido) })).status, 401);
    await esperar(revision(op.id_operacion, bearer(vencido)), 401);
    await esperar(aprobar(op.id_operacion, bearer(vencido)), 401);
    await esperar(rechazar(op.id_operacion, bearer(vencido)), 401);
    estadoCuenta = 'inactivo';
    await esperar(revision(op.id_operacion), 401);
    estadoCuenta = 'activo';
    estadoEmpleado = 'inactivo';
    await esperar(aprobar(op.id_operacion), 401);
    estadoEmpleado = 'activo';
    roles = ['ANALISTA_FINANZAS'];
    await esperar(revision(op.id_operacion), 403);
    await esperar(aprobar(op.id_operacion), 403);
    accesoModulo = false;
    await esperar(req('/sesion'), 403);
    accesoModulo = true;
    roles = ['Administrador'];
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
    respuestas.set('9301', { monto: '1000.00' });
    const revisada = await esperar(revision(op.id_operacion), 200);
    assert.deepEqual(revisada, { id: '9301', id_venta: '7007', id_pedido: '97007', monto: 1000, moneda: 'CLP',
      estado: 'Pendiente', motivo: 'Devolución', fecha_solicitud: fecha, id_pago: 'QA-POSTVENTA-7007', saldo_reembolsable: '100000.00' });
    for (const [cambio, status, codigo] of [
      [{ status: 503 }, 503, 'REEMBOLSO_NO_VERIFICABLE'],
      [{ cortarConexion: true }, 503, 'REEMBOLSO_NO_VERIFICABLE'],
      [{ status: 401 }, 503, 'REEMBOLSO_NO_VERIFICABLE'],
      [{ status: 404 }, 404, 'REEMBOLSO_NO_ENCONTRADO'],
      [{ monto: '1001.00' }, 409, 'MONTO_REEMBOLSO_INCONSISTENTE'],
      [{ monto: '1000.01' }, 503, 'REEMBOLSO_NO_VERIFICABLE'],
      [{ monto: '1000.00000000000001' }, 503, 'REEMBOLSO_NO_VERIFICABLE'],
      [{ id_venta: Number.MAX_SAFE_INTEGER + 1 }, 503, 'REEMBOLSO_NO_VERIFICABLE'],
      [{ id: 9302 }, 503, 'REEMBOLSO_NO_VERIFICABLE'],
      [{ estado: 'Aprobado' }, 409, 'REEMBOLSO_NO_PENDIENTE'],
      [{ estado: 'Rechazado' }, 409, 'REEMBOLSO_NO_PENDIENTE'],
      [{ id_pedido: 98000 }, 409, 'REFERENCIAS_REEMBOLSO_INCONSISTENTES'],
    ]) {
      respuestas.set('9301', { monto: '1000.00', ...cambio });
      await esperar(aprobar(op.id_operacion), status, codigo);
      assert.deepEqual(await vinculo(op.id_operacion), { estado: 'pendiente', id_cobro_origen: null });
      assert.deepEqual(await estado(), antes);
    }
    assert.equal(callbacks.length, 0);
    respuestas.set('9301', { monto: '1000.00' });
    const ejecutada = await esperar(aprobar(op.id_operacion), 200);
    assert.equal(ejecutada.movimiento.monto, '1000.00');
    assert.equal((await esperar(req(plano, datos), 200)).estado, 'ejecutada');
    let publicado;
    for (let i = 0; i < 30; i++) {
      publicado = await fila("SELECT id_evento, intentos, estado FROM finanzas.evento_outbox WHERE agregado_id=$1 AND tipo_evento='pago.ejecutado'", [op.id_operacion]);
      if (publicado?.estado === 'publicado') break;
      await delay(150);
    }
    assert.equal(callbacks.length, 2);
    assert.deepEqual(publicado, { id_evento: callbacks[0].clave, intentos: 2, estado: 'publicado' });
    assert.deepEqual(callbacks[0], callbacks[1]);
    assert.deepEqual(callbacks[0].resolucion, { estado: 'ejecutada', tipo_flujo: 'egreso' });
    assert.deepEqual(JSON.parse(callbacks[0].cuerpo), { estado: 'aprobado', id_operacion_finanzas: 'FIN-' + op.id_operacion, detalle: 'Pago confirmado' });
  });

  await t.test('venta y pedido deben identificar un solo cobro confirmado', async () => {
    const op = (await esperar(recibir(evento(9207, 1000)), 201)).resultado;
    respuestas.set('9207', { monto: '1000.00', id_venta: 7008, id_pedido: 97008 });
    const antes = await estado();
    await esperar(revision(op.id_operacion), 404, 'PAGO_ORIGINAL_NO_ENCONTRADO');
    await esperar(aprobar(op.id_operacion), 404, 'PAGO_ORIGINAL_NO_ENCONTRADO');
    assert.deepEqual(await estado(), antes);

    const primerCobro = await prepararPagoPostventa(base, 7008, 'transferencia');
    await esperar(revision(op.id_operacion), 409, 'PAGO_ORIGINAL_NO_EJECUTADO');
    await esperar(rechazar(primerCobro.id_operacion), 200);
    await prepararPagoPostventa(base, 7008, 'tarjeta', 'QA-POSTVENTA-7008-REINTENTO');
    const conHistorial = await estado();
    await esperar(revision(op.id_operacion), 409, 'PAGO_ORIGINAL_AMBIGUO');
    await esperar(aprobar(op.id_operacion), 409, 'PAGO_ORIGINAL_AMBIGUO');
    assert.deepEqual(await vinculo(op.id_operacion), { estado: 'pendiente', id_cobro_origen: null });
    assert.deepEqual(await estado(), conHistorial);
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
    const antes = await estado();
    const rechazada = await esperar(rechazar(op.id_operacion), 200);
    assert.equal(rechazada.movimiento, null);
    assert.deepEqual(await vinculo(op.id_operacion), { estado: 'rechazada', id_cobro_origen: null });
    assert.deepEqual(await estado(), { ...antes, autorizaciones: antes.autorizaciones + 1 });
    for (let i = 0; i < 30 && !callbacks.some(c => c.id === '9211'); i++) await delay(150);
    const callback = callbacks.find(c => c.id === '9211');
    assert.ok(callback);
    assert.deepEqual(callback.resolucion, { estado: 'rechazada', tipo_flujo: null });
    assert.deepEqual(JSON.parse(callback.cuerpo), { estado: 'rechazado', id_operacion_finanzas: 'FIN-' + op.id_operacion,
      detalle: 'Documentación incompleta' });
  });

  await t.test('autorizaciones concurrentes descuentan el saldo solo durante la ejecución', async () => {
    const antes = await estado();
    const a = (await esperar(recibir(evento(9204, 50000)), 201)).resultado;
    const b = (await esperar(recibir(evento(9205, 50000)), 201)).resultado;
    respuestas.set('9204', { monto: '50000.00' });
    respuestas.set('9205', { monto: '50000.00' });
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
      + "WHERE position($1 in contenido::text) > 0 OR position($2 in contenido::text) > 0", [token, secretoCallback]);
    assert.equal(guardado.n, 0);
  });
});
