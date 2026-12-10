# Contrato de reembolsos Postventa–Finanzas v1

Postventa mantiene una solicitud por caso. Finanzas vincula la solicitud al ingreso original, reserva saldo y registra una operación pendiente de decisión financiera. Cada solicitud debe ser parcial respecto del ingreso original.

## Solicitud enviada por Postventa

Enviar `POST /api/finanzas/integracion/postventa/reembolsos` con `Content-Type: application/json` y un JWT autorizado con rol `ADMIN`. Se requieren las migraciones 12 y 13. Este flujo usa el cobro registrado en Finanzas como respaldo de la solicitud.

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

`id` identifica el reembolso en Postventa. Venta y pedido deben identificar un único cobro registrado y ejecutado. El monto debe representar pesos chilenos enteros y positivos. Finanzas devuelve `201` al crear la operación, `200` con su estado vigente al repetir una solicitud equivalente y `409 ID_REEMBOLSO_REUTILIZADO` si el mismo ID llega con datos diferentes. Usar una de las vías de recepción para cada ID de reembolso.

## Consulta para el evento ERP y la solicitud desde Finanzas

`GET /api/postventa/reembolsos/:id_reembolso` responde `200 application/json`. Configurar `INTEGRATION_REEMBOLSO_ADAPTER=http-bridge` y `INTEGRATION_REEMBOLSO_URL` con la URL base terminada en `/api/postventa/reembolsos`. El adaptador agrega el ID y usa `INTEGRATION_TIMEOUT_MS`.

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

Enviar `postventa/reembolso.solicitado/1` a `POST /api/finanzas/integracion/eventos`. La ruta común exige JWT con rol `ADMIN` y mantiene la restricción local de SCRUM-43. `POST /api/finanzas/operaciones` conserva el cuerpo plano y usa las mismas reglas. Ambas rutas responden `201` al crear y `200` al repetir una solicitud equivalente. Usar `POST /api/finanzas/operaciones/:id_operacion/decision` para aprobar o rechazar con los permisos vigentes. La recepción solo reserva saldo. [Ejemplo del evento y solicitudes HTTP](GUIA_INTEGRACION_EVENTOS_ERP.md#postventa)

La migración 12 vincula la operación al cobro y hace único `id_reembolso` en Finanzas. El reenvío conserva monto, método solicitado y descripción opcional. La descripción es una nota financiera y, cuando se omite, se usa el motivo de Postventa. El UUID se deduplica por Inbox en la ruta común. Un UUID nuevo con la misma clave de negocio recupera el estado vigente. El cambio de método al aprobar conserva la huella de la solicitud original.

La reserva y la aprobación bloquean el cobro original y comprueban que la solicitud sea estrictamente menor que el ingreso y que la suma de reembolsos pendientes y ejecutados no lo supere. Un rechazo libera la reserva al confirmar. [Migración 12](../database/local/sql/12_reembolsos_postventa.sql)

## Notificación de la resolución

El Compose de presentación activa el publicador y usa el puerto local `5180`, el mismo que abre el selector de LESGO para Postventa. Postventa debe publicar allí `POST /api/postventa/reembolsos/{id_reembolso}/notificacion-finanzas`. Si el endpoint se publica en otro puerto del mismo equipo, basta con indicar `POSTVENTA_LOCAL_PORT` en `.env.presentacion`. Finanzas sustituye `{id_reembolso}` por el ID de Postventa y envía el `POST` una vez confirmada la decisión.

Para una API iniciada fuera del Compose, fija `OUTBOX_PUBLICADOR_ENABLED=true` y `OUTBOX_POSTVENTA_URL=http://127.0.0.1:5180/api/postventa/reembolsos/{id_reembolso}/notificacion-finanzas`. Mantén `{id_reembolso}` literal.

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
| `404` | `REEMBOLSO_NO_ENCONTRADO` o `PAGO_ORIGINAL_NO_ENCONTRADO`. |
| `409` | `PAGO_ORIGINAL_AMBIGUO`, `REEMBOLSO_NO_APROBADO`, `MONTO_REEMBOLSO_INCONSISTENTE`, `REFERENCIAS_REEMBOLSO_INCONSISTENTES`, `PAGO_ORIGINAL_NO_EJECUTADO`, `REEMBOLSO_TOTAL_NO_ADMITIDO`, `SALDO_REEMBOLSABLE_INSUFICIENTE`, `REEMBOLSO_HISTORICO_SIN_VINCULO`, `ID_REEMBOLSO_REUTILIZADO` o `ID_EVENTO_REUTILIZADO`. |
| `503` | `REEMBOLSO_NO_VERIFICABLE` por fallo de Postventa o respuesta incompatible, o `REEMBOLSO_NO_CONFIGURADO` si falta la migración 12. |

## Límites conocidos

- **Unicidad por caso.** El contrato de consulta expone `id_reembolso` y carece de un `id_caso`. Finanzas garantiza una operación por `id_reembolso`. Postventa aplica la regla por caso. Para verificarla de manera independiente hace falta que Postventa confirme la relación unívoca entre caso y reembolso o exponga el identificador del caso. Una venta o un pago pueden tener más de un caso.
- **Historial previo.** La migración preserva las operaciones existentes. Si encuentra IDs duplicados, detiene la aplicación para conciliación. Los reembolsos pendientes o ejecutados sin cobro vinculado bloquean nuevas reservas y aprobaciones hasta que se concilien sus referencias mediante una migración de datos revisada. Los rechazos financieros pueden cerrar solicitudes históricas pendientes. La reversa exige que el historial de vínculos esté vacío.
- **Producción.** La recepción común sigue restringida al entorno local. La identidad entre servicios depende de SCRUM-43. Las pruebas consultan un simulador HTTP local del contrato con PostgreSQL efímero.
