require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { Client } = require('pg');
const { ConfigService } = require('@nestjs/config');
const { DataSource } = require('typeorm');
const { IntegracionEcommerceService } = require('../dist/Finanzas/v2/ecommerce/integracion-ecommerce.service');
const { EventoInboxService } = require('../dist/Finanzas/v2/eventos/evento-inbox.service');
const { IntegracionExternaService } = require('../dist/Finanzas/v2/integracion-externa.service');

if (process.env.FINANZAS_TEST_ISOLATED !== '1' || process.env.DB_NAME !== 'erp_local' || !['db', '127.0.0.1'].includes(process.env.DB_HOST)) {
  throw new Error('Esta suite solo admite PostgreSQL efímero.');
}
const conexion = { host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME, port: Number(process.env.DB_PORT ?? 5432) };
const directorioSql = process.env.FINANZAS_TEST_SQL_DIR ?? join(__dirname, '../../database/local/sql');
const hasta10 = ['01_schema', '02_operaciones', '04_cuotas', '06_modelo_central', '08_integracion_compras',
  '09_integracion_ecommerce', '10_notificaciones_cobro'];
const estados = [
  ['cuenta_cobrar', 'id_cxc'], ['cuenta_pagar', 'id_cxp'], ['cuenta_financiera', 'id_cuenta'],
  ['operacion_financiera', 'id_operacion'], ['autorizacion_financiera', 'id_autorizacion'],
  ['movimiento_financiero', 'id_mov_fin'], ['cobro_ecommerce', 'id_cobro'], ['solicitud_pago', 'id_solicitud'],
  ['evento_outbox', 'secuencia'], ['v_saldo_caja', 'id_cuenta'],
];

function aplicar(db, nombre) {
  return db.query(readFileSync(join(directorioSql, `${nombre}.sql`), 'utf8'));
}
async function fila(db, sql, argumentos) {
  return (await db.query(sql, argumentos)).rows[0];
}
async function instantanea(db) {
  const valores = [];
  for (const [tabla, id] of estados) {
    const { filas } = await fila(db, `SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.${id}), '[]') AS filas FROM finanzas.${tabla} t`);
    valores.push([tabla, filas]);
  }
  return Object.fromEntries(valores);
}
async function conBaseNueva(admin, probar) {
  const database = `erp_us13_qa_${randomUUID().replace(/-/g, '')}`;
  await admin.query(`CREATE DATABASE ${database} TEMPLATE template0`);
  const db = new Client({ ...conexion, database });
  try {
    await db.connect();
    for (const archivo of hasta10) await aplicar(db, archivo);
    await probar(db, database);
  } finally {
    await db.end();
    await admin.query(`DROP DATABASE ${database}`);
  }
}

test('Instalación y actualización del Inbox en bases efímeras independientes', async t => {
  const admin = new Client(conexion);
  await admin.connect();
  t.after(() => admin.end());

  await t.test('instalación limpia y reversa vacía conservan el esquema financiero y el saldo', () => conBaseNueva(admin, async db => {
    const inicial = await instantanea(db);
    await aplicar(db, '11_evento_inbox');
    const tablas = await fila(db, `SELECT count(*)::int AS n FROM information_schema.tables
      WHERE table_schema='finanzas' AND table_type='BASE TABLE'`);
    assert.equal(tablas.n, 11);
    assert.equal((await fila(db, `SELECT count(*)::int AS n FROM pg_constraint
      WHERE connamespace='finanzas'::regnamespace AND contype='f'`)).n, 9);
    assert.equal((await fila(db, 'SELECT count(*)::int AS n FROM finanzas.evento_inbox')).n, 0);
    assert.equal(inicial.operacion_financiera.length, 0);
    assert.equal(inicial.movimiento_financiero.length, 0);
    assert.deepEqual(await instantanea(db), inicial);
    await aplicar(db, '11_evento_inbox.down');
    assert.equal((await fila(db, "SELECT to_regclass('finanzas.evento_inbox') AS inbox")).inbox, null);
    assert.deepEqual(await instantanea(db), inicial);
    await aplicar(db, '11_evento_inbox');
    assert.deepEqual(await instantanea(db), inicial);
  }));

  await t.test('un cobro previo a la 11 se recupera y la reversa poblada preserva su recepción', () => conBaseNueva(admin, async (db, database) => {
    const orm = new DataSource({ ...conexion, database, type: 'postgres', username: conexion.user, schema: 'finanzas' });
    await orm.initialize();
    try {
      const config = new ConfigService({ ECOMMERCE_AUTORIZADOR_ID: '1' });
      const referencia = esperada => ({ consultar: async id => id === esperada ? 'valida' : 'inexistente' });
      const externos = new IntegracionExternaService(config, { venta: referencia('7008'), usuario: referencia('1') });
      const { IdempotenciaService } = require('../dist/Finanzas/v2/idempotencia/idempotencia.service');
      const ecommerce = new IntegracionEcommerceService(orm, externos, config, new EventoInboxService(orm), new IdempotenciaService(orm));
      const evento = {
        id_evento: randomUUID(), fuente: 'ecommerce', tipo: 'cobro.confirmado', version: 1, fecha: '2025-11-21T13:05:01Z',
        datos: { id_venta: 7008, id_pedido: 17008, id_cliente: 45, id_pago: 'US13-LEGADO-7008', monto_total: 12000,
          metodo_pago: 'tarjeta', estado_pago: 'pagada', fecha_confirmacion: '2025-11-21T13:05:00Z', referencia_transaccion: 'TRX-US13-7008' },
      };
      const error = (status, codigo) => e => e.getStatus() === status && e.getResponse().codigo === codigo;
      const inicial = await instantanea(db);
      await assert.rejects(() => ecommerce.recibirCobro(evento, true), error(503, 'INBOX_NO_DISPONIBLE'));
      assert.deepEqual(await instantanea(db), inicial);
      const previo = await ecommerce.recibirCobro(evento);
      assert.equal(previo.creado, true);
      assert.equal(previo.datos.estado, 'ejecutada');
      const historico = await instantanea(db);
      assert.equal(Number(historico.v_saldo_caja[0].saldo_actual) - Number(inicial.v_saldo_caja[0].saldo_actual), 12000);

      await aplicar(db, '11_evento_inbox');
      const incompatible = { ...evento, datos: { ...evento.datos, fecha_confirmacion: '2025-11-22T13:05:00Z' } };
      await assert.rejects(() => ecommerce.recibirCobro(incompatible, true), error(409, 'CONFLICTO'));
      assert.equal((await fila(db, 'SELECT count(*)::int AS n FROM finanzas.evento_inbox')).n, 0);
      const reenvio = await ecommerce.recibirCobro(evento, true);
      assert.equal(reenvio.creado, false);
      assert.deepEqual(reenvio.datos, previo.datos);
      assert.deepEqual(await instantanea(db), historico);

      await assert.rejects(() => aplicar(db, '11_evento_inbox.down'), /recepciones confirmadas/);
      await db.query('ROLLBACK');
      assert.deepEqual(await fila(db, 'SELECT id_evento, referencia_externa FROM finanzas.evento_inbox'),
        { id_evento: evento.id_evento, referencia_externa: evento.datos.id_pago });
      assert.deepEqual(await instantanea(db), historico);
    } finally {
      await orm.destroy();
    }
  }));
});
