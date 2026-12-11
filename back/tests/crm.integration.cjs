const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { Client } = require('pg');
const { JwtService } = require('@nestjs/jwt');

const env = process.env;
if (env.FINANZAS_TEST_ISOLATED !== '1' || env.DB_NAME !== 'erp_local' || !['db', '127.0.0.1'].includes(env.DB_HOST)) {
  throw new Error('Esta suite solo admite PostgreSQL efímero.');
}

const base = `http://127.0.0.1:${env.PORT ?? 3000}`;
const ruta = '/api/finanzas/integracion/crm/seguimientos';
const notificaciones = '/api/finanzas/notificaciones/crm';
const evento = (idSeguimientoCrm = 17) => ({
  id: 'c0892d8b-c480-4940-936d-fa3db8b7a465', source: 'crm', type: 'seguimiento.creado',
  occurredAt: '2026-11-29T21:55:00.000Z', version: '1.0',
  payload: { idSeguimientoCrm, idInteraccion: 18, idCliente: 1, idEmpleado: 1,
    fechaProgramada: '2026-11-30', accionRequerida: 'Coordinar con Finanzas', estado: 'pendiente' },
});

async function pedir(path, esperado, { metodo = 'GET', token, datos, headers } = {}) {
  const r = await fetch(base + path, { method: metodo, headers: {
    'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers,
  }, body: datos === undefined ? undefined : JSON.stringify(datos) });
  const body = await r.json();
  if (esperado !== undefined) assert.equal(r.status, esperado, JSON.stringify(body));
  return { status: r.status, body };
}

async function iniciarSesion(username, password) {
  const r = await pedir('/api/auth/login', 200, { metodo: 'POST', datos: { username, password } });
  return r.body;
}

test('CRM persiste la notificación y su lectura sin modificar el estado financiero', async t => {
  const db = new Client({ host: env.DB_HOST, user: env.DB_USER, password: env.DB_PASSWORD,
    database: env.DB_NAME, port: Number(env.DB_PORT ?? 5432) });
  await db.connect();
  t.after(() => db.end());
  const admin = await iniciarSesion('admin', 'Admin123!');
  const token = admin.access_token;
  const enviar = (datos, status, opciones) => pedir(ruta, status, { metodo: 'POST', token, datos, ...opciones });
  const ver = (id, status = 200) => pedir(`${notificaciones}/${id}`, status, { token });
  const leer = (id, status = 200) => pedir(`${notificaciones}/${id}/lectura`, status, { metodo: 'POST', token });
  const valor = async (sql, params) => (await db.query(sql, params)).rows[0];
  const inbox = () => valor("SELECT count(*)::int AS cantidad FROM finanzas.evento_inbox WHERE fuente='crm'");
  const financiero = () => valor(`SELECT
    (SELECT jsonb_agg(c ORDER BY c.id_cxc) FROM finanzas.cuenta_cobrar c) AS cuentas_cobrar,
    (SELECT jsonb_agg(c ORDER BY c.id_cxp) FROM finanzas.cuenta_pagar c) AS cuentas_pagar,
    (SELECT jsonb_agg(o ORDER BY o.id_operacion) FROM finanzas.operacion_financiera o) AS operaciones,
    (SELECT jsonb_agg(a ORDER BY a.id_autorizacion) FROM finanzas.autorizacion_financiera a) AS autorizaciones,
    (SELECT jsonb_agg(m ORDER BY m.id_mov_fin) FROM finanzas.movimiento_financiero m) AS movimientos,
    (SELECT jsonb_agg(s ORDER BY s.id_solicitud) FROM finanzas.solicitud_pago s) AS solicitudes,
    (SELECT jsonb_agg(e ORDER BY e.secuencia) FROM finanzas.evento_outbox e) AS outbox,
    (SELECT saldo_actual FROM finanzas.v_saldo_caja WHERE id_cuenta=1) AS saldo`);
  const e = evento();

  if (env.CRM_SIN_MIGRACION === '1') {
    assert.equal((await enviar(e, 503)).body.codigo, 'CRM_NO_DISPONIBLE');
    assert.equal((await pedir(notificaciones, 503, { token })).body.codigo, 'CRM_NO_DISPONIBLE');
    assert.equal((await inbox()).cantidad, 0);
    return;
  }

  if (env.CRM_TRAS_REINICIO === '1') {
    const antes = await financiero();
    const guardada = await valor('SELECT leido_en FROM finanzas.seguimiento_crm_lectura WHERE id_seguimiento_crm=17 AND id_usuario=$1', [admin.user.id]);
    assert.ok(guardada.leido_en instanceof Date);
    const repetida = await enviar(e, 200);
    assert.equal(repetida.body.resultado.id_seguimiento_crm, 17);
    assert.equal((await ver(17)).body.leido_en, guardada.leido_en.toISOString());
    assert.equal((await ver(17)).body.datos.estado_crm, 'pendiente');
    assert.deepEqual(await financiero(), antes);
    return;
  }

  const antes = await financiero();

  await t.test('requiere JWT de administrador y valida el JSON externo', async () => {
    const cajero = (await iniciarSesion('cajero', 'Cajero123!')).access_token;
    assert.equal((await enviar(e, 401, { token: undefined, headers: { 'X-Servicio-Id': 'crm' } })).body.codigo, 'NO_AUTENTICADO');
    await enviar(e, 401, { token: 'invalido' });
    assert.equal((await enviar(e, 403, { token: cajero })).body.codigo, 'NO_AUTORIZADO');
    await pedir(notificaciones, 401);
    await pedir(notificaciones, 403, { token: cajero });
    await pedir(`${notificaciones}/17/lectura`, 403, { metodo: 'POST', token: cajero });
    await enviar(e, 415, { headers: { 'Content-Type': 'text/plain' } });
    for (const parche of [
      { id: '17' }, { source: 'compras' }, { type: 'seguimiento.actualizado' }, { version: 1 },
      { occurredAt: '2026-11-29T21:55:00' }, { occurredAt: '2026-02-30T12:00:00Z' },
      { payload: null }, { payload: [] }, { otro: true }, { ['__proto__']: {} },
    ]) assert.equal((await enviar({ ...e, ...parche }, 400)).body.codigo, 'FORMATO_INVALIDO');
    for (const parche of [
      { idSeguimientoCrm: 0 }, { idInteraccion: '18' }, { idCliente: Number.MAX_SAFE_INTEGER + 1 }, { idEmpleado: 1.5 },
      { fechaProgramada: '2026-11-31' }, { fechaProgramada: '2026-11-30T00:00:00Z' }, { accionRequerida: '  ' },
      { accionRequerida: 'a'.repeat(2001) }, { estado: null }, { otro: true }, { ['__proto__']: {} },
    ]) await enviar({ ...e, payload: { ...e.payload, ...parche } }, 400);
    await enviar({ ...e, payload: { ...e.payload, estado: undefined } }, 400);
    assert.equal((await inbox()).cantidad, 0);
  });

  await t.test('deduplica UUID y seguimiento, y revierte recepciones incompatibles', async () => {
    const primera = await enviar(e, 201);
    assert.equal(primera.body.id_evento, e.id);
    assert.equal(primera.body.resultado.id_seguimiento_crm, 17);
    assert.deepEqual((await enviar(e, 200)).body, primera.body);
    assert.deepEqual((await enviar({ ...e, id: e.id.toUpperCase(), occurredAt: '2026-11-29T18:55:00-03:00' }, 200)).body, primera.body);
    const segundo = { ...e, id: randomUUID(), occurredAt: '2026-11-29T22:00:00.000Z' };
    assert.deepEqual((await enviar(segundo, 200)).body.resultado, primera.body.resultado);
    assert.equal((await enviar({ ...e, occurredAt: segundo.occurredAt }, 409)).body.codigo, 'ID_EVENTO_REUTILIZADO');
    const conflicto = { ...e, payload: { ...e.payload, accionRequerida: 'Otro contenido' } };
    assert.equal((await enviar(conflicto, 409)).body.codigo, 'ID_EVENTO_REUTILIZADO');
    assert.equal((await enviar({ ...conflicto, id: randomUUID() }, 409)).body.codigo, 'ID_SEGUIMIENTO_CRM_REUTILIZADO');
    assert.equal((await inbox()).cantidad, 2);
    assert.equal((await pedir(notificaciones, 200, { token })).body.notificaciones.length, 1);
  });

  await t.test('concurrencia entre UUID iguales y entre UUID distintos para un mismo seguimiento', async () => {
    const original = { ...evento(18), id: randomUUID() };
    const simultaneos = await Promise.all([original, original, ...Array.from({ length: 6 }, () => ({ ...original, id: randomUUID() }))]
      .map(entrada => enviar(entrada)));
    assert.deepEqual(simultaneos.map(r => r.status).sort(), [200, 200, 200, 200, 200, 200, 200, 201]);
    const incompatible = { ...evento(19), id: randomUUID() };
    const carrera = await Promise.all([enviar(incompatible), enviar({ ...incompatible, id: randomUUID(),
      payload: { ...incompatible.payload, estado: 'cancelado' } })]);
    assert.deepEqual(carrera.map(r => r.status).sort(), [201, 409]);
    assert.equal(carrera.find(r => r.status === 409).body.codigo, 'ID_SEGUIMIENTO_CRM_REUTILIZADO');
    assert.equal((await inbox()).cantidad, 10);
    const pagina = await pedir(`${notificaciones}?antes_de=18`, 200, { token });
    assert.deepEqual(pagina.body.notificaciones.map(n => n.datos.id_seguimiento_crm), [17]);
  });

  await t.test('la lectura permanece por usuario y conserva el estado que informó CRM', async () => {
    assert.equal((await ver(17)).body.leido_en, null);
    assert.equal((await ver(17)).body.datos.accion_requerida, e.payload.accionRequerida);
    const lecturas = await Promise.all([leer(17), leer(17)]);
    assert.ok(lecturas[0].body.leido_en);
    assert.deepEqual(lecturas[0].body, lecturas[1].body);
    assert.equal(lecturas[0].body.datos.estado_crm, 'pendiente');
    await enviar(e, 200);
    // La consulta agrega estado_vigente (false: la API efímera no consulta CRM); la lectura devuelve la fila guardada.
    assert.deepEqual((await ver(17)).body, { ...lecturas[0].body, estado_vigente: false });
    const otraSesion = new JwtService({ secret: env.JWT_SECRET }).sign({ sub: 9999, username: 'admin-qa', role: 'ADMIN' });
    const otraLectura = await pedir(`${notificaciones}/17`, 200, { token: otraSesion });
    assert.equal(otraLectura.body.leido_en, null);
    await ver(999, 404);
    await leer(999, 404);
  });

  assert.deepEqual(await financiero(), antes);
});
