# Contrato de integración Compras ⇄ Finanzas (v1)

> **Flujo histórico basado en facturas y solicitudes.** Para el nuevo MVP propuesto
> (OC completada, pago completo y consultas REST), ver
> [Integración Compras REST](INTEGRACION_COMPRAS_REST.md). Esa implementación está
> preparada y tiene pruebas aisladas con ambos backends reales; permanece deshabilitada
> para datos reales hasta acordar alcance histórico y montos definitivos. No aplicar este contrato
> histórico como requisito de facturación del nuevo MVP ni borrar datos anteriores.
Actualizado: 28 de noviembre de 2026.

Este documento es la propuesta de acuerdo con el equipo de Compras. La fuente de
verdad en código es [`integracion-compras.contrato.ts`](../back/Finanzas/v2/contratos/integracion-compras.contrato.ts):
otros equipos pueden compartirlo junto con el [tipo de sobre común](../back/Finanzas/v2/contratos/evento-erp.contrato.ts).
Los POST de Compras reciben los cuerpos planos de este documento. Los sobres propuestos para
esos mismos cuerpos están en el [estándar de eventos ERP](CONTRATO_EVENTOS_ERP.md#compras-y-finanzas).

Para resultados financieros, el acuerdo vigente es la consulta REST por `referencia_externa`. El sobre Outbox de la sección 4 se conserva como referencia técnica para integraciones por eventos. [Contratos de salida ERP](CONTRATOS_SALIDA_ERP.md)

| Tarea | Entregable |
|---|---|
| Definir DTOs y contrato de recepción de facturas validadas | §2 · `RecibirFacturaValidadaDto` en [`compras.dto.ts`](../back/Finanzas/v2/compras/compras.dto.ts) |
| Definir contrato de solicitudes y resultados de pago | §3 · `SolicitudPagoComprasDto` y `ResultadoPago` |
| Implementar migración incremental (DDL y entidades TypeORM) | §6 · [`08_integracion_compras.sql`](../database/local/sql/08_integracion_compras.sql), reversa `.down.sql`, [`compras.entities.ts`](../back/Finanzas/v2/compras/compras.entities.ts) |
| Implementar persistencia de notificaciones (migración y Outbox) | §5 · tabla `evento_outbox`, disparadores diferidos y [`outbox.service.ts`](../back/Finanzas/v2/outbox/outbox.service.ts) |

## 1. Convenciones
- Prefijo `/api/finanzas`. JSON UTF-8. Los campos desconocidos se rechazan con `400`.
- **Entradas**: IDs y montos como números JSON. Los montos de factura son CLP enteros.
  Los montos de pago admiten hasta dos decimales.
- **Salidas**: BIGINT y NUMERIC como cadenas (`"119000.00"`), igual que el resto de la API.
- **Fechas**: `DATE` como `YYYY-MM-DD`. Los instantes van en ISO 8601 con zona (`Z` u offset).
- **Idempotencia**: cada entrada tiene una clave del módulo origen. Si se reenvía el mismo
  cuerpo, Finanzas responde `200` con el registro existente. Si la clave llega con otros
  datos, responde `409`. La primera creación responde `201`.
- **Autenticación**: por ahora se usa el mismo guard que el resto de la API. La identidad
  servicio a servicio queda pendiente del acuerdo con RRHH (ver §7).

| HTTP | Significado |
|---|---|
| 200 / 201 | Reenvío idempotente / creación |
| 400 | Formato, tipo o validación de campo; OC inexistente en Compras |
| 404 | Factura o solicitud no registrada en Finanzas |
| 409 | Clave reutilizada con otros datos, folio duplicado, saldo insuficiente u obligación anulada o pagada |
| 503 | Compras no disponible para validar la OC (ver `INTEGRATION_ORDEN_COMPRA_*`) |

## 2. Recepción de facturas validadas
`POST /api/finanzas/integracion/compras/facturas-validadas`

Compras envía la factura **después de validarla** contra la OC y la recepción. Finanzas no
vuelve a validar cantidades ni precios: registra el documento, lo vincula a la cuenta por
pagar de la OC y lo deja disponible para solicitudes de pago.

| Campo | Tipo | Oblig. | Validación |
|---|---|---|---|
| `id_factura_compras` | entero > 0 | sí | ID de la factura en Compras. **Clave de idempotencia** |
| `id_oc` | entero > 0 | sí | Debe existir y estar habilitada en Compras (adaptador `orden_compra`) |
| `id_proveedor` | entero > 0 | sí | Referencia lógica al proveedor en Compras |
| `rut_proveedor` | texto | sí | RUT del emisor. Se aceptan puntos. El DV se valida con módulo 11 y se guarda como `76086428-5` |
| `tipo_dte` | 33 \| 34 | no | 33 por defecto (afecta); 34 = exenta |
| `folio` | entero > 0 | sí | Único por `(rut_proveedor, tipo_dte, folio)` |
| `monto_neto` | entero ≥ 0 | sí | > 0 si tipo 33; = 0 si tipo 34 |
| `monto_exento` | entero ≥ 0 | no | 0 por defecto |
| `monto_iva` | entero ≥ 0 | sí | = 0 si tipo 34. El cálculo del IVA es responsabilidad de Compras |
| `monto_total` | entero > 0 | sí | = neto + exento + IVA |
| `fecha_emision` | `YYYY-MM-DD` | sí | |
| `fecha_vencimiento` | `YYYY-MM-DD` | no | ≥ emisión |
| `fecha_validacion` | ISO 8601 con zona | sí | ≥ emisión, no futura (tolerancia: 5 min) |
| `id_validador` | entero > 0 | sí | Usuario de Compras que validó |

**Reglas**
- Si la OC aún no tiene cuenta por pagar, Finanzas la crea por el `monto_total` de la factura,
  con sus fechas. Si ya existe, la factura se vincula a ella.
- La suma de facturas de una OC no puede superar el total de su cuenta por pagar (`409`).
  Una OC que se factura en varias partes debe registrarse antes con
  `POST /cuentas-pagar` por su total.
- Una OC con obligación anulada no recibe facturas (`409`).
- Las facturas son inmutables. Las notas de crédito y las anulaciones quedan fuera de v1 (§7).

```json
{
  "id_factura_compras": 501, "id_oc": 7001, "id_proveedor": 42,
  "rut_proveedor": "76.086.428-5", "tipo_dte": 33, "folio": 1001,
  "monto_neto": 100000, "monto_iva": 19000, "monto_total": 119000,
  "fecha_emision": "2026-11-20", "fecha_vencimiento": "2026-12-20",
  "fecha_validacion": "2026-11-21T10:00:00-03:00", "id_validador": 7
}
```

La respuesta (`201`/`200`) incluye la factura almacenada y su saldo calculado:
`monto_pagado` (pagos ejecutados), `monto_en_proceso` (solicitudes pendientes),
`saldo_disponible` (total − pagado − en proceso) y `obligacion`
(`id_cxp`, `estado`, `monto_total`, `saldo_pendiente`).

Consultas: `GET /integracion/compras/facturas-validadas/:id_factura_compras` y
`GET /facturas-proveedor?orden_compra=&proveedor=`.

## 3. Solicitudes y resultados de pago
`POST /api/finanzas/integracion/compras/solicitudes-pago`

| Campo | Tipo | Oblig. | Validación |
|---|---|---|---|
| `referencia_externa` | texto | sí | ID de la solicitud en Compras: 1–64 caracteres `[A-Za-z0-9._:-]`, empieza con alfanumérico. **Clave de idempotencia** |
| `id_factura_compras` | entero > 0 | sí | Factura ya recibida (§2); si no existe, `404` |
| `monto` | número > 0 | sí | Hasta 2 decimales, ≤ `saldo_disponible` de la factura y ≤ saldo de la obligación |
| `metodo_pago` | `efectivo` \| `transferencia` \| `tarjeta` \| `simulado` | no | Si se omite, se exige al aprobar |
| `descripcion` | texto ≤ 2000 | no | Por defecto: `Pago factura 33 N° 1001, OC 7001` |
| `id_solicitante` | entero > 0 | no | Usuario de Compras |

Se permiten pagos parciales: varias solicitudes por factura mientras el saldo alcance.
El reenvío idempotente compara `id_factura_compras` y `monto`. Después de un rechazo,
Compras debe usar una **nueva** `referencia_externa`: la anterior siempre devuelve el rechazo.

### Identificadores
| Identificador | Dueño | Uso |
|---|---|---|
| `referencia_externa` | Compras | Clave de la solicitud; consulta del resultado |
| `id_factura_compras` | Compras | Clave de la factura |
| `id_oc`, `id_proveedor` | Compras | Referencias lógicas, sin FK hacia otros esquemas |
| `id_operacion` | Finanzas | Operación financiera (la solicitud de pago interna) |
| `id_factura`, `id_cxp`, `id_solicitud` | Finanzas | Claves internas |
| `id_mov_fin` | Finanzas | Referencia del egreso registrado en caja |

### Estados
```
             aprobar (con método) ──► ejecutada   (genera movimiento de egreso)
pendiente ──┤
             rechazar (con motivo) ──► rechazada   (sin movimiento; libera saldo de la factura)
```
Ambos estados finales son definitivos. Aprobar y ejecutar ocurren en una misma transacción,
como en el resto del modelo central. Si al aprobar falla la caja o el saldo, la operación
queda `pendiente` y no se emite evento.

### Resultado
Compras consulta el `ResultadoPago` con `GET /api/finanzas/integracion/compras/solicitudes-pago/{referencia_externa}`. La consulta devuelve `200` con el estado vigente o `404` si la referencia es desconocida. La respuesta del POST original comparte ese formato.

```json
{
  "id_operacion": "29", "estado": "ejecutada", "origen": "proveedor",
  "monto": "100000.00", "moneda": "CLP", "metodo_pago": "transferencia",
  "descripcion": "Pago factura 33 N° 1001, OC 7001",
  "fecha_solicitud": "2026-11-28T21:59:13.380501-03:00",
  "fecha_ejecucion": "2026-11-28T21:59:13.399511-03:00",
  "solicitud": { "id_solicitud": "1", "modulo_origen": "compras", "referencia_externa": "SP-2026-0001",
                 "id_solicitante": "7", "fecha_registro": "2026-11-28T21:59:13.380501-03:00" },
  "referencias": { "id_cxp": "14", "id_oc": "7001", "id_factura": "1", "id_factura_compras": "501",
                   "id_proveedor": "42", "rut_proveedor": "76086428-5", "tipo_dte": 33, "folio": "1001" },
  "obligacion": { "estado": "parcial", "saldo_pendiente": "19000.00" },
  "autorizacion": { "decision": "aprobada", "observacion": null, "id_autorizador": "1",
                    "fecha_autorizacion": "2026-11-28T21:59:13.399511-03:00" },
  "movimiento": { "id_mov_fin": "20", "tipo_flujo": "egreso",
                  "fecha_movimiento": "2026-11-28T21:59:13.399511-03:00" }
}
```
`autorizacion` es `null` mientras está pendiente. En un rechazo, `autorizacion.observacion`
es el motivo y `movimiento` es `null`. `obligacion` refleja el saldo al confirmar la transacción.
`fecha_ejecucion` e `id_mov_fin` acreditan la ejecución local en caja. La confirmación bancaria requiere evidencia externa.

## 4. Formato de notificación

Esta sección describe el transporte genérico incluido en Finanzas. El acuerdo de Compras se cumple mediante la consulta REST de la sección 3.
Cada cambio de estado de una operación genera **un** evento:

| `tipo` | Cuándo |
|---|---|
| `pago.solicitado` | Se crea la operación (por integración o desde Finanzas) |
| `pago.ejecutado` | Se aprueba y ejecuta |
| `pago.rechazado` | Se rechaza |

El `destinatario` se deduce del origen: cuentas por pagar → `compras`; cuentas por cobrar →
`ventas`; reembolsos → `postventa`. El sobre es el mismo en push y pull:

```json
{
  "id_evento": "2b0c1f3e-6a43-4a8e-9a55-0f0e1c3f7c11",
  "tipo": "pago.ejecutado",
  "version": 1,
  "secuencia": "12",
  "fecha": "2026-11-28T12:00:00.000Z",
  "fuente": "finanzas",
  "destinatario": "compras",
  "agregado": { "tipo": "operacion_financiera", "id": "29" },
  "datos": { "…": "ResultadoPago, §3" }
}
```

**Push** (si `OUTBOX_PUBLICADOR_ENABLED=true`): `POST` a `OUTBOX_COMPRAS_URL` con estas cabeceras:
- `Content-Type: application/json`
- `Idempotency-Key: <id_evento>`
- `X-Finanzas-Evento: <tipo>`
- `X-Finanzas-Firma: sha256=<hex>`: HMAC-SHA256 del cuerpo exacto con `OUTBOX_SECRETO`.
  Fuera del entorno local, el publicador no arranca sin secreto.

El receptor debe responder `2xx` para confirmar. Un `4xx` (salvo 408 o 429) se considera
definitivo y el evento queda `fallido`. Un `5xx`, un timeout o un error de red se reintentan
con espera exponencial (base `OUTBOX_ESPERA_BASE_MS`, tope 1 h) hasta `OUTBOX_MAX_INTENTOS`.
Un evento fallido se reencola con `POST /api/finanzas/eventos/:id_evento/reintentar`.

**Pull** (siempre disponible): `GET /api/finanzas/eventos?destinatario=compras&desde_secuencia=<cursor>&limite=100`
devuelve `{ "eventos": [...], "ultima_secuencia": "12" }`. El consumidor guarda
`ultima_secuencia` y la envía como `desde_secuencia` en la siguiente lectura.

**Garantías para el consumidor**
- Entrega **al menos una vez**: deduplicar por `id_evento`.
- En pull, el orden por `secuencia` es estricto. En push, un reintento puede adelantar un
  evento posterior. Por eso un estado final (`ejecutada`/`rechazada`) nunca debe
  sobrescribirse con `pendiente`.
- Un evento existe **solo si** su transacción confirmó (ver §5).

## 5. Persistencia de notificaciones (Outbox)
- `finanzas.evento_outbox` guarda el sobre (`id_evento`, `tipo_evento`, `version`, `agregado_*`,
  `destinatario`, `payload`) y el estado de entrega (`pendiente` → `publicado` | `fallido`,
  `intentos`, `proximo_intento`, `ultimo_error`, `fecha_publicacion`).
- Los eventos los escriben **disparadores diferidos** sobre `operacion_financiera`
  (`AFTER INSERT` y `AFTER UPDATE OF estado`, `DEFERRABLE INITIALLY DEFERRED`). Se ejecutan al
  confirmar, en la misma transacción que la decisión. Así, `datos` ya incluye la solicitud,
  la autorización y el movimiento, y un rollback no deja eventos huérfanos. Cubre también las
  operaciones creadas por seeders o por `decidir_operacion` directo.
- `UNIQUE (agregado_tipo, agregado_id, tipo_evento)` garantiza un evento por transición.
- El contenido es inmutable. Un evento publicado no vuelve a pendiente y solo los publicados se
  pueden purgar.
- El publicador reserva un evento justo antes de enviarlo con `FOR UPDATE SKIP LOCKED`.
  La migración 17 separa `reserva_token` y `reserva_vence_en` de la fecha de reintento.
  Solo el titular de una reserva vigente puede registrar el resultado.
  Una reserva vencida vuelve a quedar disponible tras una caída.
  Si se pierde una respuesta, el reenvío conserva el UUID y el mismo
  `Idempotency-Key` para que el receptor deduplique. [Actualización local](../database/local/USO_LOCAL.md#actualizar-outbox-a-la-migración-17)
- Monitoreo: `GET /api/finanzas/eventos/resumen` y el campo `outbox` de `/salud`.

Variables: `OUTBOX_PUBLICADOR_ENABLED`, `OUTBOX_INTERVALO_MS` (5000), `OUTBOX_LOTE` (hasta 20 eventos por ciclo por defecto),
`OUTBOX_MAX_INTENTOS` (10), `OUTBOX_TIMEOUT_MS` (5000), `OUTBOX_ESPERA_BASE_MS` (5000),
`OUTBOX_{COMPRAS,VENTAS,POSTVENTA}_URL` y `OUTBOX_SECRETO`.

## 6. Migración incremental 08
`database/local/sql/08_integracion_compras.sql` es aditiva y transaccional:
- Agrega `factura_proveedor`, `solicitud_pago` y `evento_outbox`, con 3 FK internas
  (en total quedan 9 tablas y 8 FK, todas internas al esquema `finanzas`).
- Agrega `UNIQUE (id_cxp, id_oc)` en `cuenta_pagar` para la FK compuesta de la factura, que
  impide que una factura apunte a una OC distinta de la de su obligación.
- Agrega disparadores de reglas (suma de facturas ≤ obligación; solicitudes vigentes ≤ factura;
  coherencia de módulo y origen), de inmutabilidad y de Outbox.
- No modifica filas existentes ni funciones de 06. Compara el saldo de caja y los conteos antes
  y después, y aborta si cambian. Se niega a ejecutarse dos veces.
- Reversa: `08_integracion_compras.down.sql`. Se niega a ejecutarse si hay facturas,
  solicitudes o eventos sin publicar.

Base existente (respaldar antes, como indica [USO_LOCAL](../database/local/USO_LOCAL.md)):
```powershell
Get-Content -Raw database/local/sql/08_integracion_compras.sql | docker exec -i finanzas-postgres-local psql -U erp_user -d erp_local -v ON_ERROR_STOP=1
```
Una instalación nueva aplica 01 → 02 → 04 → 06 → 08 automáticamente. `/salud` informa
`integracion_compras: "activa"` o `"migracion-08-pendiente"`.

Entidades TypeORM: `FacturaProveedor`, `SolicitudPago` y `EventoOutbox` en
`compras.entities.ts`, registradas en `FinanzasV2Module`. Se mantiene `synchronize=false`:
el DDL es la fuente de verdad.

## 7. Puntos abiertos con Compras
1. **Autenticación servicio a servicio** de Compras hacia Finanzas para sus rutas REST.
2. **Validación del proveedor**: `id_proveedor` y `rut_proveedor` se guardan como referencia;
   no hay adaptador de lectura del maestro de proveedores.
3. **Notas de crédito y anulación de facturas**: fuera de v1. Hoy las facturas son inmutables.
4. **Tolerancia de IVA**: Finanzas no recalcula el 19 %; confía en la validación de Compras.
5. **Facturación parcial de una OC**: confirmar que Compras registra la obligación por el total
   de la OC antes de la primera factura parcial.
