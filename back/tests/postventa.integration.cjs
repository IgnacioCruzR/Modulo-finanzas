const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { setTimeout: esperarTiempo } = require('node:timers/promises');
const { Client } = require('pg');
const { prepararPagoPostventa } = require('./postventa-qa.cjs');

if (process.env.FINANZAS_TEST_ISOLATED !== '1' || process.env.DB_NAME !== 'erp_local' || !['db', '127.0.0.1'].includes(process.env.DB_HOST)) {
  throw new Error('Esta suite solo admite PostgreSQL efímero.');
}
const db = new Client({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME, port: Number(process.env.DB_PORT ?? 5432) });
const base = `http://127.0.0.1:${process.env.PORT ?? 3000}/api/finanzas`;
const ruta = '/integracion/eventos';
const evento = (id_reembolso, monto) => ({ id_evento: randomUUID(), fuente: 'postventa', tipo: 'reembolso.solicitado',
  version: 1, fecha: '2025-11-21T13:05:00Z', datos: { id_reembolso, monto } });

async function post(url, datos) {
  const res = await fetch(base + url, { method: 'POST', headers: {
    'Content-Type': 'application/json', Authorization: `Bearer ${process.env.FINANZAS_TEST_TOKEN}`,
  }, body: JSON.stringify(datos) });
  return { status: res.status, body: await res.json() };
}
async function esperar(url, datos, status, codigo) {
  const res = await post(url, datos);
  assert.equal(res.status, status, JSON.stringify(res.body));
  if (codigo) assert.equal(res.body.codigo, codigo);
  return res.body;
}
const fila = async (sql, args) => (await db.query(sql, args)).rows[0];
const estado = () => fila(`SELECT saldo_actual,
  (SELECT count(*)::int FROM finanzas.operacion_financiera) AS operaciones,
  (SELECT count(*)::int FROM finanzas.autorizacion_financiera) AS autorizaciones,
  (SELECT count(*)::int FROM finanzas.movimiento_financiero) AS movimientos,
  (SELECT count(*)::int FROM finanzas.solicitud_pago) AS solicitudes,
  (SELECT count(*)::int FROM finanzas.evento_inbox) AS inbox,
  (SELECT count(*)::int FROM finanzas.evento_outbox) AS outbox FROM finanzas.v_saldo_caja`);
async function notificaciones(id) {
  return (await db.query('SELECT tipo_evento,destinatario,payload FROM finanzas.evento_outbox WHERE agregado_id=$1 ORDER BY secuencia', [id])).rows;
}

test('Postventa consulta el contrato HTTP real del simulador y reserva contra ingresos confirmados', async t => {
  await db.connect();
  t.after(() => db.end());
  await prepararPagoPostventa(base, 7007);
  await prepararPagoPostventa(base, 7008, 'transferencia');

  await t.test('alta pendiente, reenvíos por las dos rutas y ejecución financiera separada', async () => {
    const antes = await estado();
    const e = evento(9201, 25000);
    const concurrentes = await Promise.all([post(ruta, e), post('/operaciones', e.datos), post(ruta, e)]);
    assert.deepEqual(concurrentes.map(r => r.status).sort(), [200, 200, 201], JSON.stringify(concurrentes));
    const [{ resultado }] = concurrentes.map(r => r.body);
    assert.ok(concurrentes.every(r => (r.body.resultado ?? r.body).id_operacion === resultado.id_operacion));
    assert.equal(resultado.estado, 'pendiente');
    assert.equal(resultado.movimiento, null);
    assert.equal(resultado.autorizacion, null);
    assert.equal(resultado.descripcion, 'Devolución de producto');
    assert.equal(Object.hasOwn(resultado, 'huella_reembolso'), false);
    assert.deepEqual(await estado(), { ...antes, operaciones: antes.operaciones + 1, solicitudes: antes.solicitudes + 1,
      inbox: antes.inbox + 1, outbox: antes.outbox + 1 });
    const [solicitud] = await notificaciones(resultado.id_operacion);
    assert.equal(solicitud.destinatario, 'postventa');
    assert.equal(solicitud.payload.solicitud.referencia_externa, '9201');
    assert.equal(solicitud.payload.referencias.id_reembolso, '9201');
    assert.equal((await esperar(ruta, { ...e, id_evento: randomUUID() }, 200)).resultado.id_operacion, resultado.id_operacion);
    const reservado = await estado();
    await esperar(ruta, { ...e, datos: { ...e.datos, monto: 24000 } }, 409, 'ID_EVENTO_REUTILIZADO');
    await esperar(ruta, evento(9201, 24000), 409, 'ID_REEMBOLSO_REUTILIZADO');
    await esperar('/operaciones', { ...e.datos, descripcion: 'Contenido incompatible' }, 409, 'ID_REEMBOLSO_REUTILIZADO');
    assert.deepEqual(await estado(), reservado);

    const decidido = await esperar(`/operaciones/${resultado.id_operacion}/decision`, { decision: 'aprobada', metodo_pago: 'transferencia' }, 200);
    assert.equal(decidido.estado, 'ejecutada');
    assert.equal(decidido.movimiento.tipo_flujo, 'egreso');
    assert.equal(decidido.movimiento.monto, '25000.00');
    assert.equal((await esperar(ruta, e, 200)).resultado.estado, 'ejecutada');
    assert.deepEqual((await notificaciones(resultado.id_operacion)).map(r => r.tipo_evento), ['pago.solicitado', 'pago.ejecutado']);
    assert.deepEqual(await estado(), { ...reservado, autorizaciones: reservado.autorizaciones + 1, movimientos: reservado.movimientos + 1,
      outbox: reservado.outbox + 1, saldo_actual: (Number(reservado.saldo_actual) - 25000).toFixed(2) });
  });

  await t.test('totales, referencias incorrectas, estados comerciales y dependencias no generan efectos', async () => {
    const antes = await estado();
    for (const [id, monto, status, codigo] of [
      [9202, 100000, 409, 'REEMBOLSO_TOTAL_NO_ADMITIDO'], [9203, 76000, 409, 'SALDO_REEMBOLSABLE_INSUFICIENTE'],
      [9206, 1000, 404, 'PAGO_ORIGINAL_NO_ENCONTRADO'], [9207, 1000, 409, 'PAGO_ORIGINAL_NO_EJECUTADO'],
      [9208, 1000, 409, 'REFERENCIAS_REEMBOLSO_INCONSISTENTES'], [9216, 1000, 409, 'REFERENCIAS_REEMBOLSO_INCONSISTENTES'],
      [9209, 1000, 409, 'REEMBOLSO_NO_APROBADO'], [9215, 1000, 409, 'REEMBOLSO_NO_APROBADO'],
      [9210, 1000, 503, 'REEMBOLSO_NO_VERIFICABLE'], [9212, 1000, 503, 'REEMBOLSO_NO_VERIFICABLE'],
      [9213, 1, 503, 'REEMBOLSO_NO_VERIFICABLE'], [9214, 1000, 503, 'REEMBOLSO_NO_VERIFICABLE'],
      [9211, 9501, 409, 'MONTO_REEMBOLSO_INCONSISTENTE'], [9211, 1.5, 400, 'MONTO_REEMBOLSO_INVALIDO'],
    ]) await esperar(ruta, evento(id, monto), status, codigo);
    const e = evento(9211, 9500);
    await esperar(ruta, { ...e, datos: { ...e.datos, id_cxp: null } }, 400, 'FORMATO_INVALIDO');
    assert.deepEqual(await estado(), antes);
  });

  await t.test('dos casos concurrentes respetan el saldo y el rechazo libera una reserva', async () => {
    const antes = await estado();
    const eventos = [evento(9204, 50000), evento(9205, 50000)];
    const resultados = await Promise.all(eventos.map(e => post(ruta, e)));
    assert.deepEqual(resultados.map(r => r.status).sort(), [201, 409], JSON.stringify(resultados));
    const { resultado } = resultados.find(r => r.status === 201).body;
    const fallido = resultados.findIndex(r => r.status === 409);
    assert.equal(resultados[fallido].body.codigo, 'SALDO_REEMBOLSABLE_INSUFICIENTE');
    await esperar(`/operaciones/${resultado.id_operacion}/decision`, { decision: 'rechazada', observacion: 'Revisión de caja' }, 200);
    assert.deepEqual((await notificaciones(resultado.id_operacion)).map(r => r.tipo_evento), ['pago.solicitado', 'pago.rechazado']);
    await esperar(ruta, eventos[fallido], 201);
    assert.deepEqual(await estado(), { ...antes, operaciones: antes.operaciones + 2, autorizaciones: antes.autorizaciones + 1,
      solicitudes: antes.solicitudes + 2, inbox: antes.inbox + 2, outbox: antes.outbox + 3 });
  });

  await t.test('un fallo al confirmar el Inbox revierte la reserva, la solicitud y el Outbox', async () => {
    const antes = await estado();
    const e = evento(9211, 9500);
    await db.query(`CREATE FUNCTION finanzas.qa_fallar_reembolso() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Fallo de prueba del Inbox' USING ERRCODE='23514'; END $$;
      CREATE CONSTRAINT TRIGGER qa_fallar_reembolso AFTER INSERT ON finanzas.evento_inbox
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.fuente='postventa' AND NEW.referencia_externa='9211')
        EXECUTE FUNCTION finanzas.qa_fallar_reembolso();`);
    try {
      await esperar(ruta, e, 400, 'DATOS_INVALIDOS');
      assert.deepEqual(await estado(), antes);
    } finally {
      await db.query('DROP TRIGGER qa_fallar_reembolso ON finanzas.evento_inbox; DROP FUNCTION finanzas.qa_fallar_reembolso()');
    }
    await esperar(ruta, e, 201);
    assert.deepEqual(await estado(), { ...antes, operaciones: antes.operaciones + 1, solicitudes: antes.solicitudes + 1,
      inbox: antes.inbox + 1, outbox: antes.outbox + 1 });
  });

  await t.test('dos autorizaciones concurrentes ejecutan solo los importes reservados', async () => {
    const antes = await estado();
    const { rows: reservados } = await db.query(
      "SELECT id_operacion FROM finanzas.operacion_financiera WHERE id_reembolso IN (9204,9205,9211) AND estado='pendiente'");
    assert.equal(reservados.length, 2);
    const decisiones = await Promise.all(reservados.map(({ id_operacion }) =>
      post(`/operaciones/${id_operacion}/decision`, { decision: 'aprobada', metodo_pago: 'transferencia' })));
    assert.deepEqual(decisiones.map(r => r.status), [200, 200], JSON.stringify(decisiones));
    assert.deepEqual(decisiones.map(r => r.body.movimiento.monto).sort(), ['50000.00', '9500.00']);
    assert.deepEqual(await estado(), { ...antes, autorizaciones: antes.autorizaciones + 2, movimientos: antes.movimientos + 2,
      outbox: antes.outbox + 2, saldo_actual: (Number(antes.saldo_actual) - 59500).toFixed(2) });
  });

  await t.test('Postventa envía el JSON plano y recibe ambas resoluciones con una clave estable en los reintentos', async () => {
    const destino = '/integracion/postventa/reembolsos';
    const solicitud = { id: 9301, id_venta: 7011, id_pedido: 97011, monto: '25000.00', estado: 'Pendiente',
      motivo: 'Devolución de producto', fecha_solicitud: '2026-12-08T15:00:00.000Z' };
    await esperar(destino, { ...solicitud, monto: '25000.50' }, 400);
    await esperar(destino, { ...solicitud, id_pedido: 99999 }, 404, 'PAGO_ORIGINAL_NO_ENCONTRADO');
    const creada = await esperar(destino, solicitud, 201);
    assert.equal(creada.estado, 'pendiente');
    assert.equal(creada.id_reembolso, '9301');
    assert.equal(creada.movimiento, null);
    assert.equal((await esperar(destino, solicitud, 200)).id_operacion, creada.id_operacion);
    await esperar(destino, { ...solicitud, motivo: 'Otro motivo' }, 409, 'ID_REEMBOLSO_REUTILIZADO');
    const aprobada = await esperar(`/operaciones/${creada.id_operacion}/decision`, { decision: 'aprobada', metodo_pago: 'transferencia' }, 200);
    assert.equal(aprobada.movimiento.monto, '25000.00');
    assert.equal((await esperar(destino, solicitud, 200)).estado, 'ejecutada');

    const otra = await esperar(destino, { ...solicitud, id: 9302, monto: '1000.00' }, 201);
    const motivo = 'Documentación incompleta';
    const rechazada = await esperar(`/operaciones/${otra.id_operacion}/decision`, { decision: 'rechazada', observacion: motivo }, 200);
    assert.equal(rechazada.movimiento, null);

    for (const [id, operacion, estado, detalle, cantidad] of [
      [9301, creada.id_operacion, 'aprobado', 'Pago confirmado', 2],
      [9302, otra.id_operacion, 'rechazado', motivo, 1],
    ]) {
      const callback = `http://127.0.0.1:3081/api/postventa/reembolsos/${id}/notificacion-finanzas`;
      let intentos = [];
      for (let intento = 0; intento < 40 && intentos.length < cantidad; intento++) {
        intentos = await (await fetch(callback)).json();
        if (intentos.length < cantidad) await esperarTiempo(250);
      }
      assert.equal(intentos.length, cantidad);
      assert.ok(intentos[0].clave);
      for (const intento of intentos) assert.deepEqual(intento, {
        clave: intentos[0].clave, cuerpo: { estado, id_operacion_finanzas: `FIN-${operacion}`, detalle },
      });
      const pendiente = await fila("SELECT intentos FROM finanzas.evento_outbox WHERE agregado_id=$1 AND tipo_evento='pago.solicitado'", [operacion]);
      assert.equal(pendiente.intentos, 0);
    }
  });
});
