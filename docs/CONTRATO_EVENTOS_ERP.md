# Estándar y catálogo de eventos ERP v1

SCRUM-71 define el contrato JSON de los eventos que Finanzas recibe y publica. Los tipos se pueden compartir sin NestJS. [Sobre común](../back/Finanzas/v2/contratos/evento-erp.contrato.ts) · [Catálogo TypeScript](../back/Finanzas/v2/contratos/eventos-erp.catalogo.ts)

## Sobre común

| Campo | Formato | Uso |
|---|---|---|
| `id_evento` | UUID | Identifica una emisión. El productor conserva el UUID al reenviar ese mismo evento. |
| `tipo` | Cadena `entidad.hecho` | Identifica el hecho dentro de la fuente. |
| `version` | Entero positivo | Revisión del contrato para el par (`fuente`, `tipo`). |
| `fecha` | ISO 8601 con zona | Instante de emisión. Las fechas de negocio se expresan en `datos`. |
| `fuente` | Cadena del catálogo | Módulo emisor. |
| `datos` | Objeto JSON | Cuerpo específico de la combinación (`fuente`, `tipo`, `version`). |

## Catálogo

| Dirección | `fuente` | `tipo` | `version` | Estado en Finanzas y contrato |
|---|---|---|---|---|
| Entrada | `ecommerce` | `cobro.confirmado` | 1 | Implementado en `POST /api/finanzas/integracion/ecommerce/cobros`. `datos` es `CobroConfirmadoDatos`. |
| Entrada | `compras` | `factura.validada` | 1 | Sobre propuesto. `datos` es `FacturaValidadaEntrada`, cuerpo plano del POST actual de facturas validadas. |
| Entrada | `compras` | `pago.solicitado` | 1 | Sobre propuesto. `datos` es `SolicitudPagoEntrada`, cuerpo plano del POST actual de solicitudes de pago. |
| Entrada | `postventa` | `reembolso.solicitado` | 1 | Sobre propuesto. `datos` es `ReembolsoSolicitadoDatos`, basado en la operación financiera de reembolso existente. |
| Salida | `finanzas` | `pago.solicitado` | 1 | Outbox implementado al registrar la operación. `datos.estado` es `pendiente`. |
| Salida | `finanzas` | `pago.rechazado` | 1 | Outbox implementado al rechazar la operación. `datos.estado` es `rechazada`. |
| Salida | `finanzas` | `pago.ejecutado` | 1 | Outbox implementado al ejecutar la operación. `datos.estado` es `ejecutada`. |

En las tres salidas, `destinatario` depende del origen de la operación: cuenta por pagar → `compras`, cuenta por cobrar → `ventas`, reembolso → `postventa`. El contrato base es `NotificacionPago`. Los cobros de E-Commerce usan `NotificacionCobro` con `datos.cobro`. Desde la migración 10, los cobros creados directamente en Finanzas llevan `cobro: null`. Pueden existir eventos anteriores a esa migración sin el bloque. `NotificacionReembolso` precisa el destino y `referencias.id_reembolso` sobre el mismo contrato de salida. [Outbox](CONTRATO_INTEGRACION_COMPRAS.md#4-formato-de-notificación) · [Notificaciones de cobro](CONTRATO_INTEGRACION_ECOMMERCE.md#5-notificaciones-de-cobro)

El receptor común de Finanzas procesa en entorno local los sobres de E-Commerce y Compras. Los POST históricos de Compras siguen recibiendo cuerpos planos. Postventa tiene un rechazo explícito mientras se acuerdan la referencia y su idempotencia. La adopción externa permanece pendiente. [Manejadores e idempotencia](../back/Finanzas/v2/README.md#receptor-común-de-eventos-erp)

## Versionado, idempotencia y trazabilidad

- El consumidor selecciona el contrato por (`fuente`, `tipo`, `version`). Por ejemplo, `compras/pago.solicitado/1` propone solicitar un pago y `finanzas/pago.solicitado/1` comunica que una operación quedó registrada. El `destinatario` determina a quién se entrega la notificación.
- Cada par (`fuente`, `tipo`) comienza en `1`. Los cambios incompatibles requieren una versión nueva, incluida la adición de campos en puntos de entrada que rechazan claves desconocidas. Los cambios opcionales dentro de la misma versión requieren confirmar que todos los consumidores afectados toleran esos campos. Las versiones pueden coexistir durante una migración acordada. Una combinación desconocida queda sin procesar hasta que tenga un contrato soportado. E-Commerce v1 responde `400 FORMATO_INVALIDO` para fuente, tipo o versión fuera de su contrato.
- **Entradas.** La deduplicación de negocio conserva las claves de cada módulo. E-Commerce usa `datos.id_pago`. Compras usa `id_factura_compras` para facturas y `referencia_externa` dentro del módulo `compras` para solicitudes. Un reenvío equivalente según el contrato responde `200`, y reutilizar la clave con datos incompatibles responde `409`. Postventa propone deduplicar por `id_reembolso`, devolver el resultado de la operación existente en un reenvío equivalente y señalar conflicto si la misma clave llega con otros datos. La operación genérica actual carece de esa garantía.
- **Salidas.** El Outbox transaccional conserva `id_evento` al reintentar. El consumidor deduplica por ese UUID en push y pull. `secuencia` es una cadena `BIGINT` y sirve como cursor en `GET /api/finanzas/eventos?destinatario=<módulo>`. En push `Idempotency-Key` replica `id_evento` y, si se configura el secreto, `X-Finanzas-Firma` firma el cuerpo exacto. Un reintento push puede entregar un pendiente después de un resultado final. El consumidor conserva el estado final.
- **Correlación.** `agregado.id` y `datos.id_operacion` identifican la operación de Finanzas. `datos.solicitud.referencia_externa` y `datos.referencias` enlazan los registros de negocio disponibles. E-Commerce guarda el UUID recibido y lo devuelve en `datos.cobro.id_evento_origen`. Los POST planos de Compras y reembolsos no reciben un UUID de origen. Los identificadores `BIGINT` y los importes `NUMERIC` de las salidas se serializan como cadenas.

## E-Commerce y Ventas

Entrada implementada. `id_venta` e `id_pedido` son referencias distintas cuyo vínculo debe acordarse con E-Commerce.

```json
{
  "id_evento": "314cd5fc-0b9e-4ddb-8a07-7342bf5f35ce",
  "tipo": "cobro.confirmado",
  "version": 1,
  "fecha": "2026-11-21T13:05:01Z",
  "fuente": "ecommerce",
  "datos": {
    "id_venta": 3001, "id_pedido": 9001, "id_cliente": 55, "id_pago": "pago-351",
    "monto_total": 45990, "metodo_pago": "transferencia", "estado_pago": "pagada",
    "fecha_confirmacion": "2026-11-21T13:05:00Z", "referencia_transaccion": "TRF-351"
  }
}
```

Salida implementada para `ventas`. La transferencia queda pendiente de autorización financiera.

```json
{
  "id_evento": "a9f77543-93b6-421e-bdf1-12c483a91ce7",
  "tipo": "pago.solicitado",
  "version": 1,
  "fecha": "2026-11-21T13:05:02Z",
  "fuente": "finanzas",
  "secuencia": "12",
  "destinatario": "ventas",
  "agregado": { "tipo": "operacion_financiera", "id": "41" },
  "datos": {
    "id_operacion": "41", "estado": "pendiente", "origen": "cobro", "monto": "45990.00",
    "moneda": "CLP", "metodo_pago": "transferencia", "descripcion": "Cobro pedido 9001, venta 3001",
    "fecha_solicitud": "2026-11-21T13:05:02Z", "fecha_ejecucion": null,
    "solicitud": {
      "id_solicitud": "8", "modulo_origen": "ventas", "referencia_externa": "pago-351",
      "id_solicitante": null, "fecha_registro": "2026-11-21T13:05:02Z"
    },
    "referencias": { "id_cxc": "6", "id_venta": "3001" },
    "obligacion": { "estado": "pendiente", "saldo_pendiente": "45990.00" },
    "autorizacion": null, "movimiento": null,
    "cobro": {
      "id_operacion": "41", "id_venta": "3001", "id_pedido": "9001", "id_cliente": "55",
      "id_pago": "pago-351", "metodo_pago": "transferencia", "referencia_transaccion": "TRF-351",
      "fecha_confirmacion": "2026-11-21T13:05:00Z", "id_evento_origen": "314cd5fc-0b9e-4ddb-8a07-7342bf5f35ce",
      "estado_autorizacion": "pendiente", "ingreso_registrado": false, "fecha_registro": "2026-11-21T13:05:02Z",
      "fecha_ingreso": null, "id_mov_fin": null, "motivo_rechazo": null
    }
  }
}
```

## Compras y Finanzas

Los sobres siguientes son propuestas. `POST /api/finanzas/integracion/compras/facturas-validadas` y `POST /api/finanzas/integracion/compras/solicitudes-pago` reciben directamente el objeto `datos` de cada ejemplo. [Contrato HTTP de Compras](CONTRATO_INTEGRACION_COMPRAS.md)

```json
{
  "id_evento": "71543e03-87f6-4c34-b883-b2801bf5a5c1",
  "tipo": "factura.validada",
  "version": 1,
  "fecha": "2026-11-21T13:10:00Z",
  "fuente": "compras",
  "datos": {
    "id_factura_compras": 501, "id_oc": 7001, "id_proveedor": 42,
    "rut_proveedor": "76.086.428-5", "tipo_dte": 33, "folio": 1001,
    "monto_neto": 100000, "monto_iva": 19000, "monto_total": 119000,
    "fecha_emision": "2026-11-20", "fecha_vencimiento": "2026-12-20",
    "fecha_validacion": "2026-11-21T13:00:00Z", "id_validador": 7
  }
}
```

```json
{
  "id_evento": "663dd291-fa56-48b1-9be7-6095ea284845",
  "tipo": "pago.solicitado",
  "version": 1,
  "fecha": "2026-11-21T13:20:00Z",
  "fuente": "compras",
  "datos": { "referencia_externa": "compra-pago-501", "id_factura_compras": 501, "monto": 119000, "metodo_pago": "transferencia" }
}
```

Salida implementada para `compras`.

```json
{
  "id_evento": "f89cd410-5e71-459b-98e1-80a6d407dfbc",
  "tipo": "pago.ejecutado",
  "version": 1,
  "fecha": "2026-11-21T13:30:00Z",
  "fuente": "finanzas",
  "secuencia": "14",
  "destinatario": "compras",
  "agregado": { "tipo": "operacion_financiera", "id": "42" },
  "datos": {
    "id_operacion": "42", "estado": "ejecutada", "origen": "proveedor", "monto": "119000.00",
    "moneda": "CLP", "metodo_pago": "transferencia", "descripcion": "Pago factura 33 N° 1001, OC 7001",
    "fecha_solicitud": "2026-11-21T13:20:01Z", "fecha_ejecucion": "2026-11-21T13:30:00Z",
    "solicitud": {
      "id_solicitud": "9", "modulo_origen": "compras", "referencia_externa": "compra-pago-501",
      "id_solicitante": null, "fecha_registro": "2026-11-21T13:20:01Z"
    },
    "referencias": {
      "id_cxp": "7", "id_oc": "7001", "id_factura": "15", "id_factura_compras": "501",
      "id_proveedor": "42", "rut_proveedor": "76086428-5", "tipo_dte": 33, "folio": "1001"
    },
    "obligacion": { "estado": "pagada", "saldo_pendiente": "0.00" },
    "autorizacion": { "decision": "aprobada", "observacion": null, "id_autorizador": "1", "fecha_autorizacion": "2026-11-21T13:30:00Z" },
    "movimiento": { "id_mov_fin": "51", "tipo_flujo": "egreso", "fecha_movimiento": "2026-11-21T13:30:00Z" }
  }
}
```

## Postventa y Finanzas

Entrada propuesta. Postventa es dueño de `id_reembolso`. Los campos de `datos` corresponden al cuerpo plano de reembolso que acepta `POST /api/finanzas/operaciones`. El flujo actual valida la referencia al crear la operación y al aprobarla, mediante el adaptador `reembolso` (`INTEGRATION_REEMBOLSO_*`). La creación registra una operación pendiente. La decisión financiera existente determina si se ejecuta el egreso. [Operaciones de reembolso](endpoints.md#7-integración-con-postventa--grupo-8) · [Adaptadores](../back/Finanzas/v2/README.md#validación-externa)

```json
{
  "id_evento": "0d6ecc9a-a4ac-4847-93a3-96558411965d",
  "tipo": "reembolso.solicitado",
  "version": 1,
  "fecha": "2026-11-21T14:00:00Z",
  "fuente": "postventa",
  "datos": { "id_reembolso": 9001, "monto": 15990, "descripcion": "Devolución de producto" }
}
```

Salida implementada para `postventa`, con el identificador de reembolso en `datos.referencias`. Una operación creada mediante el endpoint general puede devolver `solicitud: null`.

```json
{
  "id_evento": "3a960c45-a873-46b9-8279-0ebc55ea2dbd",
  "tipo": "pago.solicitado",
  "version": 1,
  "fecha": "2026-11-21T14:01:00Z",
  "fuente": "finanzas",
  "secuencia": "15",
  "destinatario": "postventa",
  "agregado": { "tipo": "operacion_financiera", "id": "43" },
  "datos": {
    "id_operacion": "43", "estado": "pendiente", "origen": "reembolso", "monto": "15990.00",
    "moneda": "CLP", "metodo_pago": null, "descripcion": "Devolución de producto",
    "fecha_solicitud": "2026-11-21T14:01:00Z", "fecha_ejecucion": null, "solicitud": null,
    "referencias": { "id_reembolso": "9001" }, "obligacion": null, "autorizacion": null, "movimiento": null
  }
}
```

## Acuerdos pendientes

| Equipo | Pendiente |
|---|---|
| E-Commerce y Ventas | Definir quién emite `id_venta`, su relación con `id_pedido`, cuándo la venta admite cobro y el endpoint externo de validación. |
| Compras | Confirmar la adopción de los sobres propuestos y el contrato externo de validación de OC. |
| Postventa | Acordar el evento y la política de reenvíos, la consulta por `id_reembolso` y el significado de un reembolso habilitado para Finanzas. El puente existente espera `GET {INTEGRATION_REEMBOLSO_URL}/{id_reembolso}` con `id` como cadena y `habilitada` booleano. |
| RRHH y módulos emisores | Acordar identidad y permisos entre servicios. El receptor actual exige JWT de usuario administrador y entorno local. `ECOMMERCE_AUTORIZADOR_ID` identifica al autorizador financiero de tarjeta. La firma de salida del Outbox es independiente del guard de entrada. |

[Contratos externos observados](MODELO_CENTRAL.md#contratos-observados-y-pendientes) · [Guard local](../back/Finanzas/v2/eventos/eventos-local.guard.ts)
