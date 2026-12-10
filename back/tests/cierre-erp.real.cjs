// Solo ejecutable en el laboratorio sin red externa de Test-CierreErp.ps1.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Client } = require('pg');
if (process.env.FINANZAS_TEST_ISOLATED !== '1' || process.env.DB_HOST !== 'db'
  || process.env.DB_NAME !== 'erp_local') throw Error('Requiere laboratorio US16 aislado.');
const phase = process.argv[2];
const file = '/app/us16-results.json';
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : { pruebas: [], http: [], ids: {} };
const db = new Client({ host: 'db', database: 'erp_local', user: 'erp_user', password: process.env.DB_PASSWORD });
const purchases = new Client({ host: 'db', database: 'compras_qa', user: 'erp_user', password: process.env.DB_PASSWORD });
const base = 'http://api:3000/api/finanzas';
let jefe, analista;
async function request(url, { body, token, key, headers = {}, method } = {}, expected) {
  const response = await fetch(url, { method: method || (body === undefined ? 'GET' : 'POST'),
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(key ? { 'X-Api-Key': key } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(8000) });
  const text = await response.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  // Las respuestas de login nunca se guardan: contienen el JWT privado de QA.
  if (!url.includes('/auth/login')) state.http.push({ phase, method: method || (body === undefined ? 'GET' : 'POST'), url,
    status: response.status, respuesta: data });
  if (expected !== undefined) assert.equal(response.status, expected, `${url}: ${text}`);
  return { status: response.status, data };
}
const api = async (path, body, expected = 200, token = jefe) => (await request(base + path, { body, token }, expected)).data;
async function ready(url) {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(1500) }); if (r.status < 500) return; } catch {}
    await new Promise(r => setTimeout(r, 500));
  }
  throw Error(`Servicio no disponible: ${url}`);
}
async function check(id, expected, action) {
  const result = { id, phase, esperado: expected };
  try { result.obtenido = await action() ?? expected; result.estado = 'APROBADO'; }
  catch (e) { result.estado = 'FALLIDO'; result.obtenido = e.message; }
  state.pruebas.push(result); console.log(JSON.stringify(result)); fs.writeFileSync(file, JSON.stringify(state, null, 2));
}
const snapshot = async () => (await db.query(`SELECT (SELECT saldo_actual::text FROM finanzas.v_saldo_caja) saldo,
  (SELECT count(*)::int FROM finanzas.operacion_financiera) operaciones,
  (SELECT count(*)::int FROM finanzas.autorizacion_financiera) autorizaciones,
  (SELECT count(*)::int FROM finanzas.movimiento_financiero) movimientos`)).rows[0];
async function login(username) {
  const r = await request('http://rrhh:3000/auth/login', { body: { username, password: 'QaOnly123!' } }, 201);
  assert.equal(r.data.user.source, 'db'); return r.data.accessToken;
}
async function main() {
  await db.connect(); await purchases.connect();
  if (phase === 'queue') {
    await check('TRA-00', 'Entrega QA pendiente con receptor detenido conserva UUID y caja', async () => {
      const before = await snapshot();
      const event = (await db.query("SELECT id_evento,estado FROM finanzas.evento_outbox WHERE destinatario='rrhh' AND agregado_id=$1 AND tipo_evento='pago.solicitado'", [state.ids.en_cola])).rows[0];
      assert.ok(event); state.ids.recuperacion = event.id_evento;
      assert.equal(event.estado, 'pendiente');
      state.recepciones_antes_reinicio = (await db.query('SELECT count(*)::int n FROM rrhh.liquidacion_evento_financiero')).rows[0].n;
      await fetch('http://probe:3100/_qa/release', { method: 'POST' });
      assert.deepEqual(await snapshot(), before);
      return { id_evento: event.id_evento, receptor: 'detenido por el runner' };
    });
    return;
  }
  await ready(base + '/salud'); await ready('http://rrhh:3000/');
  await ready('http://probe:3100/_qa/status');
  jefe = await login('qa-jefe@example.test'); analista = await login('qa-analista@example.test');
  if (phase === 'initial') {
    await check('PRE-01', 'Migraciones financieras hasta 17 y sin mocks', async () => {
      const health = await api('/salud'); assert.equal(health.integracion, 'http');
      const cols = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema='finanzas' AND table_name='evento_outbox' AND column_name IN ('reserva_token','reserva_vence_en')")).rows;
      assert.equal(cols.length, 2);
      for (const name of ['evento_recibido', 'remuneracion_rrhh', 'seguimiento_crm', 'orden_compra_importada']) {
        assert.ok((await db.query('SELECT to_regclass($1) name', ['finanzas.' + name])).rows[0].name);
      }
      return { salud: health, reservas: cols, linea_base: await snapshot() };
    });
    await check('AUT-01', 'JWT nativo de RRHH y rechazo de credenciales invalidas', async () => {
      await api('/caja/saldo'); await api('/caja/saldo', undefined, 200, analista);
      await request(base + '/caja/saldo', {}, 401);
      await request(base + '/caja/saldo', { token: 'invalido' }, 401);
    });
    await check('COM-01', 'Compras real: importacion concurrente unica, sin mover caja', async () => {
      await ready('http://compras:3000/api/integracion/finanzas/ordenes');
      const before = await snapshot();
      const imported = await Promise.all(Array.from({ length: 4 }, () => request(base + '/integracion/compras/ordenes/201/importar', { token: jefe, body: {} })));
      assert.deepEqual(imported.map(x => x.status).sort(), [200, 200, 200, 201]);
      assert.equal(new Set(imported.map(x => x.data.id_operacion)).size, 1);
      state.ids.compra = imported[0].data.id_operacion;
      assert.equal((await snapshot()).saldo, before.saldo);
      assert.equal((await db.query('SELECT count(*)::int n FROM finanzas.cuenta_pagar WHERE id_oc=201')).rows[0].n, 1);
      return imported.map(x => ({ status: x.status, id_operacion: x.data.id_operacion }));
    });
    await check('AUT-02', 'API Keys no autorizan pagos; analista recibe 403; caja intacta', async () => {
      const before = await snapshot();
      await api(`/operaciones/${state.ids.compra}/decision`, { decision: 'aprobada' }, 403, analista);
      for (const key of [process.env.QA_RESULTADOS_KEY, process.env.QA_CRM_KEY, process.env.QA_ECOMMERCE_KEY, process.env.QA_POSTVENTA_KEY]) {
        await request(base + `/operaciones/${state.ids.compra}/decision`, { key, body: { decision: 'aprobada' } }, 401);
      }
      assert.deepEqual(await snapshot(), before);
    });
    await check('COM-02', 'Pago completo unico, resultado por API Key y deuda pagada', async () => {
      const before = await snapshot();
      const paid = await api(`/operaciones/${state.ids.compra}/decision`, { decision: 'aprobada', metodo_pago: 'transferencia' });
      assert.equal(paid.estado, 'ejecutada'); assert.equal(paid.autorizacion.id_autorizador, '42');
      assert.equal(Number((await snapshot()).saldo), Number(before.saldo) - 119000);
      const result = await request(base + '/integracion/compras/ordenes/201', { key: process.env.QA_RESULTADOS_KEY }, 200);
      assert.equal(result.data.obligacion.estado, 'pagada');
      await request(base + '/integracion/compras/ordenes/201', { key: process.env.QA_CRM_KEY }, 403);
      await api(`/operaciones/${state.ids.compra}/decision`, { decision: 'aprobada', metodo_pago: 'transferencia' }, 409);
      assert.equal((await snapshot()).movimientos, before.movimientos + 1);
      return result.data;
    });
    await check('COM-03', 'Rechazo conserva deuda y OC cancelada bloquea pago sin movimiento', async () => {
      const rejected = await api('/integracion/compras/ordenes/202/importar', {}, 201);
      const cancelled = await api('/integracion/compras/ordenes/203/importar', {}, 201);
      const before = await snapshot();
      await api(`/operaciones/${rejected.id_operacion}/decision`, { decision: 'rechazada', observacion: 'QA US16 rechazo' });
      assert.equal((await request(base + '/integracion/compras/ordenes/202', { key: process.env.QA_RESULTADOS_KEY }, 200)).data.obligacion.estado, 'pendiente');
      // Cambia exclusivamente una OC artificial en la base de Compras creada por este runner.
      await purchases.query("UPDATE compras.compras_oc SET estado='CANCELADA' WHERE id_oc=203");
      await api(`/operaciones/${cancelled.id_operacion}/decision`, { decision: 'aprobada', metodo_pago: 'transferencia' }, 409);
      assert.equal((await snapshot()).saldo, before.saldo);
      assert.equal((await snapshot()).movimientos, before.movimientos);
    });
    await check('RRH-01', 'Nomina real consultable e importacion idempotente sin caja', async () => {
      const before = await snapshot();
      await api('/integracion/rrhh/liquidaciones');
      const imported = await api('/integracion/rrhh/liquidaciones/501/importar', {}, 201);
      state.ids.nomina = imported.id_operacion;
      state.ids.en_cola = (await api('/integracion/rrhh/liquidaciones/506/importar', {}, 201)).id_operacion;
      assert.equal((await api('/integracion/rrhh/liquidaciones/501/importar', {}, 200)).id_operacion, imported.id_operacion);
      assert.equal((await snapshot()).saldo, before.saldo);
      assert.equal((await db.query("SELECT count(*)::int n FROM rrhh.liquidacion_evento_financiero")).rows[0].n, 0);
    });
    await check('RRH-02', 'Jefatura RRHH autoriza egreso atomico; rechazo no afecta caja', async () => {
      const before = await snapshot();
      const paid = await api(`/operaciones/${state.ids.nomina}/decision`, { decision: 'aprobada', metodo_pago: 'transferencia' });
      assert.equal(paid.estado, 'ejecutada');
      assert.equal(paid.autorizacion.id_autorizador, '42');
      assert.equal(Number((await snapshot()).saldo), Number(before.saldo) - 850000);
      const rejected = await api('/integracion/rrhh/liquidaciones/505/importar', {}, 201);
      const balance = await snapshot();
      await api(`/operaciones/${rejected.id_operacion}/decision`, { decision: 'rechazada', observacion: 'QA US16 rechazo nomina' });
      assert.equal((await snapshot()).saldo, balance.saldo);
      state.ids.nomina_movimiento = paid.movimiento.id_mov_fin;
    });
    await check('CRM-01', 'CRM real emite seguimiento.creado; persiste sin movimiento financiero', async () => {
      await ready('http://crm:3000/api/health');
      const before = await snapshot();
      // Solo antecedentes QA; la creacion y emision del seguimiento usa la API real del CRM.
      const interaction = (await db.query("INSERT INTO crm.interaccion_crm(id_cliente,id_empleado,canal,detalle) VALUES(900001,42,'QA','QA US16') RETURNING id_interaccion")).rows[0].id_interaccion;
      const auth = await request('http://crm:3000/api/auth/login', { body: { username: 'qa-jefe@example.test', password: 'QaOnly123!' } }, 201);
      const response = await request('http://crm:3000/api/seguimientos', { token: auth.data.accessToken,
        body: { idInteraccion: interaction, fechaProgramada: '2026-12-20', accionRequerida: 'QA US16 seguimiento' } }, 201);
      state.ids.seguimiento = response.data.idSeguimientoCrm;
      const notification = await api('/notificaciones/crm/' + state.ids.seguimiento);
      assert.ok(notification);
      const original = (await db.query('SELECT id_evento,fecha_evento FROM finanzas.seguimiento_crm WHERE id_seguimiento_crm=$1', [state.ids.seguimiento])).rows[0];
      const repeated = { id: original.id_evento, source: 'crm', type: 'seguimiento.creado', version: '1.0', occurredAt: original.fecha_evento.toISOString(),
        payload: { idSeguimientoCrm: state.ids.seguimiento, idInteraccion: interaction, idCliente: 900001, idEmpleado: 42,
          fechaProgramada: '2026-12-20', accionRequerida: 'QA US16 seguimiento', estado: 'pendiente' } };
      await request(base + '/integracion/crm/seguimientos', { key: process.env.QA_CRM_KEY, body: repeated }, 200);
      assert.equal((await db.query('SELECT count(*)::int n FROM finanzas.seguimiento_crm')).rows[0].n, 1);
      await api('/notificaciones/crm/' + state.ids.seguimiento + '/lectura', {});
      assert.deepEqual(await snapshot(), before);
      return { seguimiento: response.data, notificacion: await api('/notificaciones/crm/' + state.ids.seguimiento) };
    });
    await check('AUT-03', 'Claves invalidas y suplantaciones rechazadas sin efectos', async () => {
      const before = await snapshot();
      const crmEvent = { id: '00000000-0000-4000-8000-000000000089', source: 'crm', type: 'seguimiento.creado', version: '1.0',
        occurredAt: '2026-12-10T12:00:00Z', payload: { idSeguimientoCrm: 999, idInteraccion: 1, idCliente: 1, idEmpleado: 42, fechaProgramada: '2026-12-20', accionRequerida: 'QA', estado: 'pendiente' } };
      await request(base + '/integracion/crm/seguimientos', { key: 'incorrecta', body: crmEvent }, 401);
      await request(base + '/integracion/crm/seguimientos', { key: process.env.QA_ECOMMERCE_KEY, body: crmEvent }, 403);
      await request(base + '/integracion/eventos', { key: process.env.QA_ECOMMERCE_KEY,
        body: { id_evento: '00000000-0000-4000-8000-000000000091', fuente: 'postventa', tipo: 'reembolso.solicitado',
          version: 1, fecha: '2026-12-10T12:00:00Z', datos: {} } }, 403);
      assert.deepEqual(await snapshot(), before);
    });
    await check('POS-01', 'Documentar interoperabilidad real de consulta y callback de Postventa', async () => {
      await ready('http://postventa:3000/');
      const get = await request('http://postventa:3000/api/postventa/reembolsos/1');
      const callbackBody = { estado: 'aprobado', id_operacion_finanzas: 'FIN-QA-US16', detalle: 'QA contrato' };
      const signature = require('./dist/Finanzas/v2/outbox/notificacion').firmarCuerpo(JSON.stringify(callbackBody), process.env.QA_POSTVENTA_KEY);
      const callback = await request('http://postventa:3000/api/postventa/reembolsos/1/notificacion-finanzas', {
        body: callbackBody,
        headers: { 'X-Finanzas-Firma': signature, 'Idempotency-Key': '00000000-0000-4000-8000-000000000090' } });
      assert.equal(get.status, 401); assert.equal(callback.status, 401);
      state.pruebas.push({ id: 'POS-FLUJO', phase, estado: 'BLOQUEADO', esperado: 'Consulta valida, reembolso y callback persistido',
        obtenido: `GET sin cookie=${get.status}; callback con cabeceras de Finanzas=${callback.status}. No se crea ni ejecuta un reembolso con referencias simuladas.` });
      return { consulta: get.status, callback: callback.status };
    });
    state.pruebas.push({ id: 'ECO-FLUJO', phase, estado: 'BLOQUEADO', esperado: 'Cobro emitido por E-Commerce real, validacion de venta y resultado consumido',
      obtenido: 'No existe emision hacia Finanzas en el backend descargado ni contrato de validacion de venta implementado en su ruta compatible. No se reemplaza por simulador ni se realiza cobro bancario.' });
    state.base_final = await snapshot();
  } else if (phase === 'delivery') {
    await check('RRH-03', 'Outbox entrega resultados a RRHH real con monto, movimiento e identidad', async () => {
      let rows;
      for (let i = 0; i < 60; i++) {
        rows = (await db.query('SELECT id_liquidacion,estado_autorizacion_financiera,id_operacion_financiera,monto_pagado,id_movimiento_financiero,motivo_rechazo FROM rrhh.liquidacion ORDER BY id_liquidacion')).rows;
        if (rows[0].estado_autorizacion_financiera === 'autorizada' && rows[1].estado_autorizacion_financiera === 'rechazada') break;
        await new Promise(r => setTimeout(r, 200));
      }
      assert.equal(rows[0].estado_autorizacion_financiera, 'autorizada');
      assert.equal(rows[0].id_operacion_financiera, state.ids.nomina);
      assert.equal(rows[0].id_movimiento_financiero, state.ids.nomina_movimiento);
      assert.equal(rows[0].monto_pagado, '850000.00');
      assert.equal(rows[1].estado_autorizacion_financiera, 'rechazada');
      return rows;
    });
    await check('RRH-04', 'Reintento real de Outbox conserva UUID y no duplica el receptor', async () => {
      const before = await snapshot();
      const count = (await db.query('SELECT count(*)::int n FROM rrhh.liquidacion_evento_financiero')).rows[0].n;
      const event = (await db.query("SELECT id_evento FROM finanzas.evento_outbox WHERE destinatario='rrhh' AND tipo_evento='pago.ejecutado' LIMIT 1")).rows[0];
      assert.ok(event);
      // El intermediario de transporte perdio una respuesta despues de la persistencia real.
      // No se reabre un evento publicado ni se modifica el historial para provocar el reintento.
      for (let i = 0; i < 60; i++) {
        if ((await db.query('SELECT estado FROM finanzas.evento_outbox WHERE id_evento=$1', [event.id_evento])).rows[0].estado === 'publicado') break;
        await new Promise(r => setTimeout(r, 200));
      }
      assert.equal((await db.query('SELECT estado FROM finanzas.evento_outbox WHERE id_evento=$1', [event.id_evento])).rows[0].estado, 'publicado');
      assert.equal((await db.query('SELECT count(*)::int n FROM rrhh.liquidacion_evento_financiero')).rows[0].n, count);
      const attempts = JSON.parse(fs.readFileSync('/app/transport.json')).filter(x => x.eventId === event.id_evento);
      assert.ok(attempts.length >= 2, 'Se requiere reintento real hacia RRHH');
      assert.ok(attempts.every(x => x.idempotencyKey === event.id_evento));
      assert.deepEqual(await snapshot(), before);
      return { id_evento: event.id_evento, recepciones_distintas: count, intentos: attempts };
    });
  } else if (phase === 'restart') {
    await check('OUT-REINICIO', 'Receptor real y publicador recuperan entrega pendiente tras reinicio sin duplicados', async () => {
      let row;
      for (let i = 0; i < 160; i++) {
        row = (await db.query('SELECT id_evento,estado FROM finanzas.evento_outbox WHERE id_evento=$1', [state.ids.recuperacion])).rows[0];
        if (row?.estado === 'publicado') break;
        await new Promise(r => setTimeout(r, 200));
      }
      assert.equal(row?.estado, 'publicado');
      assert.equal(row.id_evento, state.ids.recuperacion);
      assert.equal((await db.query('SELECT count(*)::int n FROM rrhh.liquidacion_evento_financiero')).rows[0].n, state.recepciones_antes_reinicio + 1);
      return row;
    });
    await check('TRA-01', 'Reinicio conserva resultados, deduplicacion, caja e historial', async () => {
      assert.deepEqual(await snapshot(), state.base_final);
      const existing = await api('/integracion/rrhh/liquidaciones/501/importar', {}, 200);
      assert.equal(existing.id_operacion, state.ids.nomina); assert.equal(existing.estado, 'ejecutada');
      const existingPurchase = await api('/integracion/compras/ordenes/201/importar', {}, 200);
      assert.equal(existingPurchase.id_operacion, state.ids.compra);
      if (state.ids.seguimiento) await api('/notificaciones/crm/' + state.ids.seguimiento);
      assert.deepEqual(await snapshot(), state.base_final);
    });
    await check('TRA-02', 'Sin autorizaciones/movimientos duplicados; caja y dashboard coherentes', async () => {
      const issues = (await db.query(`SELECT id_operacion FROM finanzas.movimiento_financiero GROUP BY id_operacion HAVING count(*)>1
        UNION ALL SELECT id_operacion FROM finanzas.autorizacion_financiera GROUP BY id_operacion HAVING count(*)>1`)).rows;
      assert.equal(issues.length, 0);
      const unauthorized = (await db.query("SELECT count(*)::int n FROM finanzas.movimiento_financiero m JOIN finanzas.operacion_financiera o USING(id_operacion) WHERE o.estado<>'ejecutada'")).rows[0].n;
      assert.equal(unauthorized, 0);
      const balance = await api('/caja/saldo'); const dashboard = await api('/dashboard');
      assert.equal(Number(balance.saldo_actual), 10000000 - 119000 - 850000);
      assert.equal(dashboard.saldo_actual, balance.saldo_actual);
      assert.equal(Number(dashboard.egresos), 969000);
      assert.equal(Number(dashboard.ingresos), 0);
      return { saldo: balance, dashboard, duplicados: issues.length, movimientos_no_ejecutados: unauthorized };
    });
  }
}
main().catch(e => { state.pruebas.push({ id: 'PRE-ERROR', phase, estado: 'FALLIDO', obtenido: e.message }); console.error(e); process.exitCode = 1; })
  .finally(async () => { fs.writeFileSync(file, JSON.stringify(state, null, 2)); await db.end(); await purchases.end(); });
