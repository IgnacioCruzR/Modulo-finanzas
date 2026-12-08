// Pruebas unitarias del contrato E-Commerce ⇄ Finanzas que no requieren base de datos.
require('reflect-metadata');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { plainToInstance } = require('class-transformer');
const { validateSync } = require('class-validator');
const {
  mismoCobro, estadoAutorizacion, estadoOperacion, noEsFuturo, fechaEmision, descripcionCobro, idUsuarioValido,
} = require('../dist/Finanzas/v2/ecommerce/cobro');
const { EventoCobroConfirmadoDto, FiltrosCobroDto, MENSAJE_ESTADO_PAGO } = require('../dist/Finanzas/v2/ecommerce/ecommerce.dto');
const {
  ErrorCobroException, codigoPorEstado, codigoValidacion, normalizarError, traducirErrorDb,
} = require('../dist/Finanzas/v2/ecommerce/errores-cobro');
const { CODIGOS_ERROR_COBRO } = require('../dist/Finanzas/v2/contratos/integracion-ecommerce.contrato');
const { BadRequestException, ConflictException, ForbiddenException, InternalServerErrorException } = require('@nestjs/common');

const evento = () => ({
  id_evento: '6f1d2c9a-3b7e-4c11-9a0e-5d2f8b7c4e21', tipo: 'cobro.confirmado', version: 1,
  fecha: '2026-12-01T10:00:05-03:00', fuente: 'ecommerce',
  datos: {
    id_venta: 3001, id_pedido: 9001, id_cliente: 55, id_pago: 'PAY-2026-0001', monto_total: 45990,
    metodo_pago: 'transferencia', estado_pago: 'pagada',
    fecha_confirmacion: '2026-12-01T09:58:00-03:00', referencia_transaccion: 'TRX-ABC123',
  },
});
// Mismas opciones que el ValidationPipe global de main.ts.
function errores(Clase, plano) {
  return validateSync(plainToInstance(Clase, plano), { whitelist: true, forbidNonWhitelisted: true });
}
const camposConError = (lista, prefijo = '') => lista.flatMap(e => e.children?.length
  ? camposConError(e.children, prefijo + e.property + '.') : [prefijo + e.property]);

test('DTO: acepta el evento del contrato', () => {
  assert.deepEqual(errores(EventoCobroConfirmadoDto, evento()), []);
  const tarjeta = evento(); tarjeta.datos.metodo_pago = 'tarjeta';
  assert.deepEqual(errores(EventoCobroConfirmadoDto, tarjeta), []);
});

test('DTO: rechaza sobre, tipos y valores fuera del contrato', () => {
  const casos = [
    [e => { e.tipo = 'cobro.pendiente'; }, 'tipo'],
    [e => { e.version = 2; }, 'version'],
    [e => { e.fuente = 'ventas'; }, 'fuente'],
    [e => { e.id_evento = 'no-uuid'; }, 'id_evento'],
    [e => { e.fecha = '2026-12-01T10:00:05'; }, 'fecha'],
    [e => { delete e.datos; }, 'datos'],
    [e => { e.datos.metodo_pago = 'efectivo'; }, 'datos.metodo_pago'],
    // Estados de E-Commerce que no son un cobro completo, y el valor de la versión anterior del contrato.
    ...['pendiente', 'abierta', 'revision', 'expirada', 'fallida', 'confirmado']
      .map(estado => [e => { e.datos.estado_pago = estado; }, 'datos.estado_pago']),
    [e => { e.datos.monto_total = 45990.5; }, 'datos.monto_total'],
    [e => { e.datos.monto_total = 0; }, 'datos.monto_total'],
    [e => { e.datos.id_venta = '3001'; }, 'datos.id_venta'],
    [e => { e.datos.id_pedido = -1; }, 'datos.id_pedido'],
    [e => { e.datos.id_pago = 'con espacio'; }, 'datos.id_pago'],
    [e => { e.datos.id_pago = 'x'.repeat(65); }, 'datos.id_pago'],
    [e => { e.datos.fecha_confirmacion = '2026-12-01'; }, 'datos.fecha_confirmacion'],
    [e => { e.datos.referencia_transaccion = '   '; }, 'datos.referencia_transaccion'],
    [e => { e.datos.referencia_transaccion = 'x'.repeat(101); }, 'datos.referencia_transaccion'],
  ];
  for (const [cambiar, campo] of casos) {
    const e = evento(); cambiar(e);
    assert.ok(camposConError(errores(EventoCobroConfirmadoDto, e)).includes(campo), campo);
  }
});

test('DTO: rechaza campos desconocidos en el sobre y en los datos', () => {
  const e = evento(); e.extra = 1;
  assert.ok(camposConError(errores(EventoCobroConfirmadoDto, e)).includes('extra'));
  const d = evento(); d.datos.cuotas = 2;
  assert.ok(camposConError(errores(EventoCobroConfirmadoDto, d)).includes('datos.cuotas'));
});

test('DTO: filtros de la bandeja', () => {
  assert.deepEqual(errores(FiltrosCobroDto, { estado: 'pendiente', metodo_pago: 'transferencia', venta: '3001', pedido: '9001' }), []);
  assert.ok(errores(FiltrosCobroDto, { estado: 'ejecutada' }).length > 0);
  assert.ok(errores(FiltrosCobroDto, { metodo_pago: 'efectivo' }).length > 0);
});

test('idempotencia: un reenvío es igual solo si coinciden todos los datos comparados', () => {
  const previo = { id_venta: '3001', id_pedido: '9001', id_cliente: '55', metodo_pago: 'transferencia', referencia_transaccion: 'TRX-ABC123', monto: '45990.00' };
  const d = evento().datos;
  assert.equal(mismoCobro(previo, d), true);
  for (const [campo, valor] of [['id_venta', 3002], ['id_pedido', 9002], ['id_cliente', 56], ['metodo_pago', 'tarjeta'], ['referencia_transaccion', 'TRX-OTRA'], ['monto_total', 45991]]) {
    assert.equal(mismoCobro(previo, { ...d, [campo]: valor }), false, campo);
  }
});

test('estados: operación ⇄ autorización', () => {
  assert.equal(estadoAutorizacion('pendiente'), 'pendiente');
  assert.equal(estadoAutorizacion('ejecutada'), 'autorizada');
  assert.equal(estadoAutorizacion('rechazada'), 'rechazada');
  assert.equal(estadoOperacion('autorizada'), 'ejecutada');
  assert.equal(estadoOperacion('pendiente'), 'pendiente');
});

test('errores: la excepción propia conserva código y formato del contrato', () => {
  const e = new ErrorCobroException(409, 'COBRO_PARCIAL', 'El monto no coincide.');
  assert.equal(e.getStatus(), 409);
  assert.deepEqual(normalizarError(e), { statusCode: 409, error: 'Conflict', codigo: 'COBRO_PARCIAL', message: 'El monto no coincide.' });
});

test('errores: ValidationPipe distingue estado_pago del resto de los campos', () => {
  // NestJS antepone la ruta del campo anidado al mensaje.
  const soloEstado = new BadRequestException(['datos.' + MENSAJE_ESTADO_PAGO]);
  assert.equal(normalizarError(soloEstado).codigo, 'ESTADO_PAGO_NO_CONFIRMADO');
  assert.deepEqual(normalizarError(soloEstado).message, ['datos.' + MENSAJE_ESTADO_PAGO]);
  assert.equal(codigoValidacion(['datos.' + MENSAJE_ESTADO_PAGO, 'datos.monto_total must be an integer number']), 'FORMATO_INVALIDO');
  assert.equal(codigoValidacion('property extra should not exist'), 'FORMATO_INVALIDO');
  assert.equal(codigoValidacion([]), 'FORMATO_INVALIDO');
});

test('errores: excepciones genéricas reciben código por estado HTTP', () => {
  assert.equal(normalizarError(new ForbiddenException('sin autenticación')).codigo, 'NO_AUTORIZADO');
  assert.equal(normalizarError(new ConflictException('otro conflicto')).codigo, 'CONFLICTO');
  const interno = normalizarError(new InternalServerErrorException('detalle interno'));
  assert.deepEqual(interno, { statusCode: 500, error: 'Internal Server Error', codigo: 'ERROR_INTERNO', message: 'No se pudo completar la operación.' });
  assert.equal(normalizarError(new Error('inesperado')).codigo, 'ERROR_INTERNO');
  for (const status of [400, 403, 404, 409, 500, 503]) assert.ok(CODIGOS_ERROR_COBRO.includes(codigoPorEstado(status)), String(status));
});

test('errores: traduce disparadores, decidir_operacion y UNIQUE de PostgreSQL', () => {
  const pg = props => ({ driverError: props });
  assert.equal(traducirErrorDb(pg({ code: 'P0001', hint: 'PEDIDO_CON_OTRA_VENTA', message: 'El pedido 1 ya está asociado' })).codigo, 'PEDIDO_CON_OTRA_VENTA');
  assert.equal(traducirErrorDb(pg({ code: 'P0001', hint: 'VENTA_YA_COBRADA', message: 'La venta ya tiene un cobro vigente' })).getStatus(), 409);
  assert.equal(traducirErrorDb(pg({ code: 'P0001', message: 'Caja inexistente o inactiva' })).codigo, 'CAJA_NO_DISPONIBLE');
  assert.equal(traducirErrorDb(pg({ code: 'P0001', message: 'Obligación no ejecutable o saldo pendiente insuficiente' })).codigo, 'VENTA_YA_COBRADA');
  assert.equal(traducirErrorDb(pg({ code: '23505', constraint: 'uq_solicitud_referencia' })).codigo, 'ID_PAGO_REUTILIZADO');
  assert.equal(traducirErrorDb({ code: '23505', constraint: 'uq_cobro_evento' }).codigo, 'CONFLICTO');
  // Un HINT que no es un código del contrato no se usa; errores ajenos siguen el tratamiento general.
  assert.equal(traducirErrorDb(pg({ code: 'P0001', hint: 'otra cosa', message: 'Otro error' })), null);
  assert.equal(traducirErrorDb(pg({ code: '23514' })), null);
  assert.equal(traducirErrorDb(new Error('sin código')), null);
  assert.equal(traducirErrorDb(undefined), null);
});

test('fechas, descripción y usuario de sistema', () => {
  const ahora = Date.parse('2026-12-01T12:00:00Z');
  assert.equal(noEsFuturo('2026-12-01T12:04:59Z', ahora), true);
  assert.equal(noEsFuturo('2026-12-01T12:05:01Z', ahora), false);
  assert.equal(fechaEmision('2026-12-01T23:30:00-03:00'), '2026-12-01');
  assert.equal(descripcionCobro(9001, 3001), 'Cobro pedido 9001, venta 3001');
  assert.equal(idUsuarioValido(' 1 '), '1');
  for (const v of [undefined, '', '0', '-1', '1.5', 'abc', '99999999999999999999']) assert.equal(idUsuarioValido(v), null, String(v));
});
