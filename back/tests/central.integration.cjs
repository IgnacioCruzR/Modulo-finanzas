const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const http = require('node:http');
const { prepararPagoPostventa } = require('./postventa-qa.cjs');
if (process.env.FINANZAS_TEST_ISOLATED !== '1' || process.env.DB_NAME !== 'erp_local' || !['db', '127.0.0.1'].includes(process.env.DB_HOST)) throw new Error('Esta suite solo admite PostgreSQL efímero.');
const db = new Client({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, port: Number(process.env.DB_PORT ?? 5432) });
const base = `http://127.0.0.1:${process.env.PORT ?? 3000}/api/finanzas`;
const autorizacion = { Authorization: `Bearer ${process.env.FINANZAS_TEST_TOKEN}` };
async function req(path, body, status = 200) {
  const r = await fetch(base + path, body === undefined ? { headers: autorizacion } : {
    method: 'POST', headers: { ...autorizacion, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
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
    await t.test('preserva historial, saldo y las FK internas con las migraciones hasta la 14', async () => {
      assert.equal((await scalar("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='finanzas' AND table_type='BASE TABLE'")).n, 16);
      assert.equal((await scalar("SELECT count(*)::int n FROM pg_constraint WHERE connamespace='finanzas'::regnamespace AND contype='f'")).n, 17);
      assert.equal((await scalar('SELECT saldo_actual FROM finanzas.v_saldo_caja')).saldo_actual, '10030000.00');
      assert.equal((await scalar('SELECT count(*)::int n FROM finanzas.operacion_financiera')).n, 4);
      // 06 quitó terceros y cuotas de las seis tablas centrales. Las tablas de integración (08, 09)
      // guardan id_proveedor e id_cliente como referencias lógicas acordadas en sus contratos.
      assert.equal((await scalar(`SELECT count(*)::int n FROM information_schema.columns WHERE table_schema='finanzas'
        AND table_name IN ('cuenta_cobrar','cuenta_pagar','operacion_financiera','autorizacion_financiera','movimiento_financiero','cuenta_financiera')
        AND column_name IN ('id_cliente','id_proveedor','cantidad_cuotas')`)).n, 0);
      const salud = await req('/salud');
      assert.equal(salud.modo, 'transaccional');
      assert.equal(salud.integracion_compras, 'activa');
      assert.equal(salud.integracion_ecommerce, 'activa');
      assert.equal(salud.autenticacion, 'jwt');
      assert.equal((await fetch(base + '/operaciones')).status, 401);
      await req('/pagos', undefined, 404);
      await req('/operaciones/1/ejecutar', {}, 404);
    });
    await t.test('dashboard agrupa los últimos doce meses y suma solo movimientos de caja', async () => {
      const resumen = await req('/dashboard');
      const { ingresos, egresos, flujo_neto, meses } = resumen;
      const { mes, mes_historico } = await scalar(`SELECT to_char(NOW() AT TIME ZONE 'America/Santiago', 'YYYY-MM') AS mes,
        to_char((NOW() AT TIME ZONE 'America/Santiago') - INTERVAL '4 months', 'YYYY-MM') AS mes_historico`);
      assert.equal(ingresos, '150000.00');
      assert.equal(egresos, '120000.00');
      assert.equal(flujo_neto, '30000.00');
      assert.equal(meses.length, 12);
      assert.equal(new Set(meses.map(item => item.mes)).size, 12);
      assert.deepEqual(meses.at(-1), { mes, ingresos: '100000.00', egresos });
      assert.deepEqual(meses.at(-5), { mes: mes_historico, ingresos: '50000.00', egresos: '0' });
      assert.ok(meses.filter(item => item.mes !== mes && item.mes !== mes_historico)
        .every(item => item.ingresos === '0' && item.egresos === '0'));
      assert.equal(resumen.saldo_actual, (await req('/caja/saldo')).saldo_actual);
      assert.equal(resumen.por_cobrar, '0');
      assert.equal(resumen.por_pagar, '180000.00');
      assert.equal(resumen.operaciones_pendientes, 0);
      for (const periodo of [6, 12]) {
        assert.deepEqual(await req('/dashboard?meses=' + periodo), { ...resumen, meses: meses.slice(-periodo) });
      }
      assert.deepEqual(await req('/dashboard?meses=3'), {
        ...resumen, ingresos: '100000.00', flujo_neto: '-20000.00', meses: meses.slice(-3),
      });
      for (const filtro of ['', '0', '4', '13', '3&meses=6']) await req('/dashboard?meses=' + filtro, undefined, 400);
    });
    await t.test('las seis PK y las cinco FK centrales tienen las columnas y destinos correctos y están validadas', async () => {
      const centrales = ['cuenta_cobrar', 'cuenta_pagar', 'operacion_financiera', 'autorizacion_financiera', 'movimiento_financiero', 'cuenta_financiera'];
      const { rows } = await db.query(`
        SELECT t.relname AS tabla, c.contype AS tipo, c.convalidated AS validada,
          ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(id, pos)
                JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.id ORDER BY k.pos) AS columnas,
          n.nspname AS esquema_destino, r.relname AS destino,
          ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(id, pos)
                JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.id ORDER BY k.pos) AS columnas_destino
        FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid
        LEFT JOIN pg_class r ON r.oid=c.confrelid LEFT JOIN pg_namespace n ON n.oid=r.relnamespace
        WHERE c.connamespace='finanzas'::regnamespace AND t.relname=ANY($1::text[])
          AND (c.contype='p' OR (c.contype='f' AND r.relname=ANY($1::text[])))`, [centrales]);
      assert.equal(rows.length, 11);
      assert.ok(rows.every(r => r.validada));
      assert.deepEqual(rows.filter(r => r.tipo === 'p').map(r => `${r.tabla}.${r.columnas.join(',')}`).sort(), [
        'cuenta_cobrar.id_cxc', 'cuenta_pagar.id_cxp', 'operacion_financiera.id_operacion',
        'autorizacion_financiera.id_autorizacion', 'movimiento_financiero.id_mov_fin', 'cuenta_financiera.id_cuenta',
      ].sort());
      assert.deepEqual(rows.filter(r => r.tipo === 'f').map(r => `${r.tabla}.${r.columnas.join(',')}->${r.esquema_destino}.${r.destino}.${r.columnas_destino.join(',')}`).sort(), [
        'operacion_financiera.id_cxc->finanzas.cuenta_cobrar.id_cxc',
        'operacion_financiera.id_cxp->finanzas.cuenta_pagar.id_cxp',
        'autorizacion_financiera.id_operacion->finanzas.operacion_financiera.id_operacion',
        'movimiento_financiero.id_operacion->finanzas.operacion_financiera.id_operacion',
        'movimiento_financiero.id_cuenta->finanzas.cuenta_financiera.id_cuenta',
      ].sort());
    });
    await t.test('PostgreSQL rechaza PK duplicadas y referencias huérfanas en las cinco FK centrales', async () => {
      const casos = [
        ["INSERT INTO finanzas.cuenta_cobrar(id_cxc,id_venta,monto_total,saldo_pendiente) OVERRIDING SYSTEM VALUE SELECT id_cxc,9000001,1,1 FROM finanzas.cuenta_cobrar LIMIT 1", '23505'],
        ["INSERT INTO finanzas.operacion_financiera(id_cxc,monto) VALUES(9223372036854775807,1)", '23503'],
        ["INSERT INTO finanzas.operacion_financiera(id_cxp,monto) VALUES(9223372036854775807,1)", '23503'],
        ["INSERT INTO finanzas.autorizacion_financiera(id_operacion,id_autorizador,decision) VALUES(9223372036854775807,1,'aprobada')", '23503'],
        ["INSERT INTO finanzas.movimiento_financiero(id_operacion,id_cuenta,tipo_flujo,monto) VALUES(9223372036854775807,1,'ingreso',1)", '23503'],
        ["WITH o AS (INSERT INTO finanzas.operacion_financiera(id_cxp,monto) SELECT id_cxp,1 FROM finanzas.cuenta_pagar WHERE id_oc=75 RETURNING id_operacion) INSERT INTO finanzas.movimiento_financiero(id_operacion,id_cuenta,tipo_flujo,monto) SELECT id_operacion,2,'egreso',1 FROM o", '23503'],
      ];
      for (const [sql, codigo] of casos) {
        await db.query('BEGIN');
        try { await assert.rejects(db.query(sql), e => e.code === codigo); }
        finally { await db.query('ROLLBACK'); }
      }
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
        { monto: 1, id_reembolso: 9001, tipo_operacion: 'reembolso' },
      ]) await req('/operaciones', payload, 400);
      await req('/operaciones', { monto: 1, id_reembolso: 999999 }, 404);
      await req('/operaciones', { monto: 101, id_cxc: Number(cxc.id_cxc) }, 409);
    });
    await t.test('aprobar ejecuta en una llamada; método obligatorio solo al ejecutar', async () => {
      const resumenAntes = await req('/dashboard');
      const op = await req('/operaciones', { id_cxc: Number(cxc.id_cxc), id_cxp: null, monto: 50 }, 201);
      assert.equal(op.metodo_pago, null);
      assert.deepEqual(await req('/dashboard'), { ...resumenAntes, operaciones_pendientes: resumenAntes.operaciones_pendientes + 1 });
      await req('/operaciones/' + op.id_operacion + '/decision', { decision: 'aprobada' }, 400);
      assert.equal((await req('/operaciones/' + op.id_operacion)).autorizacion, null);
      finalizada = await req('/operaciones/' + op.id_operacion + '/decision', { decision: 'aprobada', metodo_pago: 'transferencia' });
      assert.equal(finalizada.estado, 'ejecutada');
      assert.equal(finalizada.movimiento.monto, '50.00');
      assert.equal(finalizada.autorizacion.decision, 'aprobada');
      assert.equal((await req('/cuentas-cobrar/' + cxc.id_cxc)).saldo_pendiente, '50.00');
      const resumenDespues = await req('/dashboard');
      assert.equal(resumenDespues.ingresos, '150050.00');
      assert.equal(resumenDespues.egresos, resumenAntes.egresos);
      assert.equal(resumenDespues.flujo_neto, '30050.00');
      assert.equal(resumenDespues.saldo_actual, '10030050.00');
      assert.equal(resumenDespues.por_cobrar, '50.00');
      assert.equal(resumenDespues.por_pagar, resumenAntes.por_pagar);
      assert.equal(resumenDespues.operaciones_pendientes, resumenAntes.operaciones_pendientes);
      await req('/operaciones/' + op.id_operacion + '/decision', { decision: 'aprobada' }, 409);
    });
    await t.test('rechazo exige motivo y no mueve caja', async () => {
      await prepararPagoPostventa(base);
      const saldo = await req('/caja/saldo');
      const resumenAntes = await req('/dashboard');
      const op = await req('/operaciones', { id_reembolso: 9101, monto: 10 }, 201);
      assert.deepEqual(await req('/dashboard'), { ...resumenAntes, operaciones_pendientes: resumenAntes.operaciones_pendientes + 1 });
      await req('/operaciones/' + op.id_operacion + '/decision', { decision: 'rechazada', observacion: ' ' }, 400);
      const rechazo = await req('/operaciones/' + op.id_operacion + '/decision', { decision: 'rechazada', observacion: 'No corresponde' });
      assert.equal(rechazo.estado, 'rechazada'); assert.equal(rechazo.movimiento, null);
      assert.equal((await req('/caja/saldo')).saldo_actual, saldo.saldo_actual);
      assert.deepEqual(await req('/dashboard'), resumenAntes);
    });
    await t.test('caja insuficiente revierte autorización, movimiento y estado', async () => {
      const cxpGrande = await req('/cuentas-pagar', { id_oc: 8004, monto_total: 99999999 }, 201);
      const op = await req('/operaciones', { id_cxp: Number(cxpGrande.id_cxp), monto: 99999999, metodo_pago: 'efectivo' }, 201);
      await req('/operaciones/' + op.id_operacion + '/decision', { decision: 'aprobada' }, 409);
      const pendiente = await req('/operaciones/' + op.id_operacion);
      assert.equal(pendiente.estado, 'pendiente'); assert.equal(pendiente.autorizacion, null); assert.equal(pendiente.movimiento, null);
    });
    await t.test('concurrencia sobre una obligación; solo se ejecuta el importe disponible', async () => {
      const body = { id_cxp: Number(cxp.id_cxp), monto: 80, metodo_pago: 'simulado' };
      const a = await req('/operaciones', body, 201), b = await req('/operaciones', body, 201);
      const send = id => fetch(base + '/operaciones/' + id + '/decision', { method: 'POST', headers: { ...autorizacion, 'Content-Type': 'application/json' }, body: '{"decision":"aprobada"}' });
      const responses = await Promise.all([send(a.id_operacion), send(b.id_operacion)]);
      assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
      const cuenta = await req('/cuentas-pagar/' + cxp.id_cxp); assert.equal(cuenta.saldo_pendiente, '20.00');
    });
    await t.test('dos decisiones simultáneas de la misma operación no duplican movimiento', async () => {
      const op = await req('/operaciones', { id_reembolso: 9103, monto: 1, metodo_pago: 'simulado' }, 201);
      const send = () => fetch(base + '/operaciones/' + op.id_operacion + '/decision', { method: 'POST', headers: { ...autorizacion, 'Content-Type': 'application/json' }, body: '{"decision":"aprobada"}' });
      assert.deepEqual((await Promise.all([send(), send()])).map(r => r.status).sort(), [200, 409]);
      assert.equal((await scalar('SELECT count(*)::int n FROM finanzas.movimiento_financiero WHERE id_operacion=$1', [op.id_operacion])).n, 1);
    });
    await t.test('no se ejecutan obligaciones anuladas ni caja inactiva', async () => {
      const op = await req('/operaciones', { id_cxp: Number(cxp.id_cxp), monto: 1, metodo_pago: 'simulado' }, 201);
      await db.query("UPDATE finanzas.cuenta_pagar SET estado='anulada' WHERE id_cxp=$1", [cxp.id_cxp]);
      await req('/operaciones/' + op.id_operacion + '/decision', { decision: 'aprobada' }, 409);
      await db.query("UPDATE finanzas.cuenta_pagar SET estado='parcial' WHERE id_cxp=$1", [cxp.id_cxp]);
      await db.query('UPDATE finanzas.cuenta_financiera SET activa=false');
      await req('/operaciones', { id_reembolso: 9104, monto: 1 }, 409);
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
    await t.test('E-Commerce: cobros con tarjeta y transferencia, idempotencia, reglas y Outbox', async () => {
      const { randomUUID } = require('node:crypto');
      const ruta = '/integracion/ecommerce/cobros';
      const evento = datos => ({ id_evento: randomUUID(), tipo: 'cobro.confirmado', version: 1, fecha: '2026-12-01T10:00:05-03:00',
        fuente: 'ecommerce', datos: { id_cliente: 55, estado_pago: 'pagada', fecha_confirmacion: '2026-12-01T09:58:00-03:00', ...datos } });
      const movimientos = async id => (await scalar('SELECT count(*)::int n FROM finanzas.movimiento_financiero WHERE id_operacion=$1', [id])).n;
      // Error estructurado del contrato (§4): estado HTTP y código estable.
      const falla = async (path, body, status, codigo) => {
        const r = await req(path, body, status);
        assert.equal(r.codigo, codigo, JSON.stringify(r));
        assert.equal(r.statusCode, status);
        assert.ok(r.error && r.message, JSON.stringify(r));
      };

      // Tarjeta: se autoriza y ejecuta al recibirla, con movimiento de ingreso.
      const saldo0 = Number((await req('/caja/saldo')).saldo_actual);
      const tarjeta = evento({ id_venta: 7010, id_pedido: 97010, id_pago: 'PAY-T-7010', monto_total: 45990, metodo_pago: 'tarjeta', referencia_transaccion: 'TRX-T1' });
      const r1 = await req(ruta, tarjeta, 201);
      assert.equal(r1.estado, 'ejecutada');
      assert.equal(r1.origen, 'cobro');
      assert.equal(r1.movimiento.tipo_flujo, 'ingreso');
      assert.equal(r1.obligacion.estado, 'pagada');
      assert.equal(r1.referencias.id_venta, '7010');
      assert.equal(r1.autorizacion.id_autorizador, '1');
      assert.equal(r1.cobro.estado_autorizacion, 'autorizada');
      assert.equal(r1.cobro.ingreso_registrado, true);
      assert.equal(r1.cobro.id_mov_fin, r1.movimiento.id_mov_fin);
      assert.equal(r1.cobro.id_pago, 'PAY-T-7010');
      assert.equal(r1.cobro.id_pedido, '97010');
      assert.equal(r1.cobro.id_evento_origen, tarjeta.id_evento);
      assert.equal(r1.cobro.motivo_rechazo, null);
      assert.equal(Number((await req('/caja/saldo')).saldo_actual), saldo0 + 45990);

      // Reenvío del mismo id_pago (aunque cambie id_evento): 200, sin segundo movimiento.
      assert.equal((await req(ruta, { ...tarjeta, id_evento: randomUUID() }, 200)).id_operacion, r1.id_operacion);
      assert.equal(await movimientos(r1.id_operacion), 1);
      assert.equal(Number((await req('/caja/saldo')).saldo_actual), saldo0 + 45990);
      assert.deepEqual(await req(ruta + '/PAY-T-7010'), r1);                              // POST y GET: mismo formato
      await falla(ruta, evento({ ...tarjeta.datos, monto_total: 1 }), 409, 'ID_PAGO_REUTILIZADO');
      await falla(ruta, evento({ ...tarjeta.datos, id_pago: 'PAY-T-7010-B' }), 409, 'VENTA_YA_COBRADA');

      // Transferencia: queda pendiente hasta la decisión del analista.
      const transferencia = evento({ id_venta: 7011, id_pedido: 97011, id_pago: 'PAY-X-7011', monto_total: 30000, metodo_pago: 'transferencia', referencia_transaccion: 'TRX-X1' });
      const r2 = await req(ruta, transferencia, 201);
      assert.equal(r2.estado, 'pendiente');
      assert.equal(r2.autorizacion, null);
      assert.equal(r2.movimiento, null);
      assert.equal(r2.cobro.estado_autorizacion, 'pendiente');
      assert.equal(r2.cobro.ingreso_registrado, false);
      assert.equal(r2.cobro.id_mov_fin, null);
      await falla(ruta, evento({ ...transferencia.datos, id_pago: 'PAY-X-7011-DUP' }), 409, 'VENTA_YA_COBRADA'); // cobro vigente

      const bandeja = await req('/cobros-ecommerce?estado=pendiente&metodo_pago=transferencia');
      assert.ok(bandeja.some(c => c.cobro.id_pago === 'PAY-X-7011'));
      assert.ok(!bandeja.some(c => c.cobro.id_pago === 'PAY-T-7010'));
      assert.deepEqual((await req('/cobros-ecommerce?pedido=97010')).map(c => c.cobro.id_pago), ['PAY-T-7010']);
      await falla('/cobros-ecommerce?estado=ejecutada', undefined, 400, 'FORMATO_INVALIDO');

      // Rechazo: sin movimiento, con motivo; el id_pago anterior siempre devuelve el rechazo.
      await req('/operaciones/' + r2.id_operacion + '/decision', { decision: 'rechazada', observacion: 'Transferencia no encontrada en cartola' });
      const rechazado = await req(ruta + '/PAY-X-7011');
      assert.equal(rechazado.cobro.estado_autorizacion, 'rechazada');
      assert.equal(rechazado.cobro.motivo_rechazo, 'Transferencia no encontrada en cartola');
      assert.equal(rechazado.cobro.ingreso_registrado, false);
      assert.equal((await req(ruta, transferencia, 200)).cobro.estado_autorizacion, 'rechazada');

      // Un pedido no puede asociarse a otra venta (disparador de 09/10, código en el HINT); no deja cuenta creada.
      await falla(ruta, evento({ id_venta: 7012, id_pedido: 97011, id_pago: 'PAY-X-7012-P', monto_total: 30000, metodo_pago: 'transferencia', referencia_transaccion: 'TRX-P' }), 409, 'PEDIDO_CON_OTRA_VENTA');
      assert.equal((await scalar('SELECT count(*)::int n FROM finanzas.cuenta_cobrar WHERE id_venta=7012')).n, 0);

      // Nuevo cobro tras el rechazo, con otro id_pago; el analista lo aprueba.
      const r3 = await req(ruta, evento({ ...transferencia.datos, id_pago: 'PAY-X-7011-B', referencia_transaccion: 'TRX-X2' }), 201);
      assert.equal((await req('/operaciones/' + r3.id_operacion + '/decision', { decision: 'aprobada' })).estado, 'ejecutada');
      const aprobado = await req(ruta + '/PAY-X-7011-B');
      assert.equal(aprobado.cobro.estado_autorizacion, 'autorizada');
      assert.equal(aprobado.cobro.ingreso_registrado, true);
      assert.equal(aprobado.obligacion.estado, 'pagada');
      assert.equal(aprobado.movimiento.tipo_flujo, 'ingreso');

      // Sin pagos parciales: si la cuenta existe, el cobro debe ser por su total.
      await req('/cuentas-cobrar', { id_venta: 7012, monto_total: 50000 }, 201);
      const parcial = evento({ id_venta: 7012, id_pedido: 97012, id_pago: 'PAY-X-7012', monto_total: 40000, metodo_pago: 'transferencia', referencia_transaccion: 'TRX-Z' });
      await falla(ruta, parcial, 409, 'COBRO_PARCIAL');
      // Una cuenta anulada no recibe cobros.
      await db.query("UPDATE finanzas.cuenta_cobrar SET estado='anulada' WHERE id_venta=7012");
      await falla(ruta, evento({ ...parcial.datos, id_pago: 'PAY-X-7012-A', monto_total: 50000 }), 409, 'VENTA_ANULADA');

      // Validaciones de entrada y consultas.
      await falla(ruta, evento({ ...transferencia.datos, id_venta: 999999, id_pago: 'PAY-404' }), 400, 'VENTA_INEXISTENTE');
      await falla(ruta, evento({ ...transferencia.datos, id_pago: 'PAY-E', estado_pago: 'pendiente' }), 400, 'ESTADO_PAGO_NO_CONFIRMADO');
      await falla(ruta, evento({ ...transferencia.datos, id_pago: 'PAY-R', estado_pago: 'revision' }), 400, 'ESTADO_PAGO_NO_CONFIRMADO');
      await falla(ruta, evento({ ...transferencia.datos, id_pago: 'PAY-R2', estado_pago: 'revision', monto_total: 1.5 }), 400, 'FORMATO_INVALIDO');
      await falla(ruta, evento({ ...transferencia.datos, id_pago: 'PAY-M', metodo_pago: 'efectivo' }), 400, 'FORMATO_INVALIDO');
      await falla(ruta, evento({ ...transferencia.datos, id_pago: 'PAY-F', fecha_confirmacion: '2999-01-01T00:00:00Z' }), 400, 'FORMATO_INVALIDO');
      await falla(ruta, { ...evento({ ...transferencia.datos, id_pago: 'PAY-X' }), extra: 1 }, 400, 'FORMATO_INVALIDO');
      await falla(ruta + '/NO-EXISTE', undefined, 404, 'COBRO_NO_ENCONTRADO');
      await falla(ruta + '/con%20espacio', undefined, 400, 'FORMATO_INVALIDO');
      // El resto de la API conserva su formato de error, sin `codigo`.
      assert.equal((await req('/cuentas-cobrar/999999', undefined, 404)).codigo, undefined);

      // Outbox: cada notificación a Ventas trae el bloque `cobro` con el estado de ESE evento (10).
      const { eventos } = await req('/eventos?destinatario=ventas&limite=500');
      const de = ref => eventos.filter(e => e.datos.solicitud?.referencia_externa === ref);
      const [solicitadoT, ejecutadoT] = de('PAY-T-7010');
      assert.deepEqual(de('PAY-T-7010').map(e => e.tipo), ['pago.solicitado', 'pago.ejecutado']);
      assert.equal(solicitadoT.datos.cobro.estado_autorizacion, 'pendiente');
      assert.equal(solicitadoT.datos.cobro.ingreso_registrado, false);
      assert.equal(solicitadoT.datos.cobro.id_mov_fin, null);
      assert.equal(ejecutadoT.datos.cobro.estado_autorizacion, 'autorizada');
      assert.equal(ejecutadoT.datos.cobro.ingreso_registrado, true);
      assert.equal(ejecutadoT.datos.cobro.id_mov_fin, r1.movimiento.id_mov_fin);
      assert.deepEqual(ejecutadoT.datos, r1);                                             // notificación = respuesta de la API
      const rechazoX = de('PAY-X-7011');
      assert.deepEqual(rechazoX.map(e => e.tipo), ['pago.solicitado', 'pago.rechazado']);
      assert.equal(rechazoX[1].datos.cobro.estado_autorizacion, 'rechazada');
      assert.equal(rechazoX[1].datos.cobro.motivo_rechazo, 'Transferencia no encontrada en cartola');
      assert.deepEqual(de('PAY-X-7011-B').map(e => e.tipo), ['pago.solicitado', 'pago.ejecutado']);
      // Un cobro creado directamente en Finanzas (venta 7001) notifica con cobro = null.
      const manual = eventos.filter(e => e.datos.solicitud === null && e.datos.referencias.id_venta === '7001');
      assert.ok(manual.length > 0 && manual.every(e => e.datos.cobro === null));
      // Compras no recibe la clave `cobro`.
      const compras = (await req('/eventos?destinatario=compras&limite=500')).eventos;
      assert.ok(compras.length > 0 && compras.every(e => !('cobro' in e.datos)));
      await invalidTransaction('UPDATE finanzas.cobro_ecommerce SET id_cliente=1');
      await invalidTransaction('DELETE FROM finanzas.cobro_ecommerce');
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
      const config = new ConfigService({
        INTEGRATION_MODE: 'http', INTEGRATION_VENTA_ADAPTER: 'http-bridge', INTEGRATION_VENTA_URL: url,
        INTEGRATION_REEMBOLSO_ADAPTER: 'pendiente',
      });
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
