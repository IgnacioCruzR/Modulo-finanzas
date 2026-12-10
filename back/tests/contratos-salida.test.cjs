const assert = require('node:assert/strict');
const { test } = require('node:test');
const { ConfigService } = require('@nestjs/config');
const { CATALOGO_EVENTOS_ERP } = require('../dist/Finanzas/v2/contratos/eventos-erp.catalogo');
const { construirNotificacion, construirResolucionPostventa } = require('../dist/Finanzas/v2/outbox/notificacion');
const { OutboxService } = require('../dist/Finanzas/v2/outbox/outbox.service');

const urlPostventa = new URL('http://postventa.test/api/postventa/reembolsos/{id_reembolso}/notificacion-finanzas');
const fecha = '2026-12-08T15:00:00.000Z';

function notificacion(estado = 'ejecutada') {
  const tipo = { pendiente: 'pago.solicitado', ejecutada: 'pago.ejecutado', rechazada: 'pago.rechazado' }[estado];
  return construirNotificacion({
    id_evento: 'c0892d8b-c480-4940-936d-fa3db8b7a465', tipo_evento: tipo, version: 1,
    secuencia: '9007199254740993', agregado_tipo: 'operacion_financiera', agregado_id: '12345',
    destinatario: 'postventa', fecha_creacion: fecha,
    payload: {
      id_operacion: '12345', estado, origen: 'reembolso', monto: '25000.00', moneda: 'CLP',
      referencias: { id_reembolso: '9001' }, fecha_ejecucion: estado === 'ejecutada' ? fecha : null,
      movimiento: estado === 'ejecutada' ? { id_mov_fin: '27', tipo_flujo: 'egreso', fecha_movimiento: fecha } : null,
      autorizacion: estado === 'rechazada' ? { observacion: 'Devolución no procede' } : null,
    },
  });
}

test('el catálogo diferencia la generación de eventos del canal de resultado acordado', () => {
  assert.deepEqual(CATALOGO_EVENTOS_ERP.entregaResultados, {
    compras: 'consulta-rest', ventas: 'pendiente-confirmacion', postventa: 'callback-resolucion', rrhh: 'resultado-liquidacion',
  });
  assert.deepEqual(CATALOGO_EVENTOS_ERP.salida.map(e => e.tipo), ['pago.solicitado', 'pago.rechazado', 'pago.ejecutado']);
});

test('el sobre Outbox conserva precisión, referencias y datos de la ejecución local', () => {
  const e = JSON.parse(JSON.stringify(notificacion()));
  assert.equal(e.id_evento, 'c0892d8b-c480-4940-936d-fa3db8b7a465');
  assert.equal(e.secuencia, '9007199254740993');
  assert.equal(e.agregado.id, e.datos.id_operacion);
  assert.equal(e.datos.referencias.id_reembolso, '9001');
  assert.equal(e.datos.monto, '25000.00');
  assert.equal(e.datos.moneda, 'CLP');
  assert.equal(e.datos.fecha_ejecucion, fecha);
  assert.equal(e.datos.movimiento.id_mov_fin, '27');
});

test('Postventa recibe exactamente el cuerpo acordado y solo para resoluciones coherentes', () => {
  const aprobada = notificacion();
  const rechazada = notificacion('rechazada');
  const entrega = construirResolucionPostventa(urlPostventa, aprobada);
  assert.equal(entrega.url.href, 'http://postventa.test/api/postventa/reembolsos/9001/notificacion-finanzas');
  assert.deepEqual(entrega.datos, { estado: 'aprobado', id_operacion_finanzas: 'FIN-12345', detalle: 'Pago confirmado' });
  assert.deepEqual(construirResolucionPostventa(urlPostventa, rechazada).datos,
    { estado: 'rechazado', id_operacion_finanzas: 'FIN-12345', detalle: 'Devolución no procede' });
  assert.equal(construirResolucionPostventa(urlPostventa, notificacion('pendiente')), null);
  assert.equal(construirResolucionPostventa(urlPostventa, { ...rechazada, tipo: 'pago.ejecutado' }), null);
  assert.equal(construirResolucionPostventa(urlPostventa, { ...aprobada, agregado: { ...aprobada.agregado, id: '42' } }), null);
  assert.equal(construirResolucionPostventa(urlPostventa, { ...aprobada, datos: { ...aprobada.datos, movimiento: null } }), null);
  assert.match(urlPostventa.pathname, /%7Bid_reembolso%7D/);
});

test('el destino Postventa requiere su token y la plantilla de resolución', async () => {
  const outbox = opciones => new OutboxService({}, new ConfigService({ APP_ENV: 'production',
    OUTBOX_PUBLICADOR_ENABLED: 'true', OUTBOX_POSTVENTA_URL: urlPostventa.href, ...opciones }), { habilitado: false });
  const sinToken = outbox({ OUTBOX_SECRETO: 'firma-generica' });
  assert.equal(sinToken.modoPublicador, 'sin-destinos');
  assert.deepEqual(await sinToken.publicarPendientes(), { entregados: 0, reintentos: 0, fallidos: 0 });
  assert.equal(outbox({ FINANCE_CALLBACK_TOKEN: 'token-qa' }).modoPublicador, 'activo');
  assert.equal(outbox({ FINANCE_CALLBACK_TOKEN: 'token-qa', OUTBOX_POSTVENTA_URL: 'http://postventa.test/otro-webhook' }).modoPublicador, 'sin-destinos');
});
