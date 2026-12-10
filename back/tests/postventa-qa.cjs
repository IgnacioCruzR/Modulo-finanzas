const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');

const fecha = '2025-11-21T13:05:00Z';
const clavePago = venta => `QA-POSTVENTA-${venta}`;

function crearPuentePostventa(opciones = {}) {
  const resoluciones = new Map();
  const registros = new Map([
    ['9001', { monto: 2 }], ['9002', { monto: 3 }],
    ['9101', { monto: 10 }], ['9103', { monto: 1 }], ['9104', { monto: 1 }],
    ['9201', { monto: 25000 }], ['9202', { monto: 100000 }], ['9203', { monto: 76000 }],
    ['9204', { monto: 50000 }], ['9205', { monto: 50000 }],
    ['9206', { monto: 1000, id_pago: 'QA-PAGO-INEXISTENTE' }],
    ['9207', { monto: 1000, id_venta: '7008', id_pedido: '97008', id_pago: clavePago(7008) }],
    ['9208', { monto: 1000, id_pedido: '97008' }], ['9209', { monto: 1000, estado: 'pendiente' }],
    ['9211', { monto: 9500 }], ['9212', { monto: 1000, id: '999' }], ['9213', { monto: 1.5 }],
    ['9214', { monto: 1000, moneda: 'USD' }], ['9215', { monto: 1000, habilitada: false }],
    ['9216', { monto: 1000, id_venta: '7008' }],
  ]);
  return createServer(async (req, res) => {
    const idResolucion = /^\/api\/postventa\/reembolsos\/(\d+)\/notificacion-finanzas$/.exec(req.url)?.[1];
    if (idResolucion) {
      const intentos = resoluciones.get(idResolucion) ?? [];
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'GET') return res.end(JSON.stringify(intentos));
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      intentos.push({ cuerpo: JSON.parse(Buffer.concat(chunks)), clave: req.headers['idempotency-key'] });
      resoluciones.set(idResolucion, intentos);
      res.statusCode = idResolucion === '9301' && intentos.length === 1 ? 503 : 200;
      return res.end('{}');
    }
    const id = /^\/api\/postventa\/reembolsos\/(\d+)$/.exec(req.url)?.[1];
    const detalle = registros.get(id);
    res.setHeader('Content-Type', 'application/json');
    if (id === '9210') { res.statusCode = 503; return res.end('{}'); }
    if (!detalle) { res.statusCode = 404; return res.end('{}'); }
    const venta = Number(id) < 9200 ? 7006 : 7007;
    const monto = opciones.formulario && id === '9001' ? 1000 : detalle.monto;
    res.end(JSON.stringify({
      id, habilitada: true, id_venta: String(venta), id_pedido: String(90000 + venta), id_pago: clavePago(venta),
      moneda: 'CLP', estado: 'aprobado', motivo: 'Devolución de producto', fecha_solicitud: fecha, ...detalle, monto,
    }));
  });
}

async function prepararPagoPostventa(base, venta = 7006, metodo_pago = 'tarjeta') {
  const response = await fetch(base + '/integracion/ecommerce/cobros', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.FINANZAS_TEST_TOKEN}` },
    body: JSON.stringify({ id_evento: randomUUID(), fuente: 'ecommerce', tipo: 'cobro.confirmado', version: 1, fecha,
      datos: { id_venta: venta, id_pedido: 90000 + venta, id_cliente: 55, id_pago: clavePago(venta), monto_total: 100000,
        metodo_pago, estado_pago: 'pagada', fecha_confirmacion: fecha, referencia_transaccion: `TRX-${venta}` } }),
  });
  const body = await response.json();
  assert.equal(response.status, 201, JSON.stringify(body));
  return body;
}

module.exports = { crearPuentePostventa, prepararPagoPostventa };

if (require.main === module) {
  if (process.env.FINANZAS_TEST_ISOLATED !== '1' || process.env.DB_NAME !== 'erp_local' || !['db', '127.0.0.1'].includes(process.env.DB_HOST)) {
    throw new Error('El simulador requiere un entorno efímero de pruebas.');
  }
  if (process.argv[2] === 'preparar') {
    prepararPagoPostventa(`http://127.0.0.1:${process.env.PORT ?? 3000}/api/finanzas`).catch(error => {
      console.error(error);
      process.exitCode = 1;
    });
  } else {
    crearPuentePostventa({ formulario: process.env.POSTVENTA_QA_FORMULARIO === '1' }).listen(3081, '127.0.0.1');
  }
}
