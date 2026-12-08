# Contrato de integración E-Commerce y Ventas ⇄ Finanzas (v1)
Actualizado: 1 de diciembre de 2026. Estado: **propuesta**, pendiente de revisión por E-Commerce.

Este documento es la propuesta de acuerdo con el equipo de E-Commerce y Ventas. La fuente de
verdad en código es [`integracion-ecommerce.contrato.ts`](../back/Finanzas/v2/contratos/integracion-ecommerce.contrato.ts):
solo contiene tipos y otros equipos pueden copiarlo tal cual.

Objetivo acordado: registrar y autorizar los ingresos de las ventas realizadas en E-Commerce.

| Tarea | Entregable |
|---|---|
| Definir contrato de eventos de E-Commerce | Este documento y `integracion-ecommerce.contrato.ts` |
| Implementar recepción y procesamiento de cobros externos | §2, §3 y §7 · [`09_integracion_ecommerce.sql`](../database/local/sql/09_integracion_ecommerce.sql) con su reversa, [`ecommerce.dto.ts`](../back/Finanzas/v2/ecommerce/ecommerce.dto.ts), [`integracion-ecommerce.service.ts`](../back/Finanzas/v2/ecommerce/integracion-ecommerce.service.ts), [`integracion-ecommerce.controller.ts`](../back/Finanzas/v2/ecommerce/integracion-ecommerce.controller.ts) y [`ecommerce.entities.ts`](../back/Finanzas/v2/ecommerce/ecommerce.entities.ts) |
| Implementar validaciones, errores y notificaciones de cobro | §4 y §5 · [`errores-cobro.ts`](../back/Finanzas/v2/ecommerce/errores-cobro.ts) (excepción con código y filtro de las rutas de E-Commerce) y [`10_notificaciones_cobro.sql`](../database/local/sql/10_notificaciones_cobro.sql) con su reversa (bloque `cobro` en las notificaciones y código de error en los disparadores) |

## 1. Convenciones
Son las mismas que en el [contrato de Compras](CONTRATO_INTEGRACION_COMPRAS.md#1-convenciones):
- Prefijo `/api/finanzas`. JSON UTF-8. Los campos desconocidos se rechazan con `400`.
- **Entradas**: IDs internos de E-Commerce como números JSON. Montos en CLP enteros.
- **Salidas**: BIGINT y NUMERIC como cadenas (`"45990.00"`), igual que el resto de la API.
- **Fechas**: los instantes van en ISO 8601 con zona (`Z` u offset).
- **Idempotencia**: la clave es `id_pago`. Si se reenvía el mismo cobro, Finanzas responde
  `200` con el registro existente. Si el `id_pago` llega con otros datos, responde `409`.
  La primera recepción responde `201`.
- **Autenticación**: por ahora se usa el mismo guard que el resto de la API. La identidad
  servicio a servicio queda pendiente del acuerdo con RRHH (ver §8).
- **Solo endpoints entre módulos**: Finanzas nunca lee ni escribe tablas de E-Commerce, y
  E-Commerce nunca lee ni escribe tablas de Finanzas. Todo intercambio pasa por los endpoints de
  este contrato (§2, §3, §5 y §6).

| HTTP | Significado |
|---|---|
| 200 / 201 | Reenvío idempotente / registro nuevo |
| 400 | Formato, tipo o validación de campo; `estado_pago` distinto de `pagada`; venta inexistente en E-Commerce |
| 404 | Cobro no registrado en Finanzas |
| 409 | `id_pago` reutilizado con otros datos, venta ya cobrada o anulada, cobro parcial, pedido asociado a otra venta |
| 503 | E-Commerce no disponible para validar la venta, o integración sin configurar |

### Acuerdos de integración y cómo se cumplen
| Acuerdo | Regla del contrato |
|---|---|
| E-Commerce notifica los cobros confirmados con eventos automáticos | Evento `cobro.confirmado` (§2), enviado por E-Commerce sin intervención manual |
| Una venta por cada pedido pagado | Un `id_pedido` siempre corresponde al mismo `id_venta`, y una venta tiene una sola cuenta por cobrar |
| Las transferencias las valida y autoriza Finanzas | `transferencia` queda `pendiente` hasta que un analista decide (§3) |
| Solo cobros completos, sin pagos parciales | `monto_total` debe ser igual al total de la cuenta por cobrar y la cobra completa (§2) |
| La autorización no genera un segundo cobro | Finanzas **solo registra** el ingreso: no contacta a la pasarela ni al banco. Hay idempotencia por `id_pago`, una sola decisión por operación y un solo cobro vigente por venta |

## 2. Recepción de cobros confirmados
`POST /api/finanzas/integracion/ecommerce/cobros`

E-Commerce envía el evento **cuando su pago queda en estado `pagada`**:
- **Tarjeta**: cuando la pasarela de pagos (Stripe) confirma el cobro. El punto natural es el
  webhook de Stripe de E-Commerce, el mismo donde hoy avisa a CRM e Inventario.
- **Transferencia**: cuando E-Commerce da la transferencia por informada (ver punto abierto 2).

Los pagos en `pendiente`, `abierta`, `revision`, `expirada` o `fallida` **no se envían**. En
particular, un pago en `revision` (monto cobrado distinto del pedido) lo concilia E-Commerce
antes de avisar. Finanzas registra el ingreso, lo vincula a la cuenta por cobrar de la venta y
lo autoriza según el método de pago.

### Sobre del evento
| Campo | Tipo | Oblig. | Validación |
|---|---|---|---|
| `id_evento` | UUID | sí | Generado por E-Commerce. Se guarda para trazabilidad |
| `tipo` | `"cobro.confirmado"` | sí | Único tipo admitido en v1 |
| `version` | `1` | sí | Versión del contrato |
| `fecha` | ISO 8601 con zona | sí | Instante de emisión del evento |
| `fuente` | `"ecommerce"` | sí | |
| `datos` | objeto | sí | Ver tabla siguiente |

### Datos del cobro
| Campo | Tipo | Oblig. | Validación |
|---|---|---|---|
| `id_venta` | entero > 0 | sí | Debe existir y estar habilitada en E-Commerce (adaptador `venta`, §6). Si E-Commerce no genera ventas, se acordará `id_venta = id_pedido` (punto abierto 1) |
| `id_pedido` | entero > 0 | sí | Pedido que originó la venta. Un pedido no puede asociarse a otra venta (`409`) |
| `id_cliente` | entero > 0 | sí | Referencia lógica al cliente en E-Commerce |
| `id_pago` | texto | sí | **ID interno del pago en E-Commerce**, no el ID de sesión de Stripe (que supera los 64 caracteres). 1–64 caracteres `[A-Za-z0-9._:-]`, empieza con alfanumérico. **Clave de idempotencia** |
| `monto_total` | entero > 0 | sí | CLP, moneda sin decimales. Debe ser igual al total de la venta |
| `metodo_pago` | `tarjeta` \| `transferencia` | sí | Ningún otro valor. Hoy E-Commerce solo cobra con tarjeta (Stripe) |
| `estado_pago` | `pagada` | sí | Vocabulario de E-Commerce. Cualquier otro estado responde `400` |
| `fecha_confirmacion` | ISO 8601 con zona | sí | Instante en que E-Commerce marcó el pago como pagado. No puede ser futura (tolerancia: 5 min) |
| `referencia_transaccion` | texto ≤ 100 | sí | **Tarjeta**: ID de la transacción en Stripe. **Transferencia**: código que el analista busca en la cartola |

```json
{
  "id_evento": "6f1d2c9a-3b7e-4c11-9a0e-5d2f8b7c4e21",
  "tipo": "cobro.confirmado",
  "version": 1,
  "fecha": "2026-12-01T10:00:05-03:00",
  "fuente": "ecommerce",
  "datos": {
    "id_venta": 3001, "id_pedido": 9001, "id_cliente": 55,
    "id_pago": "PAY-2026-0001", "monto_total": 45990,
    "metodo_pago": "transferencia", "estado_pago": "pagada",
    "fecha_confirmacion": "2026-12-01T09:58:00-03:00",
    "referencia_transaccion": "TRX-ABC123"
  }
}
```

**Reglas**
- Si la venta aún no tiene cuenta por cobrar, Finanzas la crea por `monto_total`, con fecha de
  emisión igual a la fecha de `fecha_confirmacion`. Si ya existe, el cobro se vincula a ella.
- **Sin pagos parciales**: si la cuenta ya existe, `monto_total` debe ser igual a su total y la
  cuenta debe estar `pendiente`. Si no, responde `409 COBRO_PARCIAL`.
- Una venta tiene como máximo **un cobro vigente** (pendiente o autorizado). Un segundo cobro
  con otro `id_pago` responde `409 VENTA_YA_COBRADA`.
- Si una transferencia se rechaza, la venta queda libre para un nuevo cobro, que debe llegar con
  un **nuevo** `id_pago`. El `id_pago` anterior siempre devuelve el rechazo.
- Una cuenta anulada no recibe cobros (`409 VENTA_ANULADA`).
- Si se reenvía el mismo `id_pago` con los mismos `datos`, responde `200`, aunque cambie
  `id_evento`. La comparación usa `id_venta`, `id_pedido`, `id_cliente`, `monto_total`,
  `metodo_pago` y `referencia_transaccion`.
- Los cobros son registros de auditoría inmutables. Las devoluciones las gestiona Postventa
  como reembolsos y quedan fuera de este contrato.

## 3. Procesamiento, estados y resultado
Cada cobro recibido crea una **operación financiera** de origen `cobro` sobre la cuenta por
cobrar de la venta. Lo que pasa después depende del método:

```
tarjeta        ──► Finanzas aprueba y ejecuta en la misma transacción ──► ejecutada (movimiento de ingreso)

                    analista aprueba ──► ejecutada (movimiento de ingreso)
transferencia ──► pendiente ──┤
                    analista rechaza (con motivo) ──► rechazada (sin movimiento)
```

- **Tarjeta**: la pasarela ya cobró. Finanzas autoriza al recibir el evento con un usuario de
  sistema (`ECOMMERCE_AUTORIZADOR_ID`, ver §8). Si la autorización falla, por ejemplo porque la
  cuenta cambió de estado, no se registra nada y se responde con el error.
- **Transferencia**: la operación queda `pendiente`. El analista la valida contra el banco y
  decide con `POST /api/finanzas/operaciones/:id_operacion/decision` (endpoint que ya existe).
  Rechazar exige motivo.
- Ambos estados finales son definitivos. Una segunda decisión responde `409` y no duplica
  movimientos.

### Correspondencia de estados
| Operación (Finanzas) | `estado_autorizacion` (E-Commerce) | `ingreso_registrado` |
|---|---|---|
| `pendiente` | `pendiente` | `false` |
| `ejecutada` | `autorizada` | `true` |
| `rechazada` | `rechazada` | `false` |

### Identificadores
| Identificador | Dueño | Uso |
|---|---|---|
| `id_pago` | E-Commerce | Clave del cobro; consulta del resultado |
| `id_venta`, `id_pedido`, `id_cliente` | E-Commerce | Referencias lógicas, sin FK hacia otros esquemas |
| `referencia_transaccion` | Pasarela (Stripe) o banco | Conciliación |
| `id_evento` (entrante) | E-Commerce | Trazabilidad del evento recibido |
| `id_operacion` | Finanzas | Operación financiera: ID de la autorización |
| `id_cxc`, `id_solicitud` | Finanzas | Claves internas |
| `id_mov_fin` | Finanzas | Movimiento de caja: comprobante del ingreso registrado |
| `id_evento` (saliente) | Finanzas | UUID de la notificación: deduplicación |

### Resultado
La respuesta del POST, `GET /api/finanzas/integracion/ecommerce/cobros/:id_pago` y el campo
`datos` de cada notificación tienen **el mismo formato** (`ResultadoCobro`). Es el
`ResultadoPago` del contrato de Compras más un bloque `cobro`, que contiene el output acordado:

| Output acordado | Campo |
|---|---|
| ID de operación financiera | `cobro.id_operacion` |
| Estado de autorización financiera | `cobro.estado_autorizacion` |
| Confirmación del registro del ingreso | `cobro.ingreso_registrado` |
| Fecha de registro financiero | `cobro.fecha_registro` (recepción en Finanzas) y `cobro.fecha_ingreso` (movimiento de caja) |
| ID del movimiento financiero | `cobro.id_mov_fin` |
| Motivo de rechazo | `cobro.motivo_rechazo` |

```json
{
  "id_operacion": "41", "estado": "ejecutada", "origen": "cobro",
  "monto": "45990.00", "moneda": "CLP", "metodo_pago": "transferencia",
  "descripcion": "Cobro pedido 9001, venta 3001",
  "fecha_solicitud": "2026-12-01T10:00:06.120000-03:00",
  "fecha_ejecucion": "2026-12-01T11:15:40.502000-03:00",
  "solicitud": { "id_solicitud": "7", "modulo_origen": "ventas", "referencia_externa": "PAY-2026-0001",
                 "id_solicitante": null, "fecha_registro": "2026-12-01T10:00:06.120000-03:00" },
  "referencias": { "id_cxc": "18", "id_venta": "3001" },
  "obligacion": { "estado": "pagada", "saldo_pendiente": "0.00" },
  "autorizacion": { "decision": "aprobada", "observacion": null, "id_autorizador": "1",
                    "fecha_autorizacion": "2026-12-01T11:15:40.502000-03:00" },
  "movimiento": { "id_mov_fin": "33", "tipo_flujo": "ingreso",
                  "fecha_movimiento": "2026-12-01T11:15:40.502000-03:00" },
  "cobro": {
    "id_operacion": "41", "id_venta": "3001", "id_pedido": "9001", "id_cliente": "55",
    "id_pago": "PAY-2026-0001", "metodo_pago": "transferencia",
    "referencia_transaccion": "TRX-ABC123",
    "fecha_confirmacion": "2026-12-01T09:58:00-03:00",
    "id_evento_origen": "6f1d2c9a-3b7e-4c11-9a0e-5d2f8b7c4e21",
    "estado_autorizacion": "autorizada", "ingreso_registrado": true,
    "fecha_registro": "2026-12-01T10:00:06.120000-03:00",
    "fecha_ingreso": "2026-12-01T11:15:40.502000-03:00",
    "id_mov_fin": "33", "motivo_rechazo": null
  }
}
```
Mientras la operación está pendiente, `autorizacion`, `movimiento`, `cobro.id_mov_fin` y
`cobro.fecha_ingreso` son `null`. En un rechazo, `cobro.motivo_rechazo` (igual a
`autorizacion.observacion`) explica la causa y `movimiento` es `null`.

### Consultas
| Método | Ruta | Uso |
|---|---|---|
| GET | `/integracion/ecommerce/cobros/:id_pago` | E-Commerce consulta el resultado de un cobro (`404` si no existe) |
| GET | `/cobros-ecommerce?estado=&metodo_pago=&venta=&pedido=` | Bandeja del front de Finanzas, por ejemplo transferencias pendientes por validar |
| POST | `/operaciones/:id_operacion/decision` | Ya existe: el analista aprueba o rechaza una transferencia |

## 4. Errores
Toda respuesta de error de las rutas de E-Commerce (§2 y §3) mantiene el formato de NestJS
y agrega un `codigo` estable, que E-Commerce puede usar en su lógica sin leer el texto. Incluye
los errores de validación del cuerpo y de autenticación. El resto de la API de Finanzas
conserva su formato sin `codigo`.

```json
{ "statusCode": 409, "error": "Conflict", "codigo": "COBRO_PARCIAL",
  "message": "El monto del cobro (40000.00) no coincide con el total de la venta (45990.00); no se aceptan pagos parciales." }
```

En los errores de validación, `message` es la lista de campos inválidos
(`["datos.monto_total must be an integer number"]`).

| HTTP | `codigo` | Cuándo | ¿Reintentar? |
|---|---|---|---|
| 400 | `FORMATO_INVALIDO` | Campo faltante, desconocido o con tipo o formato inválido; fecha futura | No: corregir el evento |
| 400 | `ESTADO_PAGO_NO_CONFIRMADO` | El único problema es `estado_pago` distinto de `pagada` (por ejemplo, un pago en `revision`) | Cuando el pago quede `pagada` |
| 400 | `VENTA_INEXISTENTE` | La venta no existe en E-Commerce | No |
| 403 | `NO_AUTORIZADO` | Sin credenciales válidas para la integración | No: revisar configuración |
| 404 | `COBRO_NO_ENCONTRADO` | Consulta de un `id_pago` no registrado | No |
| 409 | `ID_PAGO_REUTILIZADO` | El `id_pago` ya existe con otros datos | No |
| 409 | `VENTA_YA_COBRADA` | La venta tiene un cobro vigente o su cuenta está pagada | No: el ingreso ya existe |
| 409 | `COBRO_PARCIAL` | `monto_total` distinto del total de la cuenta por cobrar | No |
| 409 | `VENTA_ANULADA` | La cuenta por cobrar de la venta está anulada | No |
| 409 | `VENTA_NO_HABILITADA` | La venta existe, pero E-Commerce indica que no está habilitada para cobrar | No |
| 409 | `PEDIDO_CON_OTRA_VENTA` | El `id_pedido` ya está asociado a otro `id_venta`, o la venta a otro pedido | No |
| 409 | `CAJA_NO_DISPONIBLE` | La caja de Finanzas está inactiva | Sí, más tarde |
| 409 | `CONFLICTO` | Otro conflicto no clasificado (el detalle va en `message`) | No |
| 500 | `ERROR_INTERNO` | Error inesperado de Finanzas | Sí, con el mismo `id_pago` |
| 503 | `VENTA_NO_VERIFICABLE` | E-Commerce no responde, timeout o respuesta incompatible al validar la venta | Sí, con el mismo `id_pago` |
| 503 | `INTEGRACION_NO_CONFIGURADA` | Faltan las migraciones 09/10, `ECOMMERCE_AUTORIZADOR_ID`, o ese usuario no puede autorizar | Sí, cuando Finanzas lo configure |

Ante un `4xx`, E-Commerce **no debe reintentar** el mismo cuerpo. Ante un `5xx` o un timeout
debe reintentar con el **mismo** `id_pago`: la idempotencia garantiza que no se registre dos veces.

## 5. Notificaciones de cobro
Se reutiliza el Outbox existente, descrito en el
[contrato de Compras §4 y §5](CONTRATO_INTEGRACION_COMPRAS.md#4-formato-de-notificación):
mismo sobre, misma firma, mismos reintentos y misma consulta por pull. Las operaciones con
cuenta por cobrar ya se dirigen a `destinatario: "ventas"`.

| `tipo` | Significado para E-Commerce |
|---|---|
| `pago.solicitado` | Cobro registrado en Finanzas (`estado_autorizacion: pendiente`) |
| `pago.ejecutado` | Cobro autorizado e ingreso registrado en caja |
| `pago.rechazado` | Transferencia rechazada; el motivo va en `datos.cobro.motivo_rechazo` |

- `datos` es un `ResultadoCobro` (§3), **idéntico** a la respuesta de
  `GET /integracion/ecommerce/cobros/:id_pago`: ambos salen de `finanzas.datos_resultado_pago`
  (migración 10). En operaciones de cobro creadas directamente en Finanzas (sin E-Commerce),
  `datos.cobro` es `null`. Las notificaciones a Compras y Postventa no traen la clave `cobro`.
- El bloque `cobro` describe el estado **de cada evento**: en `pago.solicitado`,
  `estado_autorizacion` es `pendiente`, `ingreso_registrado` es `false` e `id_mov_fin` es `null`,
  aunque con tarjeta la operación ya esté ejecutada al publicarse.
- Con **tarjeta**, ambos eventos (`pago.solicitado` y `pago.ejecutado`) se generan en la misma
  transacción. En pull llegan en orden de `secuencia`. En push, un reintento puede invertirlos.
  Por eso un estado final nunca debe sobrescribirse con `pendiente`.
- **Push** (si `OUTBOX_PUBLICADOR_ENABLED=true`): `POST` a `OUTBOX_VENTAS_URL` con las
  cabeceras `Idempotency-Key`, `X-Finanzas-Evento` y `X-Finanzas-Firma` (HMAC-SHA256 con
  `OUTBOX_SECRETO`). El receptor responde `2xx` para confirmar.
- **Pull** (siempre disponible): `GET /api/finanzas/eventos?destinatario=ventas&desde_secuencia=<cursor>&limite=100`.
  **Es la opción recomendada para empezar**: E-Commerce hoy no tiene un endpoint para recibir
  avisos de Finanzas, y el pull no le exige crear ninguno.
- Entrega **al menos una vez**: E-Commerce debe deduplicar por `id_evento`.

## 6. Lo que Finanzas necesita de E-Commerce
| Endpoint (lado E-Commerce) | Uso | Estado |
|---|---|---|
| `GET {INTEGRATION_VENTA_URL}/{id_venta}` | Validar la venta con el adaptador `http-bridge`. Debe responder `200 application/json` con `{ "id": "<id_venta>", "habilitada": true }` ([contrato del puente](../back/Finanzas/v2/README.md#validación-externa)) | **Pendiente**. Hoy solo existe `GET /api/pedidos/cliente/:idCliente/:idPedido`, que exige la sesión del cliente ([MODELO_CENTRAL](MODELO_CENTRAL.md#contratos-observados-y-pendientes)) |
| `POST {OUTBOX_VENTAS_URL}` | Recibir notificaciones push (§5) | Opcional: no existe hoy, y el pull no lo requiere |

Se propone que la respuesta del puente incluya además `id_pedido`, `id_cliente` y
`monto_total`. Así Finanzas podría verificar que el pedido corresponde a la venta y detectar
cobros parciales aunque la cuenta por cobrar todavía no exista.

Finanzas **solo** obtiene datos de E-Commerce por estos endpoints y por el evento de §2. Nunca
consulta sus tablas, aunque estén en la misma base.

## 7. Migración incremental 09
[`database/local/sql/09_integracion_ecommerce.sql`](../database/local/sql/09_integracion_ecommerce.sql).
Aditiva y transaccional, con la misma estructura que la 08:
- Agrega `finanzas.cobro_ecommerce`: `id_cobro` PK, `id_solicitud` FK UNIQUE a `solicitud_pago`,
  `id_venta`, `id_pedido`, `id_cliente`, `metodo_pago`, `referencia_transaccion`,
  `fecha_confirmacion`, `id_evento_origen` UNIQUE y `fecha_recepcion`. El `id_pago` se guarda
  como `solicitud_pago.referencia_externa` con `modulo_origen = 'ventas'`, que ya es único.
  En total quedan 10 tablas y 9 FK, todas internas al esquema `finanzas`.
- Disparadores de reglas: el cobro pertenece a una operación pendiente de la cuenta de esa
  venta, un pedido corresponde siempre a la misma venta (y viceversa), y una venta tiene como
  máximo un cobro vigente (operación pendiente o ejecutada). También un disparador de
  inmutabilidad, que reutiliza `finanzas.registro_inmutable()`.
- No modifica filas existentes. Compara el saldo de caja y los conteos antes y después, y
  aborta si cambian. Se niega a ejecutarse dos veces. Reversa: `09_integracion_ecommerce.down.sql`.
- `/salud` informa `integracion_ecommerce: "activa"` o `"migracion-09-pendiente"`.

Base existente (respaldar antes, como indica [USO_LOCAL](../database/local/USO_LOCAL.md)):
```powershell
Get-Content -Raw database/local/sql/09_integracion_ecommerce.sql | docker compose -f compose.yaml -f compose.local.yaml exec -T postgres psql -U erp_user -d erp_local -v ON_ERROR_STOP=1
```
### Migración 10: errores y notificaciones
[`database/local/sql/10_notificaciones_cobro.sql`](../database/local/sql/10_notificaciones_cobro.sql).
No crea tablas ni modifica filas; reemplaza dos funciones:
- `finanzas.datos_resultado_pago` agrega el bloque `cobro` a las operaciones con cuenta por
  cobrar. La API (respuestas y bandeja) y el Outbox (notificaciones) usan esta misma función,
  así que ambos entregan exactamente el mismo formato. Para Compras y Postventa no cambia nada.
- `finanzas.validar_cobro_ecommerce` mantiene las reglas de 09 y agrega el código del contrato
  (`PEDIDO_CON_OTRA_VENTA`, `VENTA_YA_COBRADA`) en el `HINT` de la excepción. La API lo
  devuelve como `codigo`.
- Los eventos ya guardados en el Outbox no cambian. Verifica que saldo, historial y Outbox
  queden iguales, y se niega a ejecutarse dos veces. Reversa: `10_notificaciones_cobro.down.sql`
  (restaura las funciones de 08 y 09).
- `/salud` informa `integracion_ecommerce: "activa"`, `"migracion-09-pendiente"` o
  `"migracion-10-pendiente"`. Las rutas de E-Commerce responden `503 INTEGRACION_NO_CONFIGURADA`
  hasta que ambas estén aplicadas.

Una instalación nueva aplica 01 → 02 → 04 → 06 → 08 → 09 → 10 automáticamente. En una base
existente, aplicar 09 y luego 10 con el mismo comando de arriba.

Variables nuevas: `ECOMMERCE_AUTORIZADOR_ID` (usuario de sistema que autoriza los cobros con
tarjeta). Se reutilizan `INTEGRATION_VENTA_*`, `OUTBOX_VENTAS_URL` y `OUTBOX_SECRETO`.

## 8. Puntos abiertos con E-Commerce
1. **¿Quién genera la venta?** El acuerdo dice "una venta por cada pedido pagado", pero hoy
   E-Commerce no genera ventas al confirmar un pago. Si no lo implementa, se propone usar
   **`id_venta = id_pedido`**: como la relación es uno a uno, funciona sin cambios en Finanzas.
   Hay que confirmarlo junto con el endpoint de validación (§6) y qué estado permite cobrar.
2. **Transferencias**: el acuerdo las incluye y Finanzas ya las soporta (quedan pendientes de
   validación), pero E-Commerce hoy solo cobra con tarjeta (Stripe). Confirmar si las
   implementarán y en qué momento envían el evento: cuando el cliente la informa, o cuando la
   ven acreditada.
3. **Valores de `estado_pago`** (resuelto): se usa `pagada`, el estado de E-Commerce para un
   pago completado. Los pagos en `revision` no se envían hasta conciliarse.
4. **Identificadores de Stripe** (propuesto): `id_pago` es el ID interno del pago en
   E-Commerce, y `referencia_transaccion` es el ID de Stripe. El ID de sesión de Stripe no sirve
   como `id_pago` porque supera los 64 caracteres.
5. **Montos con decimales** (resuelto): CLP entero, igual que Stripe, que trata el CLP como
   moneda sin decimales.
6. **Fecha de registro financiero**: confirmar si esperan la recepción en Finanzas
   (`fecha_registro`) o el ingreso en caja (`fecha_ingreso`). El contrato entrega ambas.
7. **Usuario de sistema** para autorizar las tarjetas automáticamente, que depende del acuerdo
   de identidad con RRHH.
8. **Autenticación servicio a servicio** en ambos sentidos. Se propone que E-Commerce firme el
   cuerpo con HMAC (`X-Ecommerce-Firma`), con el mismo mecanismo con que Stripe firma los
   webhooks que E-Commerce ya recibe.
9. **Push o pull** para recibir las notificaciones: se recomienda pull (§5). Si eligen push,
   indicar la URL del receptor.
10. **Reintentos de Stripe**: si E-Commerce reenvía el evento cada vez que Stripe reintenta su
    webhook, Finanzas responde `200` sin duplicar, gracias a la idempotencia por `id_pago`.

## 9. Ejemplo de flujo completo
Recorrido de un pedido desde el pago en E-Commerce hasta la notificación de Finanzas.

```
 Cliente            E-Commerce                    Finanzas                         Analista
    │                   │                             │                               │
    │── paga pedido ───►│                             │                               │
    │                   │── cobro.confirmado ────────►│ 1. valida                     │
    │                   │                             │ 2. crea/busca cuenta por cobrar│
    │                   │                             │ 3. crea operación financiera  │
    │                   │                             │                               │
    │                   │      ┌── TARJETA ───────────┤ 4a. autoriza de inmediato     │
    │                   │      │                      │     → movimiento de ingreso   │
    │                   │◄─────┴─ respuesta 201 ──────┤                               │
    │                   │        (autorizada)         │                               │
    │                   │                             │                               │
    │                   │      ┌── TRANSFERENCIA ─────┤ 4b. queda pendiente           │
    │                   │◄─────┴─ respuesta 201 ──────┤                               │
    │                   │        (pendiente)          │◄── revisa banco y decide ─────│
    │                   │                             │     aprueba → ingreso         │
    │                   │                             │     rechaza → motivo          │
    │                   │◄── notificación ────────────┤                               │
    │                   │   (pago.ejecutado/rechazado)│                               │
```

### Paso 0. En E-Commerce
El cliente arma el pedido y paga con tarjeta o transferencia. Cuando el pago queda
en estado **`pagada`**, E-Commerce genera la venta, una por cada pedido pagado.

### Paso 1. E-Commerce avisa a Finanzas
Envía `cobro.confirmado` a `POST /api/finanzas/integracion/ecommerce/cobros` (§2) con venta,
pedido, cliente, pago, monto, método y referencia de la transacción.

### Paso 2. Finanzas valida
Si una validación falla, **no se registra nada** y se responde con el error y su `codigo` (§4):
- **Formato**: campos faltantes, tipos inválidos o estado distinto de `pagada` → `400`.
- **Venta real**: Finanzas consulta a E-Commerce si la venta existe → `400` si no existe,
  `503` si E-Commerce no responde.
- **Ya registrado**: si el `id_pago` llegó antes con los mismos datos, responde `200` con el
  registro existente. Así un reintento no registra dos veces.
- **Reglas de negocio** → `409`: venta ya cobrada, monto distinto del total (pago parcial),
  venta anulada o pedido asociado a otra venta.

### Paso 3. Finanzas registra
En una sola transacción:
- **Cuenta por cobrar** (`cuenta_cobrar`): lo que la venta debe. Si no existe, se crea por el total.
- **Operación financiera** (`operacion_financiera`): el cobro de esa deuda.
- **Solicitud y cobro** (`solicitud_pago` + `cobro_ecommerce`): los datos de E-Commerce
  (pedido, cliente, `id_pago`, referencia).

### Paso 4. Autorización según el método de pago
**Tarjeta**: la pasarela ya cobró al cliente, así que Finanzas **autoriza de inmediato**:
- La operación pasa a `ejecutada`.
- Se crea el **movimiento de ingreso** (`movimiento_financiero`) y aumenta el saldo de caja.
- La cuenta por cobrar queda `pagada`.
- La misma respuesta del POST trae `estado_autorizacion: "autorizada"`,
  `ingreso_registrado: true` e `id_mov_fin`.

**Transferencia**: Finanzas no sabe todavía si el dinero llegó, así que la operación
**queda `pendiente`** y la respuesta trae `estado_autorizacion: "pendiente"`. Después:
1. El analista ve la transferencia en la bandeja (`GET /cobros-ecommerce?estado=pendiente`).
2. La busca en la cartola del banco con la `referencia_transaccion`.
3. Decide con `POST /operaciones/:id_operacion/decision`:
   - **Aprueba**: igual que con tarjeta (movimiento de ingreso, saldo de caja y cuenta pagada).
   - **Rechaza con motivo**: no hay movimiento y la venta sigue sin cobrar. Si el cliente
     vuelve a pagar, E-Commerce envía un cobro nuevo con otro `id_pago`.

### Paso 5. Finanzas notifica a E-Commerce
Cada cambio de estado deja un evento en `evento_outbox` con `destinatario: "ventas"` (§5):

| Evento | Significado |
|---|---|
| `pago.solicitado` | Cobro recibido |
| `pago.ejecutado` | Cobro autorizado; el ingreso está en caja |
| `pago.rechazado` | Cobro rechazado, con su motivo |

E-Commerce los recibe por push (Finanzas hace un POST a su URL) o por pull
(`GET /eventos?destinatario=ventas`) y actualiza el estado de su pedido.

### Por qué no hay un segundo cobro
- **Finanzas no cobra**: nunca contacta a la pasarela ni al banco; solo **registra** lo que
  E-Commerce ya cobró.
- **Mismo `id_pago`, mismo registro**: un reintento devuelve el registro existente.
- **Una sola decisión por operación**: una segunda aprobación responde `409` y no crea otro movimiento.
- **Un solo cobro vigente por venta**.

### Dueño de cada dato
| Dato | Dueño |
|---|---|
| Pedido, venta, cliente, pago, referencia | E-Commerce |
| Cuenta por cobrar, operación, autorización, movimiento de caja | Finanzas |
| Saldo de caja | Finanzas (`v_saldo_caja` = saldo inicial + ingresos − egresos) |
