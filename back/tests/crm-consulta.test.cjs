require('reflect-metadata');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { SeguimientosCrmClient } = require('../dist/Finanzas/v2/crm/crm.client');
const { SeguimientosCrmService } = require('../dist/Finanzas/v2/crm/crm.service');
const { adaptarDatosSeguimiento } = require('../dist/Finanzas/v2/crm/crm.dto');

const autorizacion = 'Bearer rrhh.sesion.prueba';
const momento = new Date('2026-12-11T12:00:00Z');

function seguimiento(id, estado = 'pendiente') {
  return {
    idSeguimientoCrm: id, idInteraccion: 17, fechaProgramada: '2026-12-12',
    accionRequerida: 'Revisar la operación', estado,
    interaccion: { idInteraccion: 17, idCliente: 1, idEmpleado: 1, detalle: 'Solo para CRM' },
  };
}

function recibido(id) {
  const { interaccion, ...datos } = seguimiento(id, 'en_proceso');
  return {
    id_evento: 'c0892d8b-c480-4940-936d-fa3db8b7a465',
    datos: adaptarDatosSeguimiento({ ...datos, idCliente: interaccion.idCliente, idEmpleado: interaccion.idEmpleado }),
    fecha_evento: momento, fecha_recepcion: momento, leido_en: momento,
  };
}

function servicio(...guardadas) {
  const fuente = new SeguimientosCrmClient({ get: () => 'http://crm.test:3000' });
  const db = {
    async query(sql, params) {
      assert.match(sql, /^SELECT /);
      if (sql.includes('to_regclass')) return [{ disponible: true }];
      if (params.length === 2) return guardadas.filter(n => String(n.datos.id_seguimiento_crm) === params[1]);
      return guardadas.filter(n => params[1] === null || n.datos.id_seguimiento_crm < Number(params[1]));
    },
  };
  return new SeguimientosCrmService(db, {}, fuente);
}

test('CRM: combina lecturas existentes con estados vigentes y muestra seguimientos sin webhook', async t => {
  const guardada = recibido(18);
  const crm = servicio(guardada);
  const consulta = t.mock.method(global, 'fetch', async (url, opciones) => {
    assert.equal(url.origin, 'http://crm.test:3000');
    assert.equal(opciones.headers.Authorization, autorizacion);
    assert.equal(opciones.redirect, 'error');
    if (url.pathname === '/api/seguimientos/20') return Response.json(seguimiento(20, 'en_proceso'));
    assert.equal(url.pathname, '/api/seguimientos');
    return Response.json([seguimiento(20, 'en_proceso'), seguimiento(18, 'cancelado'), seguimiento(19, 'cancelado')]);
  });

  const pagina = await crm.listar(1, undefined, autorizacion);
  assert.equal(pagina.consulta_crm_no_disponible, false);
  assert.deepEqual(pagina.notificaciones.map(({ datos, estado_vigente }) => [datos.id_seguimiento_crm, datos.estado_crm, estado_vigente]), [
    [20, 'en_proceso', true], [19, 'cancelado', true], [18, 'cancelado', true],
  ]);
  assert.equal(pagina.notificaciones[0].id_evento, null);
  assert.equal(pagina.notificaciones[0].leido_en, null);
  assert.equal(Object.hasOwn(pagina.notificaciones[0].datos, 'detalle'), false);
  assert.equal(pagina.notificaciones[2].leido_en, momento);
  assert.equal(pagina.notificaciones[2].id_evento, guardada.id_evento);
  assert.equal(guardada.datos.estado_crm, 'en_proceso');
  assert.deepEqual(await crm.obtener(1, '20', autorizacion), pagina.notificaciones[0]);
  assert.equal(consulta.mock.callCount(), 2);
});

test('CRM: conserva la paginación y los estados recibidos si CRM no autoriza la sesión', async t => {
  const crm = servicio(recibido(18));
  const consulta = t.mock.method(global, 'fetch', async () => Response.json(
    Array.from({ length: 23 }, (_, index) => seguimiento(index + 1, 'cancelado')),
  ));
  const primera = await crm.listar(1, undefined, autorizacion);
  assert.equal(primera.notificaciones.length, 20);
  assert.equal(primera.siguiente, 4);
  const segunda = await crm.listar(1, String(primera.siguiente), autorizacion);
  assert.deepEqual(segunda.notificaciones.map(n => n.datos.id_seguimiento_crm), [3, 2, 1]);
  assert.equal(segunda.siguiente, null);

  consulta.mock.mockImplementation(async () => Response.json({}, { status: 403 }));
  const respaldo = await crm.listar(1, undefined, autorizacion);
  assert.equal(respaldo.consulta_crm_no_disponible, true);
  assert.equal(respaldo.notificaciones[0].estado_vigente, false);
  assert.equal(respaldo.notificaciones[0].datos.estado_crm, 'en_proceso');
  await crm.listar(1);
  assert.equal(consulta.mock.callCount(), 3);
});
