// Inyeccion de fallos de transporte de QA. Las respuestas exitosas proceden de RRHH real.
// No genera identidades, liquidaciones ni resultados financieros.
const http = require('node:http');
const fs = require('node:fs');
let hold = true, lost = false;
const attempts = [];
http.createServer(async (req, res) => {
  if (req.url === '/_qa/status') { res.end('ok'); return; }
  if (req.url === '/_qa/release' && req.method === 'POST') { hold = false; res.end('ok'); return; }
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const callback = /\/resultado-financiero$/.test(req.url);
  let data; try { data = JSON.parse(body.toString()); } catch {}
  if (callback) {
    attempts.push({ url: req.url, eventId: data?.eventId, idempotencyKey: req.headers['idempotency-key'], status: data?.status });
    fs.writeFileSync('/app/transport.json', JSON.stringify(attempts, null, 2));
  }
  if (hold && req.url === '/hr/liquidaciones/506/resultado-financiero') {
    res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"qa":"destino temporalmente no disponible"}'); return;
  }
  const upstream = http.request({ hostname: 'rrhh', port: 3000, path: req.url, method: req.method, headers: { ...req.headers, host: 'rrhh:3000' } }, response => {
    if (!lost && callback && data?.payrollId === 501 && data?.status === 'autorizada' && response.statusCode < 300) {
      lost = true;
      // RRHH ya confirmo su transaccion; solo se pierde la respuesta al emisor.
      response.resume(); response.on('end', () => res.destroy()); return;
    }
    res.writeHead(response.statusCode, response.headers); response.pipe(res);
  });
  upstream.on('error', () => { if (!res.headersSent) res.writeHead(503); res.end(); });
  upstream.end(body);
}).listen(3100, '0.0.0.0');
