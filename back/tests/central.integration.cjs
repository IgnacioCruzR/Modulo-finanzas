const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const http = require('node:http');
if (process.env.FINANZAS_TEST_ISOLATED !== '1' || process.env.DB_NAME !== 'erp_local' || !['db', '127.0.0.1'].includes(process.env.DB_HOST)) throw new Error('Esta suite solo admite PostgreSQL efímero.');
const db = new Client({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, port: Number(process.env.DB_PORT ?? 5432) });
const base = `http://127.0.0.1:${process.env.PORT ?? 3000}/api/finanzas`;
async function req(path, body, status = 200) {
  const r = await fetch(base + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json(); assert.equal(r.status, status, JSON.stringify(data)); return data;
}
async function scalar(sql, args) { return (await db.query(sql, args)).rows[0]; }
async function invalidTransaction(sql) {
  await db.query('BEGIN');
  try { await assert.rejects(async () => { await db.query(sql); await db.query('SET CONSTRAINTS ALL IMMEDIATE'); }); }
  finally { await db.query('ROLLBACK'); }
}
test('Modelo central: migración, API e integridad PostgreSQL', async t => {
  await db.connect();
  try {
    await t.test('preserva historial y saldo; seis tablas centrales + tres de 08 y ocho FK internas', async () => {
      assert.equal((await scalar("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='finanzas' AND table_type='BASE TABLE'")).n, 9);
      assert.equal((await scalar("SELECT count(*)::int n FROM pg_constraint WHERE connamespace='finanzas'::regnamespace AND contype='f'")).n, 8);
      assert.equal((await scalar('SELECT saldo_actual FROM finanzas.v_saldo_caja')).saldo_actual, '10030000.00');
      assert.equal((await scalar('SELECT count(*)::int n FROM finanzas.operacion_financiera')).n, 4);
      assert.equal((await scalar("SELECT count(*)::int n FROM information_schema.columns WHERE table_schema='finanzas' AND column_name IN ('id_cliente','id_proveedor','cantidad_cuotas')")).n, 0);
      const salud = await req('/salud');
      assert.equal(salud.modo, 'transaccional');
      assert.equal(salud.integracion_compras, 'activa');
      assert.equal(salud.autenticacion, 'mock-local');
      await req('/pagos', undefined, 404);
      await req('/operaciones/1/ejecutar', {}, 404);
    });
    let cxc, cxp, finalizada;
    await t.test('crea obligaciones sin terceros ni cuotas y valida integración y fechas', async () => {
      assert.equal((await scalar('SELECT count(*)::int n FROM finanzas.cuenta_cobrar WHERE id_venta=7001')).n, 0);
      assert.equal((await scalar('SELECT count(*)::int n FROM finanzas.cuenta_pagar WHERE id_oc=8001')).n, 0);
      cxc = await req('/cuentas-cobrar', { id_venta: 7001, monto_total: 100 }, 201);
      cxp = await req('/cuentas-pagar', { id_oc: 8001, monto_total: 100 }, 201);
      assert.equal(cxc.saldo_pendiente, '100.00');
      await req('/cuentas-cobrar', { id_venta: 7001, monto_total: 100 }, 409);
      await req('/cuentas-cobrar', { id_venta: 999999, monto_total: 100 }, 400);
      await req('/cuentas-pagar', { id_oc: 999999, monto_total: 100 }, 400);
      await req('/cuentas-cobrar/999999', undefined, 404);
      await req('/cuentas-pagar', { id_oc: 8002, monto_total: 100, id_proveedor: 1 }, 400);
      await req('/cuentas-cobrar', { id_venta: 7002, monto_total: 100, cantidad_cuotas: 2 }, 400);
      await req('/cuentas-cobrar', { id_venta: 7002, monto_total: 100, fecha_emision: '2026-10-20', fecha_vencimiento: '2026-10-19' }, 400);
    });
    await t.test('exactamente un origen, monto positivo y solo campos del contrato', async () => {
      for (const payload of [
        { monto: 1 }, { monto: 1, id_cxc: Number(cxc.id_cxc), id_cxp: Number(cxp.id_cxp) },
        { monto: 0, id_cxc: Number(cxc.id_cxc) }, { monto: 1.001, id_cxc: Number(cxc.id_cxc) },
        { monto: 1, id_reembolso: 0 }, { monto: 1, id_nomina: 1, id_empleado: 1 },
        { monto: 1, id_reembolso: 999999 }, { monto: 1, id_reembolso: 9001, tipo_operacion: 'reembolso' },
      ]) await req('/operaciones', payload, 400);
      await req('/operaciones', { monto: 101, id_cxc: Number(cxc.id_cxc) }, 409);
    });
    await t.test('aprobar ejecuta en una llamada; método obligatorio solo al ejecutar', async () => {
      const op = await req('/operaciones', { id_cxc: Number(cxc.id_cxc), id_cxp: null, monto: 50 }, 201);
      assert.equal(op.metodo_pago, null);
      await req('/operaciones/' + op.id_operacion + '/decision', { decision: 'aprobada' }, 400);
      assert.equal((await req('/operaciones/' + op.id_operacion)).autorizacion, null);
      finalizada = await req('/operaciones/' + op.id_operacion + '/decision', { decision: 'aprobada', metodo_pago: 'transferencia' });
      assert.equal(finalizada.estado, 'ejecutada');
      assert.equal(finalizada.movimiento.monto, '50.00');
      assert.equal(finalizada.autorizacion.decision, 'aprobada');
      assert.equal((await req('/cuentas-cobrar/' + cxc.id_cxc)).saldo_pendiente, '50.00');
      await req('/operaciones/' + op.id_operacion + '/decision', { decision: 'aprobada' }, 409);
    });
    await t.test('rechazo exige motivo y no mueve caja', async () => {
      const saldo = await req('/caja/saldo');
      const op = await req('/operaciones', { id_reembolso: 9001, monto: 10 }, 201);
      await req('/operaciones/' + op.id_operacion + '/decision', { decision: 'rechazada', observacion: ' ' }, 400);
      const rechazo = await req('/operaciones/' + op.id_operacion + '/decision', { decision: 'rechazada', observacion: 'No corresponde' });
      assert.equal(rechazo.estado, 'rechazada'); assert.equal(rechazo.movimiento, null);
      assert.equal((await req('/caja/saldo')).saldo_actual, saldo.saldo_actual);
    });
    await t.test('caja insuficiente revierte autorización, movimiento y estado', async () => {
      const op = await req('/operaciones', { id_reembolso: 9001, monto: 99999999, metodo_pago: 'efectivo' }, 201);
      await req('/operaciones/' + op.id_operacion + '/decision', { decision: 'aprobada' }, 409);
      const pendiente = await req('/operaciones/' + op.id_operacion);
      assert.equal(pendiente.estado, 'pendiente'); assert.equal(pendiente.autorizacion, null); assert.equal(pendiente.movimiento, null);
    });
    await t.test('concurrencia sobre una obligación; solo se ejecuta el importe disponible', async () => {
      const body = { id_cxp: Number(cxp.id_cxp), monto: 80, metodo_pago: 'simulado' };
      const a = await req('/operaciones', body, 201), b = await req('/operaciones', body, 201);
      const send = id => fetch(base + '/operaciones/' + id + '/decision', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"decision":"aprobada"}' });
      const responses = await Promise.all([send(a.id_operacion), send(b.id_operacion)]);
      assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
      const cuenta = await req('/cuentas-pagar/' + cxp.id_cxp); assert.equal(cuenta.saldo_pendiente, '20.00');
    });
    await t.test('dos decisiones simultáneas de la misma operación no duplican movimiento', async () => {
      const op = await req('/operaciones', { id_reembolso: 9002, monto: 1, metodo_pago: 'simulado' }, 201);
      const send = () => fetch(base + '/operaciones/' + op.id_operacion + '/decision', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"decision":"aprobada"}' });
      assert.deepEqual((await Promise.all([send(), send()])).map(r => r.status).sort(), [200, 409]);
      assert.equal((await scalar('SELECT count(*)::int n FROM finanzas.movimiento_financiero WHERE id_operacion=$1', [op.id_operacion])).n, 1);
    });
    await t.test('no se ejecutan obligaciones anuladas ni caja inactiva', async () => {
      const op = await req('/operaciones', { id_cxp: Number(cxp.id_cxp), monto: 1, metodo_pago: 'simulado' }, 201);
      await db.query("UPDATE finanzas.cuenta_pagar SET estado='anulada' WHERE id_cxp=$1", [cxp.id_cxp]);
      await req('/operaciones/' + op.id_operacion + '/decision', { decision: 'aprobada' }, 409);
      await db.query("UPDATE finanzas.cuenta_pagar SET estado='parcial' WHERE id_cxp=$1", [cxp.id_cxp]);
      await db.query('UPDATE finanzas.cuenta_financiera SET activa=false');
      await req('/operaciones', { id_reembolso: 9001, monto: 1 }, 409);
      await db.query('UPDATE finanzas.cuenta_financiera SET activa=true');
    });
    await t.test('SQL impide alterar históricos, falsificar saldos o movimientos', async () => {
      await invalidTransaction('UPDATE finanzas.operacion_financiera SET monto=monto+1 WHERE id_operacion=' + finalizada.id_operacion);
      await invalidTransaction('DELETE FROM finanzas.autorizacion_financiera WHERE id_operacion=' + finalizada.id_operacion);
      await invalidTransaction('UPDATE finanzas.movimiento_financiero SET monto=monto+1 WHERE id_operacion=' + finalizada.id_operacion);
      await invalidTransaction('UPDATE finanzas.cuenta_cobrar SET saldo_pendiente=49 WHERE id_cxc=' + cxc.id_cxc);
      await invalidTransaction("INSERT INTO finanzas.cuenta_financiera(nombre) VALUES('Segunda caja')");
      await invalidTransaction("UPDATE finanzas.operacion_financiera SET estado='ejecutada',fecha_ejecucion=now() WHERE estado='pendiente'");
    });
    await t.test('Compras: factura validada, solicitud de pago, resultado y Outbox', async () => {
      const factura = { id_factura_compras: 501, id_oc: 7001, id_proveedor: 42, rut_proveedor: '76.086.428-5', folio: 1001,
        monto_neto: 100000, monto_iva: 19000, monto_total: 119000, fecha_emision: '2026-11-20',
        fecha_validacion: '2026-11-21T10:00:00-03:00', id_validador: 7 };
      const f = await req('/integracion/compras/facturas-validadas', factura, 201);
      assert.equal(f.rut_proveedor, '76086428-5');
      assert.equal(f.saldo_disponible, '119000.00');
      assert.equal(f.obligacion.monto_total, '119000.00');
      assert.equal((await req('/integracion/compras/facturas-validadas', factura, 200)).id_factura, f.id_factura);
      await req('/integracion/compras/facturas-validadas', { ...factura, id_validador: 8 }, 409);
      await req('/integracion/compras/facturas-validadas', { ...factura, id_factura_compras: 502, folio: 2, rut_proveedor: '76086428-4' }, 400);
      await req('/integracion/compras/facturas-validadas', { ...factura, id_factura_compras: 503, folio: 3, monto_total: 1 }, 400);
      await req('/integracion/compras/facturas-validadas', { ...factura, id_factura_compras: 504, folio: 4, monto_neto: 1.5 }, 400);
      await req('/integracion/compras/facturas-validadas', { ...factura, id_factura_compras: 505, folio: 5, fecha_validacion: '2026-11-21T10:00:00' }, 400);
      await req('/integracion/compras/facturas-validadas', { ...factura, id_factura_compras: 506, folio: 6, id_oc: 999999 }, 400);
      await req('/integracion/compras/facturas-validadas', { ...factura, id_factura_compras: 507, folio: 7, extra: 1 }, 400);
      await req('/integracion/compras/facturas-validadas/501');

      const solicitud = { referencia_externa: 'SP-2026-0001', id_factura_compras: 501, monto: 100000, id_solicitante: 7 };
      const s1 = await req('/integracion/compras/solicitudes-pago', solicitud, 201);
      assert.equal(s1.estado, 'pendiente');
      assert.equal(s1.referencias.id_oc, '7001');
      assert.equal((await req('/integracion/compras/solicitudes-pago', solicitud, 200)).id_operacion, s1.id_operacion);
      await req('/integracion/compras/solicitudes-pago', { ...solicitud, monto: 1 }, 409);
      await req('/integracion/compras/solicitudes-pago', { ...solicitud, referencia_externa: 'SP-2026-0002', monto: 19000.01 }, 409);
      await req('/integracion/compras/solicitudes-pago', { ...solicitud, referencia_externa: 'SP-2026-0003', id_factura_compras: 999 }, 404);
      await req('/integracion/compras/solicitudes-pago', { ...solicitud, referencia_externa: 'con espacio' }, 400);

      await req('/operaciones/' + s1.id_operacion + '/decision', { decision: 'aprobada', metodo_pago: 'transferencia' });
      const r1 = await req('/integracion/compras/solicitudes-pago/SP-2026-0001');
      assert.equal(r1.estado, 'ejecutada');
      assert.equal(r1.movimiento.tipo_flujo, 'egreso');
      assert.equal(r1.obligacion.saldo_pendiente, '19000.00');

      const { eventos } = await req('/eventos?destinatario=compras&limite=500');
      const propios = eventos.filter(e => e.datos.solicitud?.referencia_externa === 'SP-2026-0001');
      assert.deepEqual(propios.map(e => e.tipo), ['pago.solicitado', 'pago.ejecutado']);
      assert.equal(propios[1].datos.id_operacion, s1.id_operacion);
      await req('/eventos?destinatario=otro', undefined, 400);
      await invalidTransaction('UPDATE finanzas.factura_proveedor SET folio=9');
      await invalidTransaction("UPDATE finanzas.evento_outbox SET payload='{}'");
    });
    await t.test('adaptador HTTP comprueba existencia, habilitación y contrato; fallo cerrado', async () => {
      const { ConfigService } = require('@nestjs/config');
      const { DataSource } = require('typeorm');
      const { IntegracionExternaService } = require('../dist/Finanzas/v2/integracion-externa.service');
      const { crearAdaptadoresReferencias } = require('../dist/Finanzas/v2/integraciones/adaptadores');
      const { FinanzasV2Service } = require('../dist/Finanzas/v2/finanzas-v2.service');
      const orm = new DataSource({ type: 'postgres', host: db.host, port: db.port,
        database: db.database, username: db.user, password: db.password, schema: 'finanzas' });
      const server = http.createServer((r, s) => {
        s.setHeader('Content-Type', 'application/json');
        if (r.url === '/404') { s.statusCode = 404; return s.end('{}'); }
        if (r.url === '/500') { s.statusCode = 500; return s.end('{}'); }
        s.end(JSON.stringify({ id: r.url.slice(1), habilitada: r.url !== '/2' }));
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const url = 'http://127.0.0.1:' + server.address().port;
      const config = new ConfigService({ INTEGRATION_MODE: 'http', INTEGRATION_VENTA_ADAPTER: 'http-bridge', INTEGRATION_VENTA_URL: url });
      const service = new IntegracionExternaService(config, crearAdaptadoresReferencias(config));
      try {
        await orm.initialize();
        const finanzas = new FinanzasV2Service(orm, service);
        assert.equal((await scalar('SELECT count(*)::int n FROM finanzas.cuenta_cobrar WHERE id_venta=1')).n, 0);
        const cuenta = await finanzas.crearCuenta('cobrar', { id_venta: 1, monto_total: 100 });
        assert.equal(cuenta.id_venta, '1');
        await assert.rejects(() => service.validar('venta', '2'), e => e.getStatus() === 409);
        await assert.rejects(() => service.validar('venta', '404'), e => e.getStatus() === 400);
        await assert.rejects(() => service.validar('venta', '500'), e => e.getStatus() === 503);
        await assert.rejects(() => service.validar('reembolso', '1'), e => e.getStatus() === 503);
      } finally {
        if (orm.isInitialized) await orm.destroy();
        await new Promise(resolve => server.close(resolve));
      }
      await assert.rejects(() => service.validar('venta', '1'), e => e.getStatus() === 503);
    });
  } finally { await db.end(); }
});
