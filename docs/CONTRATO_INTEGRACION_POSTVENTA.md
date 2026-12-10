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

La revisión administrativa usa `GET /api/finanzas/operaciones/:id_operacion/revision-reembolso`. Finanzas consulta `GET http://postventa-api:3000/api/postventa/reembolsos/:id_reembolso` sin autenticación y devuelve el detalle normalizado, la referencia local `id_pago` y `saldo_reembolsable`. La revisión no reserva saldo. La aprobación vuelve a consultar Postventa, aunque la revisión haya sido correcta. Finanzas verifica el JWT del usuario y la jefatura vigente contra RRHH para revisar o decidir. El JWT permanece en el circuito de autenticación de Finanzas y RRHH.

Postventa responde `200 application/json` con este formato. Configura `INTEGRATION_REEMBOLSO_ADAPTER=http-bridge` e `INTEGRATION_REEMBOLSO_URL=http://postventa-api:3000/api/postventa/reembolsos`. El adaptador agrega el ID, aplica `INTEGRATION_TIMEOUT_MS` y rechaza redirecciones.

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

Finanzas verifica que `id` coincida con la consulta y normaliza los tres IDs de enteros JSON positivos y seguros a cadenas. Acepta un monto positivo de hasta 13 dígitos enteros con `.00` opcional y asigna CLP. Los importes fraccionarios se rechazan sin redondear. `Pendiente` es el único estado que habilita la evaluación y el importe debe coincidir con la solicitud recibida. La combinación de venta y pedido debe identificar un solo cobro local con ingreso ejecutado. Cero coincidencias bloquean por ausencia. Dos o más registros, incluso históricos, bloquean hasta conciliar el cobro original.

## Recepción y decisión financiera

Enviar `postventa/reembolso.solicitado/1` a `POST /api/finanzas/integracion/eventos` con la `X-Api-Key` de Postventa. `POST /api/finanzas/operaciones` conserva el cuerpo plano y la autenticación JWT de usuario. Ambas rutas responden `201` al crear y `200` al repetir una solicitud equivalente. Usar `POST /api/finanzas/operaciones/:id_operacion/decision` con una sesión vigente de jefatura de RRHH para decidir. [Autenticación de servicios](AUTENTICACION_SERVICIOS_ERP.md) · [Ejemplo del evento](GUIA_INTEGRACION_EVENTOS_ERP.md#postventa)

Las migraciones 12 y 18 mantienen un único `id_reembolso` en Finanzas. El reenvío conserva monto, método solicitado y descripción opcional. El UUID se deduplica por Inbox en la ruta común. Un UUID nuevo con la misma clave de negocio recupera el estado vigente. El cambio de método al aprobar conserva la huella de la solicitud original.

Al aprobar, PostgreSQL bloquea el cobro original y comprueba que la solicitud sea estrictamente menor que el ingreso y que la suma de reembolsos vinculados pendientes y ejecutados no lo supere. La vinculación y el egreso comparten una transacción. Un rechazo conserva el historial y libera cualquier reserva anterior a la migración 18. [Migración 18](../database/local/sql/18_postventa_validacion.sql)

## Notificación de la resolución

Outbox envía `POST http://postventa-api:3000/api/postventa/reembolsos/:id_reembolso/notificacion-finanzas` con `Content-Type: application/json`, `FINANCE_CALLBACK_TOKEN` e `Idempotency-Key`. El token privado se carga de `FINANCE_CALLBACK_TOKEN` en el `.env` local y es independiente de `ERP_API_KEY_POSTVENTA`. El valor de `Idempotency-Key` es el UUID del evento y se conserva en los reintentos. Sin token, el publicador omite el destino Postventa y conserva las resoluciones en Outbox.

```json
{
  "estado": "aprobado",
  "id_operacion_finanzas": "FIN-12345",
  "detalle": "Pago confirmado"
}
```

Finanzas envía `aprobado` después de registrar el egreso. `Pago confirmado` indica ese registro local. Para un rechazo envía `rechazado` y el motivo de la decisión en `detalle`. Si un registro histórico carece de motivo, el detalle es `Reembolso rechazado`. El identificador de operación usa el prefijo `FIN-` seguido del número interno. Postventa debe deduplicar los reintentos mediante la cabecera `Idempotency-Key`, que conserva su valor para cada resolución. El callback confirma la recepción con `2xx`. La consulta `GET /api/finanzas/eventos?destinatario=postventa` expone el monto, moneda, fecha y movimiento en el sobre del Outbox. [Contratos de salida ERP](CONTRATOS_SALIDA_ERP.md)

## Configuración local en la red `erp`

Usa `RRHH_API_URL=http://rrhh-backend:3000` y `OUTBOX_POSTVENTA_URL=http://postventa-api:3000/api/postventa/reembolsos/{id_reembolso}/notificacion-finanzas`. Conserva `{id_reembolso}` literal y guarda `FINANCE_CALLBACK_TOKEN` en `.env.integracion` privado. El publicador permanece deshabilitado por defecto. Configura `OUTBOX_PUBLICADOR_ENABLED=true` cuando el receptor real implemente este contrato.

Con la red externa `erp` y Postventa disponibles, conecta la API de Finanzas a esa red con el archivo adicional de Compose. PostgreSQL y el frontend mantienen la red propia del proyecto.

```powershell
docker compose --env-file .env.integracion -f compose.yaml -f compose.erp.yaml up -d --build
```

## Respuestas

| HTTP | Códigos destacados |
|---|---|
| `400` | `MONTO_REEMBOLSO_INVALIDO`, `REFERENCIA_REEMBOLSO_INVALIDA` o error de formato del sobre. |
| `401` / `403` | Sesión vencida o permisos insuficientes según RRHH. |
| `404` | `REEMBOLSO_NO_ENCONTRADO` o `PAGO_ORIGINAL_NO_ENCONTRADO`. |
| `409` | `REEMBOLSO_NO_PENDIENTE`, `MONTO_REEMBOLSO_INCONSISTENTE`, `REFERENCIAS_REEMBOLSO_INCONSISTENTES`, `PAGO_ORIGINAL_AMBIGUO`, `PAGO_ORIGINAL_NO_EJECUTADO`, `REEMBOLSO_TOTAL_NO_ADMITIDO`, `SALDO_REEMBOLSABLE_INSUFICIENTE`, `REEMBOLSO_HISTORICO_SIN_VINCULO`, `ID_REEMBOLSO_REUTILIZADO` o `ID_EVENTO_REUTILIZADO`. |
| `503` | RRHH indisponible, `REEMBOLSO_NO_VERIFICABLE` por fallo de Postventa o respuesta incompatible, o `REEMBOLSO_NO_CONFIGURADO` si falta la migración 18. |

## Límites conocidos

- **Unicidad por caso.** El contrato de consulta expone `id_reembolso` y carece de un `id_caso`. Finanzas garantiza una operación por `id_reembolso`. Postventa aplica la regla por caso. Para verificarla de manera independiente hace falta que Postventa confirme la relación unívoca entre caso y reembolso o exponga el identificador del caso. Una venta o un pago pueden tener más de un caso.
- **Historial previo.** Aplica `18_postventa_validacion.sql` después de 16 y 17. La migración conserva los vínculos y estados existentes. Los reembolsos históricos sin huella ni vínculo aún requieren conciliación antes de ejecutar un egreso. Las altas directas previas con vínculo también consultan Postventa al aprobar.
- **Pruebas.** El contrato se comprueba con un simulador HTTP local y PostgreSQL efímero.
