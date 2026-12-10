const { test } = require('node:test');
const assert = require('node:assert/strict');
if (process.env.FINANZAS_TEST_ISOLATED !== '1' || process.env.DB_HOST !== 'db' || process.env.DB_NAME !== 'erp_local') throw new Error('Solo API efímera.');
const base = 'http://127.0.0.1:3000';
const login = async (username, password) => {
  const r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
  return { status: r.status, datos: await r.json() };
};
test('US10 + US14: JWT requerido, cajero sin aprobación y administrador con identidad verificable', async () => {
  assert.equal((await fetch(base + '/api/finanzas/salud')).status, 200);
  for (const path of ['/api/finanzas/dashboard', '/api/finanzas/operaciones', '/api/finanzas/eventos-recibidos/compras/prueba']) {
    assert.equal((await fetch(base + path)).status, 401);
    assert.equal((await fetch(base + path, { headers: { Authorization: 'Bearer invalido' } })).status, 401);
  }
  assert.equal((await login('admin', 'incorrecta')).status, 401);
  const cajero = await login('cajero', 'Cajero123!');
  assert.equal(cajero.status, 200);
  const headers = { Authorization: 'Bearer ' + cajero.datos.access_token, 'Content-Type': 'application/json' };
  assert.equal((await fetch(base + '/api/finanzas/operaciones', { headers })).status, 200);
  assert.equal((await fetch(base + '/api/finanzas/dashboard', { headers })).status, 200);
  assert.equal((await fetch(base + '/api/finanzas/operaciones/1/decision', { method: 'POST', headers, body: '{"decision":"aprobada"}' })).status, 403);
  assert.equal((await fetch(base + '/api/finanzas/eventos-recibidos/compras/prueba', { headers })).status, 403);
  const admin = await login('admin', 'Admin123!');
  assert.equal(admin.status, 200);
  const r = await fetch(base + '/api/finanzas/usuario', { headers: { Authorization: 'Bearer ' + admin.datos.access_token } });
  assert.equal(r.status, 200);
  const user = await r.json();
  assert.equal(user.id, admin.datos.user.id);
  assert.equal(user.role, 'ADMIN');
  assert.equal(user.passwordHash, undefined);
});
