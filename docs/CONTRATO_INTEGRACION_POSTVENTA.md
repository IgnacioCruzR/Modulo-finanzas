# Contrato de reembolsos Postventa–Finanzas v1

Postventa mantiene una solicitud por caso. Finanzas registra una operación pendiente de validación sin vincularla al cobro ni reservar saldo. Cada solicitud debe ser parcial respecto del ingreso original.

## Solicitud enviada por Postventa

Enviar `POST /api/finanzas/integracion/postventa/reembolsos` con `Content-Type: application/json` y una sesión de jefatura de Finanzas. Se requieren las migraciones 12, 13 y 18.

```json
{
  "id": 9001,
  "id_venta": 3001,
  "id_pedido": 9001,
  "monto": "25000.00",
  "estado": "Pendiente",
  "motivo": "Devolución de producto",
  "fecha_solicitud": "2026-12-08T15:00:00.000Z"
}
```

`id` identifica el reembolso en Postventa. El monto debe representar pesos chilenos enteros y positivos. Finanzas devuelve `201` al crear la operación con `validacion_reembolso: "pendiente"`, `200` con su estado vigente al repetir una solicitud equivalente y `409 ID_REEMBOLSO_REUTILIZADO` si el mismo ID llega con datos diferentes. Usar una de las vías de recepción para cada ID de reembolso.

## Consulta durante la revisión y la aprobación

La revisión administrativa usa `GET /api/finanzas/operaciones/:id_operacion/revision-reembolso`. Finanzas consulta `GET /api/postventa/reembolsos/:id_reembolso` con `Authorization: Bearer <JWT de RRHH>` y devuelve el detalle validado más `saldo_reembolsable`. La consulta no reserva saldo. La aprobación vuelve a consultar Postventa, aunque la revisión haya sido correcta. Ambas solicitudes verifican la jefatura vigente en RRHH. El JWT se usa en memoria durante la solicitud y se excluye de Inbox, Outbox, base de datos y logs.

Postventa debe aceptar el JWT compartido HS256 para usuarios con permiso vigente, y responder `200 application/json` en este formato. En la red Docker `erp`, configura `RRHH_API_URL=http://rrhh-backend:3000`, `INTEGRATION_REEMBOLSO_ADAPTER=http-bridge` e `INTEGRATION_REEMBOLSO_URL=http://postventa-api:3000/api/postventa/reembolsos`. El adaptador agrega el ID, aplica `INTEGRATION_TIMEOUT_MS` y rechaza redirecciones. Configura las claves en el `.env` privado.

```json
{
  "id": "9001",
  "habilitada": true,
  "id_venta": "3001",
  "id_pedido": "9001",
  "id_pago": "PAY-2026-0001",
  "monto": 25000,
  "moneda": "CLP",
  "estado": "aprobado",
  "motivo": "Devolución de producto",
  "fecha_solicitud": "2026-12-08T12:00:00-03:00"
}
```

Finanzas exige el ID solicitado, `habilitada: true`, `estado: "aprobado"` y un monto entero positivo en CLP. El monto del evento debe coincidir. `id_pago` debe identificar un cobro de E-Commerce para `id_venta` e `id_pedido`, con operación ejecutada y movimiento de ingreso por el monto original. Los identificadores de venta y pedido se comparan por separado.

## Recepción y decisión financiera

Enviar `postventa/reembolso.solicitado/1` a `POST /api/finanzas/integracion/eventos` con la `X-Api-Key` de Postventa. `POST /api/finanzas/operaciones` conserva el cuerpo plano y la autenticación JWT de usuario. Ambas rutas responden `201` al crear y `200` al repetir una solicitud equivalente. Usar `POST /api/finanzas/operaciones/:id_operacion/decision` con una sesión vigente de jefatura de RRHH para decidir. [Autenticación de servicios](AUTENTICACION_SERVICIOS_ERP.md) · [Ejemplo del evento](GUIA_INTEGRACION_EVENTOS_ERP.md#postventa)

Las migraciones 12 y 18 mantienen un único `id_reembolso` en Finanzas. El reenvío conserva monto, método solicitado y descripción opcional. El UUID se deduplica por Inbox en la ruta común. Un UUID nuevo con la misma clave de negocio recupera el estado vigente. El cambio de método al aprobar conserva la huella de la solicitud original.

Al aprobar, PostgreSQL bloquea el cobro original y comprueba que la solicitud sea estrictamente menor que el ingreso y que la suma de reembolsos vinculados pendientes y ejecutados no lo supere. La vinculación y el egreso comparten una transacción. Un rechazo conserva el historial y libera cualquier reserva anterior a la migración 18. [Migración 18](../database/local/sql/18_postventa_validacion.sql)

## Notificación de la resolución

El publicador arranca deshabilitado. Una vez acordada la autenticación del receptor, configura `OUTBOX_PUBLICADOR_ENABLED=true`, `OUTBOX_SECRETO` para la firma `X-Finanzas-Firma` y `OUTBOX_POSTVENTA_URL=http://postventa-api:3000/api/postventa/reembolsos/{id_reembolso}/notificacion-finanzas` en `.env.integracion`. La firma del callback y `ERP_API_KEY_POSTVENTA` son credenciales independientes de la sesión de RRHH. Conserva `{id_reembolso}` literal en la URL. [Procedimiento de prueba conjunta](CIERRE_INTEGRACION_ERP.md#procedimiento-para-la-sesión-conjunta)

```json
{
  "estado": "aprobado",
  "id_operacion_finanzas": "FIN-12345",
  "detalle": "Pago confirmado"
}
```

Finanzas envía `aprobado` después de registrar el egreso. `Pago confirmado` indica ese registro local. Para un rechazo envía `rechazado` y el motivo de la decisión en `detalle`. Si un registro histórico carece de motivo, el detalle es `Reembolso rechazado`. El identificador de operación usa el prefijo `FIN-` seguido del número interno. Postventa debe deduplicar los reintentos mediante la cabecera `Idempotency-Key`, que conserva su valor para cada resolución. El callback confirma la recepción con `2xx`. La consulta `GET /api/finanzas/eventos?destinatario=postventa` expone el monto, moneda, fecha y movimiento en el sobre del Outbox. [Contratos de salida ERP](CONTRATOS_SALIDA_ERP.md)

## Respuestas

| HTTP | Códigos destacados |
|---|---|
| `400` | `MONTO_REEMBOLSO_INVALIDO`, `REFERENCIA_REEMBOLSO_INVALIDA` o error de formato del sobre. |
| `401` / `403` | Sesión vencida o permisos insuficientes según RRHH o Postventa. |
| `404` | `REEMBOLSO_NO_ENCONTRADO` o `PAGO_ORIGINAL_NO_ENCONTRADO`. |
| `409` | `REEMBOLSO_NO_APROBADO`, `MONTO_REEMBOLSO_INCONSISTENTE`, `REFERENCIAS_REEMBOLSO_INCONSISTENTES`, `PAGO_ORIGINAL_NO_EJECUTADO`, `REEMBOLSO_TOTAL_NO_ADMITIDO`, `SALDO_REEMBOLSABLE_INSUFICIENTE`, `REEMBOLSO_HISTORICO_SIN_VINCULO`, `ID_REEMBOLSO_REUTILIZADO` o `ID_EVENTO_REUTILIZADO`. |
| `503` | RRHH indisponible, `REEMBOLSO_NO_VERIFICABLE` por fallo de Postventa o respuesta incompatible, o `REEMBOLSO_NO_CONFIGURADO` si falta la migración 18. |

## Límites conocidos

- **Unicidad por caso.** El contrato de consulta expone `id_reembolso` y carece de un `id_caso`. Finanzas garantiza una operación por `id_reembolso`. Postventa aplica la regla por caso. Para verificarla de manera independiente hace falta que Postventa confirme la relación unívoca entre caso y reembolso o exponga el identificador del caso. Una venta o un pago pueden tener más de un caso.
- **Historial previo.** Aplica `18_postventa_validacion.sql` después de 16 y 17. La migración conserva los vínculos y estados existentes. Los reembolsos históricos sin huella ni vínculo aún requieren conciliación antes de ejecutar un egreso. Las altas directas previas con vínculo también consultan Postventa al aprobar.
- **Pruebas.** El contrato se comprueba con un simulador HTTP local y PostgreSQL efímero.
