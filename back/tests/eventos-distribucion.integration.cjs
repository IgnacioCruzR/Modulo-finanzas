const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { Client } = require('pg');

if (process.env.FINANZAS_TEST_ISOLATED !== '1' || process.env.DB_NAME !== 'erp_local' || !['db', '127.0.0.1'].includes(process.env.DB_HOST)) {
  throw new Error('Esta suite solo admite PostgreSQL efímero.');
}
const conexion = { host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME, port: Number(process.env.DB_PORT ?? 5432) };
const db = new Client(conexion);
const base = `http://127.0.0.1:${process.env.PORT ?? 3000}/api/finanzas`;
const comun = '/integracion/eventos';
const historicoCobro = '/integracion/ecommerce/cobros';
const historicoFactura = '/integracion/compras/facturas-validadas';
const historicoPago = '/integracion/compras/solicitudes-pago';
const fecha = '2025-11-21T13:05:00Z';
const evento = (fuente, tipo, datos) => ({ id_evento: randomUUID(), fuente, tipo, version: 1, fecha, datos });
const cobro = (id_venta, metodo_pago = 'transferencia', id_pago = `ERP-${id_venta}`) => evento('ecommerce', 'cobro.confirmado', {
  id_venta, id_pedido: id_venta + 50000, id_cliente: 71, id_pago, monto_total: 12000, metodo_pago,
  estado_pago: 'pagada', fecha_confirmacion: fecha, referencia_transaccion: `TRX-${id_pago}`,
});
const factura = (id = 7401, oc = 8009) => evento('compras', 'factura.validada', {
  id_factura_compras: id, id_oc: oc, id_proveedor: 45, rut_proveedor: '76.086.428-5', folio: id,
  monto_neto: 100000, monto_iva: 19000, monto_total: 119000, fecha_emision: '2025-11-20', fecha_validacion: fecha, id_validador: 1,
});
const pago = (referencia, monto = 1000, id_factura_compras = 7401) => evento('compras', 'pago.solicitado', {
  referencia_externa: referencia, id_factura_compras, monto, metodo_pago: 'transferencia',
});

async function post(path, body, token = process.env.FINANZAS_TEST_TOKEN) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
async function esperar(path, body, status, codigo) {
  const response = await post(path, body);
  assert.equal(response.status, status, JSON.stringify(response.body));
  if (codigo) assert.equal(response.body.codigo, codigo);
  return response.body;
}
async function fila(sql, args) { return (await db.query(sql, args)).rows[0]; }
function estado() {
  return fila(`SELECT (SELECT count(*)::int FROM finanzas.operacion_financiera) AS operaciones,
    (SELECT count(*)::int FROM finanzas.autorizacion_financiera) AS autorizaciones,
    (SELECT count(*)::int FROM finanzas.movimiento_financiero) AS movimientos,
    (SELECT count(*)::int FROM finanzas.evento_outbox) AS outbox,
    (SELECT count(*)::int FROM finanzas.evento_inbox) AS inbox,
    (SELECT count(*)::int FROM finanzas.cuenta_cobrar) AS cuentas_cobrar,
    (SELECT count(*)::int FROM finanzas.cuenta_pagar) AS cuentas_pagar,
    saldo_actual FROM finanzas.v_saldo_caja`);
}
async function transiciones(id) {
  return (await db.query('SELECT tipo_evento FROM finanzas.evento_outbox WHERE agregado_id=$1 ORDER BY secuencia', [id])).rows.map(row => row.tipo_evento);
}

test('Distribución de eventos ERP con NestJS y PostgreSQL efímero', async t => {
  await db.connect();
  t.after(() => db.end());

  await t.test('tarjeta registra un único ingreso, la autorización de sistema y las dos notificaciones', async () => {
    const inicial = await estado();
    const e = cobro(7003, 'tarjeta');
    const { id_evento, resultado } = await esperar(comun, e, 201);
    assert.equal(id_evento, e.id_evento);
    assert.equal(resultado.estado, 'ejecutada');
    assert.equal(resultado.autorizacion.id_autorizador, '1');
    assert.equal(resultado.movimiento.tipo_flujo, 'ingreso');
    assert.equal(resultado.cobro.id_evento_origen, e.id_evento);
    assert.deepEqual(await transiciones(resultado.id_operacion), ['pago.solicitado', 'pago.ejecutado']);
    assert.deepEqual(await estado(), { ...inicial, operaciones: inicial.operaciones + 1, autorizaciones: inicial.autorizaciones + 1,
      movimientos: inicial.movimientos + 1, outbox: inicial.outbox + 2, inbox: inicial.inbox + 1,
      cuentas_cobrar: inicial.cuentas_cobrar + 1, saldo_actual: (Number(inicial.saldo_actual) + 12000).toFixed(2) });
    const confirmado = await estado();
    assert.equal((await esperar(historicoCobro, e, 200)).id_operacion, resultado.id_operacion);
    assert.equal((await esperar(comun, { ...e, datos: Object.fromEntries(Object.entries(e.datos).reverse()) }, 200)).resultado.id_operacion, resultado.id_operacion);
    await esperar(comun, { ...e, datos: { ...e.datos, monto_total: 13000 } }, 409, 'ID_EVENTO_REUTILIZADO');
    assert.deepEqual(await estado(), confirmado);
  });

  await t.test('transferencia concurrente entre rutas crea una operación pendiente y conserva caja', async () => {
    const inicial = await estado();
    const e = cobro(7004);
    const respuestas = await Promise.all([post(historicoCobro, e), post(comun, e), post(comun, e)]);
    assert.deepEqual(respuestas.map(r => r.status).sort(), [200, 200, 201], JSON.stringify(respuestas));
    const resultados = respuestas.map(r => r.body.resultado ?? r.body);
    assert.equal(new Set(resultados.map(r => r.id_operacion)).size, 1);
    assert.ok(resultados.every(r => r.estado === 'pendiente' && r.autorizacion === null && r.movimiento === null));
    assert.deepEqual(await transiciones(resultados[0].id_operacion), ['pago.solicitado']);
    assert.deepEqual(await estado(), { ...inicial, operaciones: inicial.operaciones + 1,
      outbox: inicial.outbox + 1, inbox: inicial.inbox + 1, cuentas_cobrar: inicial.cuentas_cobrar + 1 });

    // Un UUID nuevo para el mismo pago se vincula al resultado vigente por la clave de negocio.
    const reenvio = { ...e, id_evento: randomUUID() };
    assert.equal((await esperar(comun, reenvio, 200)).resultado.id_operacion, resultados[0].id_operacion);
    await esperar(historicoCobro, { ...cobro(7005), id_evento: reenvio.id_evento }, 409, 'CONFLICTO');
    await esperar(comun, { ...cobro(7005), datos: { ...e.datos, monto_total: 13000 } }, 409, 'ID_PAGO_REUTILIZADO');
  });

  await t.test('Compras comparte idempotencia con cuerpos históricos y conserva saldo y autorización', async () => {
    const inicial = await estado();
    const f = factura();
    const facturas = await Promise.all([post(historicoFactura, f.datos), post(comun, f)]);
    assert.deepEqual(facturas.map(r => r.status).sort(), [200, 201], JSON.stringify(facturas));
    assert.equal(facturas[0].body.id_factura, facturas[1].body.resultado.id_factura);
    assert.equal(facturas[1].body.resultado.rut_proveedor, '76086428-5');
    await esperar(comun, { ...factura(7402, 8009), id_evento: f.id_evento }, 409, 'ID_EVENTO_REUTILIZADO');

    const p = pago('ERP-PAGO-7401');
    await esperar(comun, { ...p, id_evento: f.id_evento }, 409, 'ID_EVENTO_REUTILIZADO');
    const respuestas = await Promise.all([post(comun, p), post(comun, { ...p, id_evento: randomUUID() }), post(historicoPago, p.datos)]);
    assert.deepEqual(respuestas.map(r => r.status).sort(), [200, 200, 201], JSON.stringify(respuestas));
    const resultados = respuestas.map(r => r.body.resultado ?? r.body);
    assert.equal(new Set(resultados.map(r => r.id_operacion)).size, 1);
    assert.ok(resultados.every(r => r.estado === 'pendiente' && r.autorizacion === null && r.movimiento === null));
    assert.deepEqual(await transiciones(resultados[0].id_operacion), ['pago.solicitado']);
    const confirmacion = await fila('SELECT referencia_externa, octet_length(huella) AS longitud FROM finanzas.evento_inbox WHERE fuente=$1 AND id_evento=$2', ['compras', p.id_evento]);
    assert.deepEqual(confirmacion, { referencia_externa: 'ERP-PAGO-7401', longitud: 32 });
    await esperar(comun, { ...p, id_evento: randomUUID(), datos: { ...p.datos, monto: 1100 } }, 409, 'CONFLICTO');
    assert.deepEqual(await estado(), { ...inicial, operaciones: inicial.operaciones + 1,
      outbox: inicial.outbox + 1, inbox: inicial.inbox + 3, cuentas_pagar: inicial.cuentas_pagar + 1 });
  });

  await t.test('DTOs, reglas de negocio y referencias rechazadas dejan el estado intacto', async () => {
    const inicial = await estado();
    const e = cobro(7005);
    const sinSesion = await post(comun, e, null);
    assert.equal(sinSesion.status, 401);
    assert.equal(sinSesion.body.codigo, 'NO_AUTENTICADO');
    for (const cambio of [{ id_venta: '7005' }, { monto_total: 0 }, { monto_total: 1.5 },
      { id_autorizador: 1 }, { estado: 'ejecutada' }, { movimiento: {} }, { ['__proto__']: {} }]) {
      await esperar(comun, { ...e, datos: { ...e.datos, ...cambio } }, 400, 'FORMATO_INVALIDO');
    }
    await esperar(comun, { ...e, datos: { ...e.datos, estado_pago: 'pendiente' } }, 400, 'ESTADO_PAGO_NO_CONFIRMADO');
    await esperar(comun, cobro(999999), 400, 'VENTA_INEXISTENTE');
    const f = factura(7411);
    await esperar(comun, { ...f, datos: { ...f.datos, rut_proveedor: '76.086.428-4' } }, 400, 'FORMATO_INVALIDO');
    await esperar(comun, { ...f, datos: { ...f.datos, monto_total: 999 } }, 400, 'DATOS_INVALIDOS');
    await esperar(comun, factura(7412, 999999), 400, 'DATOS_INVALIDOS');
    await esperar(comun, pago('ERP-FACTURA-AUSENTE', 1000, 999999), 404, 'REFERENCIA_NO_ENCONTRADA');
    await esperar(comun, pago('ERP-PAGO-INVALIDO', 1.001), 400, 'FORMATO_INVALIDO');
    assert.deepEqual(await estado(), inicial);
  });

  await t.test('Postventa valida el contenido y rechaza en forma explícita mientras falta el acuerdo', async () => {
    const inicial = await estado();
    const e = evento('postventa', 'reembolso.solicitado', { id_reembolso: 9001, monto: 3000 });
    await esperar(comun, { ...e, datos: { ...e.datos, id_cxp: null } }, 400, 'FORMATO_INVALIDO');
    await esperar(comun, e, 503, 'REEMBOLSO_NO_HABILITADO');
    assert.deepEqual(await estado(), inicial);
  });

  await t.test('el rollback al confirmar el Inbox revierte tarjeta, saldo y Outbox, y permite reintentar', async () => {
    const inicial = await estado();
    const e = cobro(7005, 'tarjeta', 'ERP-ROLLBACK-7405');
    await db.query(`CREATE FUNCTION finanzas.qa_fallar_recepcion() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Fallo de confirmación de prueba' USING ERRCODE='23514'; END $$;
      CREATE CONSTRAINT TRIGGER qa_fallar_recepcion AFTER INSERT ON finanzas.evento_inbox
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.referencia_externa='ERP-ROLLBACK-7405')
      EXECUTE FUNCTION finanzas.qa_fallar_recepcion();`);
    try {
      await esperar(comun, e, 400, 'FORMATO_INVALIDO');
      assert.deepEqual(await estado(), inicial);
    } finally {
      await db.query('DROP TRIGGER qa_fallar_recepcion ON finanzas.evento_inbox; DROP FUNCTION finanzas.qa_fallar_recepcion()');
    }
    const { resultado } = await esperar(comun, e, 201);
    assert.equal(resultado.estado, 'ejecutada');
    assert.equal((await estado()).saldo_actual, (Number(inicial.saldo_actual) + 12000).toFixed(2));
  });

  await t.test('una tarjeta sin autorizador de sistema válido deja caja, Inbox y Outbox intactos', async () => {
    const { DataSource } = require('typeorm');
    const { EventoInboxService } = require('../dist/Finanzas/v2/eventos/evento-inbox.service');
    const { IntegracionEcommerceService } = require('../dist/Finanzas/v2/ecommerce/integracion-ecommerce.service');
    const { IntegracionExternaService } = require('../dist/Finanzas/v2/integracion-externa.service');
    const { crearAdaptadoresReferencias } = require('../dist/Finanzas/v2/integraciones/adaptadores');
    const orm = new DataSource({ ...conexion, type: 'postgres', username: conexion.user, schema: 'finanzas' });
    await orm.initialize();
    try {
      const valores = { APP_ENV: 'test', DB_NAME: conexion.database, DB_HOST: conexion.host, INTEGRATION_MODE: 'local-fixtures' };
      const config = { get: clave => valores[clave] };
      const externos = new IntegracionExternaService(config, crearAdaptadoresReferencias(config));
      const ecommerce = new IntegracionEcommerceService(orm, externos, config, new EventoInboxService(orm));
      const inicial = await estado();
      const e = cobro(7008, 'tarjeta');
      for (const id of [undefined, '999999']) {
        valores.ECOMMERCE_AUTORIZADOR_ID = id;
        await assert.rejects(() => ecommerce.recibirCobro(e, true), error =>
          error.getStatus() === 503 && error.getResponse().codigo === 'INTEGRACION_NO_CONFIGURADA');
        assert.deepEqual(await estado(), inicial);
      }
    } finally {
      await orm.destroy();
    }
  });

  await t.test('identidad de servicio, referencias HTTP inhabilitadas e indisponibilidad cierran el flujo', async () => {
    const { ConfigService } = require('@nestjs/config');
    const { DataSource } = require('typeorm');
    const { EventosDistribuidorService } = require('../dist/Finanzas/v2/eventos/eventos-distribuidor.service');
    const { EventoInboxService } = require('../dist/Finanzas/v2/eventos/evento-inbox.service');
    const { IntegracionEcommerceService } = require('../dist/Finanzas/v2/ecommerce/integracion-ecommerce.service');
    const { IntegracionComprasService } = require('../dist/Finanzas/v2/compras/integracion-compras.service');
    const { IntegracionExternaService } = require('../dist/Finanzas/v2/integracion-externa.service');
    const { crearAdaptadoresReferencias } = require('../dist/Finanzas/v2/integraciones/adaptadores');
    const { EventosLocalGuard } = require('../dist/Finanzas/v2/eventos/eventos-local.guard');
    let consultas = 0;
    const puente = createServer((req, res) => {
      consultas++;
      res.setHeader('Content-Type', 'application/json');
      if (req.url.endsWith('/7007')) { res.statusCode = 503; return res.end('{}'); }
      res.end(JSON.stringify({ id: req.url.split('/').at(-1), habilitada: false }));
    });
    await new Promise(resolve => puente.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${puente.address().port}`;
    const orm = new DataSource({ ...conexion, type: 'postgres', username: conexion.user, schema: 'finanzas' });
    try {
      await orm.initialize();
      const config = new ConfigService({ APP_ENV: 'production', INTEGRATION_MODE: 'http',
        INTEGRATION_VENTA_ADAPTER: 'http-bridge', INTEGRATION_VENTA_URL: url });
      const externos = new IntegracionExternaService(config, crearAdaptadoresReferencias(config));
      const inbox = new EventoInboxService(orm);
      const distribuidor = new EventosDistribuidorService(new IntegracionEcommerceService(orm, externos, config, inbox),
        new IntegracionComprasService(orm, externos), inbox, new EventosLocalGuard(config));
      const inicial = await estado();
      const emisor = { modo: 'servicio', id_servicio: 'principal-qa', fuentes: ['ecommerce'] };
      const error = (status, codigo) => e => e.getStatus() === status && e.getResponse().codigo === codigo;
      await assert.rejects(() => distribuidor.procesar(cobro(7006), { ...emisor, fuentes: ['compras'] }), error(403, 'FUENTE_NO_AUTORIZADA'));
      await assert.rejects(() => distribuidor.procesar(cobro(7006), { modo: 'local' }), error(403, 'FUENTE_NO_AUTORIZADA'));
      assert.equal(consultas, 0);
      await assert.rejects(() => distribuidor.procesar(cobro(7006), emisor), error(409, 'VENTA_NO_HABILITADA'));
      await assert.rejects(() => distribuidor.procesar(cobro(7007), emisor), error(503, 'VENTA_NO_VERIFICABLE'));
      assert.equal(consultas, 2);
      assert.deepEqual(await estado(), inicial);
    } finally {
      if (orm.isInitialized) await orm.destroy();
      await new Promise(resolve => puente.close(resolve));
    }
  });
});
