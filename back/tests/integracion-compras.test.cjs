// Pruebas unitarias del contrato Compras ⇄ Finanzas que no requieren base de datos.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHmac } = require('node:crypto');
const { normalizarRut, esRutValido, digitoVerificador } = require('../dist/Finanzas/v2/compras/rut');
const {
  construirNotificacion, firmarCuerpo, calcularEspera, clasificarRespuesta, urlWebhookValida,
} = require('../dist/Finanzas/v2/outbox/notificacion');

test('RUT: normaliza y valida el dígito verificador', () => {
  assert.equal(normalizarRut(' 76.086.428-5 '), '76086428-5');
  assert.equal(normalizarRut('11.111.111-k'), '11111111-K');
  assert.equal(normalizarRut(5), 5);
  for (const rut of ['76086428-5', '11111111-1', '12345678-5', '1-9', '10000013-K']) assert.ok(esRutValido(rut), rut);
  for (const rut of ['76086428-4', '076086428-5', '76086428', '123456789-2', '76.086.428-5', '', null]) assert.equal(esRutValido(rut), false, String(rut));
  assert.equal(digitoVerificador('10000013'), 'K');
  assert.equal(digitoVerificador('6'), 'K');
  assert.equal(digitoVerificador('14'), '0');
});

test('notificación: sobre estable a partir de la fila del Outbox', () => {
  const datos = { id_operacion: '34', estado: 'ejecutada' };
  const n = construirNotificacion({
    secuencia: '12', id_evento: '2b0c1f3e-6a43-4a8e-9a55-0f0e1c3f7c11', tipo_evento: 'pago.ejecutado', version: 1,
    agregado_tipo: 'operacion_financiera', agregado_id: '34', destinatario: 'compras', payload: datos,
    fecha_creacion: new Date('2026-11-28T12:00:00Z'),
  });
  assert.deepEqual(n, {
    id_evento: '2b0c1f3e-6a43-4a8e-9a55-0f0e1c3f7c11', tipo: 'pago.ejecutado', version: 1, secuencia: '12',
    fecha: '2026-11-28T12:00:00.000Z', fuente: 'finanzas', destinatario: 'compras',
    agregado: { tipo: 'operacion_financiera', id: '34' }, datos,
  });
});

test('firma HMAC-SHA256 del cuerpo exacto', () => {
  const cuerpo = '{"a":1}';
  assert.equal(firmarCuerpo(cuerpo, 'secreto'), 'sha256=' + createHmac('sha256', 'secreto').update(cuerpo).digest('hex'));
  assert.notEqual(firmarCuerpo(cuerpo, 'secreto'), firmarCuerpo('{"a": 1}', 'secreto'));
});

test('reintentos: espera exponencial con tope y clasificación de respuestas', () => {
  assert.deepEqual([1, 2, 3, 4].map(i => calcularEspera(i, 1000, 5000)), [1000, 2000, 4000, 5000]);
  assert.equal(calcularEspera(1000, 1000, 3_600_000), 3_600_000);
  assert.equal(clasificarRespuesta(200), 'entregado');
  assert.equal(clasificarRespuesta(204), 'entregado');
  assert.equal(clasificarRespuesta(400), 'definitivo');
  assert.equal(clasificarRespuesta(422), 'definitivo');
  assert.equal(clasificarRespuesta(408), 'reintentar');
  assert.equal(clasificarRespuesta(429), 'reintentar');
  assert.equal(clasificarRespuesta(503), 'reintentar');
  assert.equal(clasificarRespuesta(301), 'reintentar');
});

test('URL de webhook: solo http(s) sin credenciales, query ni fragmento', () => {
  assert.equal(urlWebhookValida('https://compras.example/finanzas/eventos')?.href, 'https://compras.example/finanzas/eventos');
  for (const url of [undefined, '', 'ftp://x', 'https://u:p@x', 'https://x/?a=1', 'https://x/#f', 'no-url']) assert.equal(urlWebhookValida(url), null, String(url));
});
