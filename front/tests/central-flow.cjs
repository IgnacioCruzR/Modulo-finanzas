const { test } = require('node:test');
const assert = require('node:assert/strict');
const nativeFetch = require('./auth-helper.cjs').crearFetchAutenticado(process.env.FINANZAS_TEST_API);
if (!process.env.FINANZAS_TEST_API?.startsWith('http://finanzas-qa-api-')) throw new Error('Solo se permite la API efímera de pruebas.');
const calls = [];
global.fetch = (url, init) => {
  calls.push(String(url));
  return nativeFetch(new URL(url, process.env.FINANZAS_TEST_API), init);
};
const client = require('/tmp/cash-client.cjs');
// Desde fedc831 decidir un reembolso exige una sesión de RRHH; el flujo local usa una cuenta por pagar.
async function cuentaPagarDisponible(monto) {
  const r = await nativeFetch('/api/finanzas/cuentas-pagar/disponibles-para-solicitud');
  assert.equal(r.status, 200);
  const cuenta = (await r.json()).find(c => !c.pago_total_requerido && Number(c.saldo_pendiente) >= monto);
  assert.ok(cuenta, 'La API efímera no tiene una cuenta por pagar disponible.');
  return String(cuenta.id_cxp);
}
test('cliente React -> NestJS -> PostgreSQL: crear, aprobar y consultar sin llamada de ejecución', async () => {
  const op = await client.createCashMovement({
    origin: 'Compras', direction: 'Egreso', reference: await cuentaPagarDisponible(2), beneficiary: '', amount: 2,
    requestDate: '2026-10-27', concept: 'Pago de prueba de integración',
  }, 'simulado');
  assert.equal(op.status, 'Pendiente');
  const before = calls.length;
  const done = await client.decideCashMovement(op.id, 'Autorizado', '');
  assert.equal(calls.length - before, 1);
  assert.equal(done.status, 'Autorizado');
  assert.equal(done.simulated, false);
  assert.equal(done.origin, 'Compras');
  assert.equal(done.decision.simulated, false);
  const refreshed = await client.listCashMovements();
  assert.equal(refreshed.find(item => item.id === op.id).status, 'Autorizado');
  assert.ok(!calls.some(url => url.includes('/pagos') || url.endsWith('/ejecutar')));
});
test('cliente rechaza conservando el motivo y el estado', async () => {
  const op = await client.createCashMovement({
    origin: 'Compras', direction: 'Egreso', reference: await cuentaPagarDisponible(3), beneficiary: '', amount: 3,
    requestDate: '2026-10-27', concept: 'Solicitud de prueba',
  }, 'simulado');
  const rejected = await client.decideCashMovement(op.id, 'Rechazado', 'No corresponde');
  assert.equal(rejected.status, 'Rechazado');
  assert.equal(rejected.decision.reason, 'No corresponde');
});
