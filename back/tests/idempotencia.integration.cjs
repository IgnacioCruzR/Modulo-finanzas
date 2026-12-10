require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { IdempotenciaService } = require('../dist/Finanzas/v2/idempotencia/idempotencia.service');
if (process.env.FINANZAS_TEST_ISOLATED !== '1' || process.env.DB_NAME !== 'erp_local' || process.env.DB_HOST !== 'db') throw new Error('Solo se permite la base efímera de la suite.');
const db = new DataSource({ type: 'postgres', host: 'db', database: 'erp_local', username: process.env.DB_USER, password: process.env.DB_PASSWORD });
const base = 'http://127.0.0.1:3000/api/finanzas';
const fetch = require('./auth-helper.cjs').crearFetchAutenticado(base);
const factura = { id_factura_compras: 14001, id_oc: 8008, id_proveedor: 42, rut_proveedor: '76086428-5', folio: 14001,
  monto_neto: 1000, monto_iva: 190, monto_total: 1190, fecha_emision: '2026-12-01', fecha_validacion: '2026-12-01T10:00:00Z', id_validador: 7 };
const solicitud = { referencia_externa: 'US14-PAGO', id_factura_compras: 14001, monto: 100, metodo_pago: 'transferencia', descripcion: 'US14', id_solicitante: 7 };
const cobro = { id_evento: '01401401-1401-4401-8401-014014014001', tipo: 'cobro.confirmado', version: 1,
  fecha: '2026-12-01T10:00:05Z', fuente: 'ecommerce', datos: { id_venta: 7009, id_pedido: 147009, id_cliente: 55,
    id_pago: 'US14-COBRO', monto_total: 100, metodo_pago: 'tarjeta', estado_pago: 'pagada',
    fecha_confirmacion: '2026-12-01T10:00:00Z', referencia_transaccion: 'US14-TRX' } };
async function req(ruta, cuerpo) {
  const r = await fetch(base + ruta, cuerpo === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
  return { status: r.status, datos: await r.json() };
}
const evento = (emisor, clave) => req('/eventos-recibidos/' + emisor + '/' + encodeURIComponent(clave));
const cuenta = async (tabla, filtro = '') => (await db.query(`SELECT count(*)::int AS n FROM finanzas.${tabla} ${filtro}`))[0].n;

test(process.env.US14_TRAS_REINICIO ? 'US14: recuperación después de reiniciar NestJS' : 'US14: persistencia, conflictos, concurrencia y fallos', async t => {
  await db.initialize();
  try {
    if (process.env.US14_TRAS_REINICIO) {
      const antes = await cuenta('movimiento_financiero');
      const original = (await evento('ecommerce', cobro.id_evento)).datos;
      const repetido = await req('/integracion/ecommerce/cobros', cobro);
      assert.equal(repetido.status, 200, JSON.stringify(repetido));
      assert.equal(repetido.datos.id_operacion, original.id_operacion);
      assert.equal(await cuenta('movimiento_financiero'), antes);
      assert.equal((await req('/integracion/compras/facturas-validadas', factura)).status, 200);
      assert.equal((await req('/integracion/compras/solicitudes-pago', solicitud)).status, 200);
      assert.equal((await evento('compras', 'solicitud:US14-PAGO')).datos.id_operacion,
        (await req('/integracion/compras/solicitudes-pago/US14-PAGO')).datos.id_operacion);
      return;
    }
    await t.test('factura y solicitud concurrentes recuperan el mismo resultado; cambian todos los campos relevantes -> 409', async () => {
      const facturas = await Promise.all(Array.from({ length: 6 }, () => req('/integracion/compras/facturas-validadas', factura)));
      assert.deepEqual(facturas.map(r => r.status).sort(), [200,200,200,200,200,201]);
      assert.equal(new Set(facturas.map(r => r.datos.id_factura)).size, 1);
      const pagos = await Promise.all(Array.from({ length: 6 }, () => req('/integracion/compras/solicitudes-pago', solicitud)));
      assert.deepEqual(pagos.map(r => r.status).sort(), [200,200,200,200,200,201]);
      assert.equal(new Set(pagos.map(r => r.datos.id_operacion)).size, 1);
      for (const cambio of [{ metodo_pago: 'efectivo' }, { descripcion: 'diferente' }, { id_solicitante: 8 }, { monto: 101 }]) {
        assert.equal((await req('/integracion/compras/solicitudes-pago', { ...solicitud, ...cambio })).status, 409);
      }
      assert.equal((await req('/integracion/compras/facturas-validadas', { ...factura, id_factura_compras: 14002 })).status, 409);
      const recepcion = (await evento('compras', 'solicitud:US14-PAGO')).datos;
      assert.equal(recepcion.id_operacion, pagos[0].datos.id_operacion);
      assert.equal(recepcion.id_cxp, pagos[0].datos.referencias.id_cxp);
      assert.equal(recepcion.id_mov_fin, null);
    });
    await t.test('mismo pago con eventos diferentes y concurrentes genera un solo ingreso; cada evento aceptado se conserva', async () => {
      const antes = await cuenta('movimiento_financiero');
      const eventos = [cobro, ...Array.from({ length: 5 }, () => ({ ...cobro, id_evento: randomUUID() }))];
      const respuestas = await Promise.all(eventos.map(e => req('/integracion/ecommerce/cobros', e)));
      assert.deepEqual(respuestas.map(r => r.status).sort(), [200,200,200,200,200,201]);
      assert.equal(new Set(respuestas.map(r => r.datos.id_operacion)).size, 1);
      assert.equal(await cuenta('movimiento_financiero'), antes + 1);
      for (const e of eventos) {
        const registro = await evento('ecommerce', e.id_evento);
        assert.equal(registro.status, 200);
        assert.equal(registro.datos.id_operacion, respuestas[0].datos.id_operacion);
        assert.equal(registro.datos.id_mov_fin, respuestas[0].datos.movimiento.id_mov_fin);
      }
      // Orden de las propiedades JSON irrelevante.
      assert.equal((await req('/integracion/ecommerce/cobros', Object.fromEntries(Object.entries(cobro).reverse()))).status, 200);
      assert.equal((await req('/integracion/ecommerce/cobros', { ...cobro, fecha: '2026-12-01T10:01:00Z' })).status, 409);
      assert.equal((await req('/integracion/ecommerce/cobros', { ...cobro, id_evento: randomUUID(), datos: { ...cobro.datos, fecha_confirmacion: '2026-12-01T09:00:00Z' } })).status, 409);
      assert.equal((await req('/integracion/ecommerce/cobros', { ...cobro, datos: { ...cobro.datos, id_pago: 'US14-OTRO' } })).status, 409);
      assert.equal(await cuenta('movimiento_financiero'), antes + 1);
    });
    await t.test('fallo tras escribir efectos y fallo al confirmar revierten efectos e inbox; el reintento funciona', async () => {
      const servicio = new IdempotenciaService(db);
      const entrada = { emisor: 'compras', tipo: 'pago.solicitado', claveEvento: 'US14-FALLO', claveNegocio: 'US14-FALLO', evento: { monto: 1 }, negocio: { monto: 1 } };
      const operaciones = await cuenta('operacion_financiera');
      const recepciones = await cuenta('evento_recibido');
      const movimientos = await cuenta('movimiento_financiero');
      const autorizaciones = await cuenta('autorizacion_financiera');
      const outbox = await cuenta('evento_outbox');
      const saldo = (await db.query('SELECT saldo_actual FROM finanzas.v_saldo_caja'))[0].saldo_actual;
      const ejecutar = async m => {
        const [o] = await m.query(`INSERT INTO finanzas.operacion_financiera(id_cxp,monto,metodo_pago)
          SELECT id_cxp,1,'simulado' FROM finanzas.cuenta_pagar WHERE id_oc=$1 RETURNING id_operacion`, [factura.id_oc]);
        return { creado: true, datos: o };
      };
      await assert.rejects(servicio.procesar(entrada, async m => {
        const resultado = await ejecutar(m);
        await m.query('SELECT finanzas.decidir_operacion($1,1,true)', [resultado.datos.id_operacion]);
        throw new Error('Fallo inyectado antes de confirmar');
      }), /Fallo inyectado/);
      assert.equal(await cuenta('operacion_financiera'), operaciones);
      assert.equal(await cuenta('evento_recibido'), recepciones);
      assert.equal(await cuenta('movimiento_financiero'), movimientos);
      assert.equal(await cuenta('autorizacion_financiera'), autorizaciones);
      assert.equal(await cuenta('evento_outbox'), outbox);
      assert.equal((await db.query('SELECT saldo_actual FROM finanzas.v_saldo_caja'))[0].saldo_actual, saldo);
      // El callback termina y se inserta el resultado, pero el trigger diferido aborta COMMIT.
      await assert.rejects(servicio.procesar(entrada, async m => {
        const resultado = await ejecutar(m);
        await m.query("UPDATE finanzas.operacion_financiera SET estado='ejecutada',fecha_ejecucion=now() WHERE id_operacion=$1", [resultado.datos.id_operacion]);
        return resultado;
      }));
      assert.equal(await cuenta('operacion_financiera'), operaciones);
      assert.equal(await cuenta('evento_recibido'), recepciones);
      const r = await servicio.procesar(entrada, ejecutar);
      assert.equal(r.creado, true);
      const repetido = await new IdempotenciaService(db).procesar(entrada, () => { throw new Error('No debe reejecutar'); });
      assert.equal(repetido.creado, false);
      assert.deepEqual(repetido.datos, r.datos);
      assert.equal(await cuenta('operacion_financiera'), operaciones + 1);
      assert.equal(await cuenta('evento_recibido'), recepciones + 1);
    });
    await t.test('resultado inicial inmutable y estado actual consultable; no permite borrar trazabilidad', async () => {
      const previo = (await evento('compras', 'solicitud:US14-PAGO')).datos;
      assert.equal((await req('/operaciones/' + previo.id_operacion + '/decision', { decision: 'aprobada' })).status, 200);
      const actual = (await evento('compras', 'solicitud:US14-PAGO')).datos;
      assert.deepEqual(actual.resultado_inicial, previo.resultado_inicial);
      assert.equal(actual.resultado_inicial.estado, 'pendiente');
      assert.equal(actual.estado_actual, 'ejecutada');
      assert.ok(actual.id_mov_fin);
      for (const sql of ["DELETE FROM finanzas.evento_recibido", "UPDATE finanzas.procesamiento_externo SET resultado='{}'"]) {
        await assert.rejects(db.query(sql), /inmutable/);
      }
      assert.equal((await evento('compras', 'NO-EXISTE')).status, 404);
    });
  } finally { await db.destroy(); }
});
