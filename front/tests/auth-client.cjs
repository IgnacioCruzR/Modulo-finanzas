const { test } = require('node:test');
const assert = require('node:assert/strict');
test('cliente envía el JWT y elimina la sesión al recibir 401', async () => {
  const stored = new Map([['finanzas.session', JSON.stringify({ access_token: 'token-de-prueba', user: { username: 'admin', role: 'ADMIN' } })]]);
  const notifications = [];
  const originalWindow = global.window;
  const originalFetch = global.fetch;
  try {
    global.window = { sessionStorage: {
      getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key),
    }, dispatchEvent: event => notifications.push(event.type) };
    const { api } = require('/tmp/auth-client.cjs');
    global.fetch = async (url, init) => {
      assert.equal(url, '/api/finanzas/operaciones');
      assert.equal(init.headers.get('Authorization'), 'Bearer token-de-prueba');
      return Response.json({ message: 'Sesión vencida' }, { status: 401 });
    };
    await assert.rejects(api('/operaciones'), error => error.status === 401);
    assert.equal(stored.has('finanzas.session'), false);
    assert.deepEqual(notifications, ['finanzas-session']);
    global.fetch = async (url, init) => {
      assert.equal(init.headers.has('Authorization'), false);
      return Response.json([]);
    };
    assert.deepEqual(await api('/operaciones'), []);
  } finally { global.window = originalWindow; global.fetch = originalFetch; }
});
