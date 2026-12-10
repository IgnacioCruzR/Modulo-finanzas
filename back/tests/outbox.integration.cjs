const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { setTimeout: esperar } = require('node:timers/promises');
const { ConfigService } = require('@nestjs/config');
const { DataSource } = require('typeorm');
const { OutboxService } = require('../dist/Finanzas/v2/outbox/outbox.service');

const env = process.env;
if (env.FINANZAS_TEST_ISOLATED !== '1' || env.DB_HOST !== 'db' || env.DB_NAME !== 'outbox_qa') {
  throw new Error('Solo se admite la base efímera de Outbox.');
}
const conectar = () => new DataSource({
  type: 'postgres', host: env.DB_HOST, port: Number(env.DB_PORT ?? 5432),
  database: env.DB_NAME, username: env.DB_USER, password: env.DB_PASSWORD,
}).initialize();
const publicador = (db, url, opciones = {}) => new OutboxService(db, new ConfigService({
  OUTBOX_VENTAS_URL: url, OUTBOX_TIMEOUT_MS: 10_000, OUTBOX_LOTE: 1, ...opciones,
}), { habilitado: false });
const resultado = (entregados = 0, reintentos = 0, fallidos = 0) => ({ entregados, reintentos, fallidos });
const esperarRecepcion = (recibido, envio) => Promise.race([
  recibido.promise, envio.then(() => assert.fail('El publicador terminó sin enviar el evento esperado.')),
]);
const fila = async (db, id) => (await db.query('SELECT * FROM finanzas.evento_outbox WHERE id_evento = $1', [id]))[0];
const vencer = (db, id) => db.query(`UPDATE finanzas.evento_outbox SET reserva_vence_en = clock_timestamp() - INTERVAL '1 second'
  WHERE id_evento = $1`, [id]);

async function operacion(db, venta, aprobar = false) {
  const [{ id_operacion }] = await db.query(`
    WITH c AS (INSERT INTO finanzas.cuenta_cobrar(id_venta,monto_total,saldo_pendiente)
      VALUES($1,100,100) RETURNING id_cxc)
    INSERT INTO finanzas.operacion_financiera(id_cxc,monto) SELECT id_cxc,100 FROM c RETURNING id_operacion`, [venta]);
  if (aprobar) await db.query("SELECT finanzas.decidir_operacion($1,1,true,NULL,'efectivo')", [id_operacion]);
  return id_operacion;
}

async function evento(db, venta, aprobar = false) {
  const id = await operacion(db, venta, aprobar);
  return (await db.query(`SELECT id_evento FROM finanzas.evento_outbox
    WHERE agregado_id = $1 AND tipo_evento = $2`, [id, aprobar ? 'pago.ejecutado' : 'pago.solicitado']))[0].id_evento;
}

async function receptor(t, atender) {
  const llamadas = [];
  const server = createServer(async (req, res) => {
    try {
      const partes = [];
      for await (const parte of req) partes.push(parte);
      const entrega = { clave: req.headers['idempotency-key'], cuerpo: Buffer.concat(partes).toString('utf8') };
      llamadas.push(entrega);
      const estado = await atender(entrega, llamadas.length);
      if (estado) res.writeHead(estado).end();
      else if (estado === 0) res.destroy();
    } catch (error) {
      res.destroy(error);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return { url: `http://127.0.0.1:${server.address().port}/eventos`, llamadas };
}

const finanzas = async db => (await db.query(`SELECT saldo_actual,
  (SELECT count(*) FROM finanzas.operacion_financiera) operaciones,
  (SELECT count(*) FROM finanzas.autorizacion_financiera) autorizaciones,
  (SELECT count(*) FROM finanzas.movimiento_financiero) movimientos
  FROM finanzas.v_saldo_caja WHERE id_cuenta = 1`))[0];

async function ejecutarPublicadorHijo() {
  const db = await conectar();
  try { await publicador(db, process.argv[3]).publicarPendientes(); }
  finally { await db.destroy(); }
}

if (process.argv[2] === 'publicador-hijo') {
  ejecutarPublicadorHijo().catch(error => { console.error(error); process.exitCode = 1; });
} else test('Outbox con PostgreSQL aislado', async t => {
  const db = await conectar();
  const otraConexion = await conectar();
  t.after(async () => { await otraConexion.destroy(); await db.destroy(); });

  await t.test('la decisión y su evento se revierten juntos', async () => {
    const antes = await finanzas(db);
    const tx = db.createQueryRunner();
    await tx.startTransaction();
    try {
      const id = await operacion(tx, 88001, true);
      await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
      assert.deepEqual((await tx.query('SELECT tipo_evento FROM finanzas.evento_outbox WHERE agregado_id = $1 ORDER BY secuencia', [id]))
        .map(x => x.tipo_evento), ['pago.solicitado', 'pago.ejecutado']);
      assert.equal((await otraConexion.query('SELECT count(*)::int cantidad FROM finanzas.evento_outbox WHERE agregado_id = $1', [id]))[0].cantidad, 0);
    } finally {
      await tx.rollbackTransaction();
      await tx.release();
    }
    assert.deepEqual(await finanzas(db), antes);
    assert.equal((await db.query('SELECT count(*)::int cantidad FROM finanzas.evento_outbox'))[0].cantidad, 0);
  });

  await t.test('dos publicadores reservan eventos distintos y el lote no ocupa eventos por adelantado', { timeout: 15_000 }, async t => {
    const primero = await evento(db, 88002);
    const segundo = await evento(db, 88003);
    const recibido = Promise.withResolvers();
    const responder = Promise.withResolvers();
    const http = await receptor(t, async entrega => {
      if (entrega.clave === primero) {
        recibido.resolve();
        await responder.promise;
      }
      return 204;
    });
    const envio = publicador(db, http.url, { OUTBOX_LOTE: 2 }).publicarPendientes();
    try {
      await esperarRecepcion(recibido, envio);
      assert.ok((await fila(db, primero)).reserva_token);
      assert.equal((await fila(db, segundo)).reserva_token, null);
      assert.deepEqual(await publicador(otraConexion, http.url).publicarPendientes(), resultado(1));
      assert.deepEqual(await publicador(otraConexion, http.url).publicarPendientes(), resultado());
    } finally {
      responder.resolve();
      assert.deepEqual(await envio, resultado(1));
    }
    assert.deepEqual(http.llamadas.map(x => x.clave), [primero, segundo]);
  });

  await t.test('una reserva vencida no puede confirmar aunque conserve su token', { timeout: 15_000 }, async t => {
    const id = await evento(db, 88004);
    const http = await receptor(t, async (_, numero) => {
      if (numero === 1) await vencer(db, id);
      return 204;
    });
    assert.deepEqual(await publicador(db, http.url).publicarPendientes(), resultado());
    const anterior = await fila(db, id);
    assert.equal(anterior.estado, 'pendiente');
    assert.equal(anterior.intentos, 0);
    assert.ok(anterior.reserva_token);
    assert.deepEqual(await publicador(otraConexion, http.url).publicarPendientes(), resultado(1));
    assert.equal((await fila(db, id)).estado, 'publicado');
    assert.deepEqual(http.llamadas, [http.llamadas[0], http.llamadas[0]]);
  });

  await t.test('la vigencia se verifica después de esperar un bloqueo de fila', { timeout: 15_000 }, async t => {
    const id = await evento(db, 88009);
    const recibido = Promise.withResolvers();
    const responder = Promise.withResolvers();
    const http = await receptor(t, async (_, numero) => {
      if (numero === 1) {
        recibido.resolve();
        await responder.promise;
      }
      return 204;
    });
    const envio = publicador(db, http.url).publicarPendientes();
    const bloqueo = otraConexion.createQueryRunner();
    try {
      await esperarRecepcion(recibido, envio);
      await db.query(`UPDATE finanzas.evento_outbox SET reserva_vence_en = clock_timestamp() + INTERVAL '2 seconds'
        WHERE id_evento = $1`, [id]);
      await bloqueo.startTransaction();
      await bloqueo.query('SELECT secuencia FROM finanzas.evento_outbox WHERE id_evento = $1 FOR UPDATE', [id]);
      responder.resolve();
      let esperaConReservaVigente = false;
      for (let i = 0; i < 50 && !esperaConReservaVigente; i++) {
        const [existe] = await db.query(`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query LIKE '%UPDATE finanzas.evento_outbox%'
            AND query_start < (SELECT reserva_vence_en FROM finanzas.evento_outbox WHERE id_evento = $1)
        ) AS bloqueada`, [id]);
        esperaConReservaVigente = existe.bloqueada;
        if (!esperaConReservaVigente) await esperar(20);
      }
      assert.ok(esperaConReservaVigente);
      await bloqueo.query(`SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM reserva_vence_en - clock_timestamp())) + 0.01)
        FROM finanzas.evento_outbox WHERE id_evento = $1`, [id]);
      await bloqueo.commitTransaction();
      assert.deepEqual(await envio, resultado());
      assert.equal((await fila(db, id)).estado, 'pendiente');
      assert.deepEqual(await publicador(otraConexion, http.url).publicarPendientes(), resultado(1));
    } finally {
      responder.resolve();
      if (bloqueo.isTransactionActive) await bloqueo.rollbackTransaction();
      await bloqueo.release();
      await envio;
    }
  });

  await t.test('un publicador anterior no puede sobrescribir una reserva nueva', { timeout: 15_000 }, async t => {
    const id = await evento(db, 88005);
    const recibido = [Promise.withResolvers(), Promise.withResolvers()];
    const responder = [Promise.withResolvers(), Promise.withResolvers()];
    const http = await receptor(t, async (_, numero) => {
      recibido[numero - 1].resolve();
      return responder[numero - 1].promise;
    });
    const envioAnterior = publicador(db, http.url).publicarPendientes();
    let envioNuevo;
    try {
      await esperarRecepcion(recibido[0], envioAnterior);
      const anterior = await fila(db, id);
      await vencer(db, id);
      envioNuevo = publicador(otraConexion, http.url).publicarPendientes();
      await esperarRecepcion(recibido[1], envioNuevo);
      const vigente = await fila(db, id);
      assert.ok(vigente.reserva_token);
      assert.notEqual(vigente.reserva_token, anterior.reserva_token);
      responder[0].resolve(503);
      assert.deepEqual(await envioAnterior, resultado());
      assert.deepEqual(await fila(db, id), vigente);
    } finally {
      responder[0].resolve(503);
      responder[1].resolve(204);
      await envioAnterior;
      if (envioNuevo) assert.deepEqual(await envioNuevo, resultado(1));
    }
    assert.equal((await fila(db, id)).intentos, 1);
  });

  await t.test('tras perder el proceso, otro publicador recupera el evento al vencer la reserva', { timeout: 15_000 }, async t => {
    const id = await evento(db, 88006);
    const recibido = Promise.withResolvers();
    const http = await receptor(t, (_, numero) => {
      if (numero === 1) {
        recibido.resolve();
        return undefined;
      }
      return 204;
    });
    const hijo = fork(__filename, ['publicador-hijo', http.url], { execArgv: [] });
    const salida = once(hijo, 'exit');
    try {
      await Promise.race([recibido.promise, salida.then(() => assert.fail('El publicador terminó antes de reservar.'))]);
      const reservada = await fila(db, id);
      hijo.kill('SIGKILL');
      assert.deepEqual(await salida, [null, 'SIGKILL']);
      assert.deepEqual(await fila(db, id), reservada);
      assert.deepEqual(await publicador(otraConexion, http.url).publicarPendientes(), resultado());
      await vencer(db, id);
      assert.deepEqual(await publicador(otraConexion, http.url).publicarPendientes(), resultado(1));
      assert.deepEqual(http.llamadas, [http.llamadas[0], http.llamadas[0]]);
    } finally {
      if (hijo.exitCode === null && hijo.signalCode === null) hijo.kill('SIGKILL');
      await salida;
    }
  });

  await t.test('respuesta perdida después de persistir conserva UUID y deduplica en el receptor', async t => {
    const id = await evento(db, 88007, true);
    const antes = await finanzas(db);
    // El receptor usa un QueryRunner fijo para conservar su tabla temporal.
    const sesion = otraConexion.createQueryRunner();
    await sesion.connect();
    try {
      await sesion.query('CREATE TEMP TABLE receptor_qa (clave UUID PRIMARY KEY, cuerpo JSONB)');
      const http = await receptor(t, async (entrega, numero) => {
        if (entrega.clave !== id) return 204;
        await sesion.query('INSERT INTO receptor_qa VALUES ($1, $2) ON CONFLICT (clave) DO NOTHING', [entrega.clave, entrega.cuerpo]);
        return numero === 2 ? 0 : 204;
      });
      const emisor = publicador(db, http.url, { OUTBOX_LOTE: 2 });
      assert.deepEqual(await emisor.publicarPendientes(), resultado(1, 1));
      const pendiente = await fila(db, id);
      assert.equal(pendiente.estado, 'pendiente');
      assert.equal(pendiente.reserva_token, null);
      assert.equal(pendiente.intentos, 1);
      assert.deepEqual(await emisor.publicarPendientes(), resultado());
      await db.query('UPDATE finanzas.evento_outbox SET proximo_intento = clock_timestamp() WHERE id_evento = $1', [id]);
      assert.deepEqual(await emisor.publicarPendientes(), resultado(1));
      const reenvios = http.llamadas.filter(x => x.clave === id);
      assert.deepEqual(reenvios, [reenvios[0], reenvios[0]]);
      assert.equal(JSON.parse(reenvios[0].cuerpo).id_evento, id);
      assert.equal((await sesion.query('SELECT count(*)::int cantidad FROM receptor_qa'))[0].cantidad, 1);
      assert.deepEqual(await finanzas(db), antes);
    } finally {
      await sesion.release();
    }
  });

  await t.test('reencolado manual de fallidos conserva el evento y reinicia los intentos', async t => {
    const id = await evento(db, 88008);
    const antes = await finanzas(db);
    const http = await receptor(t, (_, numero) => numero === 1 ? 503 : 204);
    const emisor = publicador(db, http.url, { OUTBOX_MAX_INTENTOS: 1 });
    assert.deepEqual(await emisor.publicarPendientes(), resultado(0, 0, 1));
    assert.equal((await fila(db, id)).estado, 'fallido');
    assert.deepEqual(await emisor.publicarPendientes(), resultado());
    assert.deepEqual(await emisor.reintentar(id), { id_evento: id, estado: 'pendiente' });
    const reencolado = await fila(db, id);
    assert.equal(reencolado.intentos, 0);
    assert.equal(reencolado.ultimo_error, null);
    assert.equal(reencolado.reserva_token, null);
    await assert.rejects(emisor.reintentar(id), error => error.getStatus() === 409);
    assert.deepEqual(await emisor.publicarPendientes(), resultado(1));
    await assert.rejects(emisor.reintentar(id), error => error.getStatus() === 409);
    await assert.rejects(emisor.reintentar(randomUUID()), error => error.getStatus() === 404);
    assert.deepEqual(http.llamadas, [http.llamadas[0], http.llamadas[0]]);
    assert.deepEqual(await finanzas(db), antes);
  });
});
