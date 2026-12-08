# Guía de integración de eventos ERP

Finanzas recibe eventos JSON por HTTP, valida su contrato y delega cada entrada en el servicio financiero existente. El Inbox registra la recepción y el Outbox publica los resultados. PostgreSQL confirma en una sola transacción el registro del evento, los cambios financieros que correspondan y sus notificaciones. [Estándar y catálogo](CONTRATO_EVENTOS_ERP.md) · [Decisión de transporte](ADR_TRANSPORTE_EVENTOS_ERP.md)

## Contrato y estado de implementación

El sobre `EventoErp` contiene `id_evento` (UUID), `fuente`, `tipo`, `version` (entero positivo), `fecha` (ISO 8601 con zona) y `datos` (objeto). La combinación exacta de fuente, tipo y versión determina el contrato de `datos`. Un cambio incompatible requiere una nueva versión y coordinación con los consumidores.

| Fuente y evento | Versión | Clave de negocio | Estado del receptor común |
|---|---|---|---|
| `ecommerce/cobro.confirmado` | 1 | `datos.id_pago` | Operativo en local. Tarjeta registra el ingreso con el autorizador de sistema. Transferencia queda pendiente de una decisión financiera. |
| `compras/factura.validada` | 1 | `datos.id_factura_compras` | Operativo en local. Registra la factura y la vincula con una cuenta por pagar. |
| `compras/pago.solicitado` | 1 | `datos.referencia_externa` en Compras | Operativo en local. Crea una operación pendiente de decisión financiera. |
| `postventa/reembolso.solicitado` | 1 | `datos.id_reembolso` | Operativo en local. Verifica la aprobación y el ingreso original y reserva saldo para una operación pendiente. Comparte idempotencia con `POST /api/finanzas/operaciones`. |

Finanzas emite `finanzas/pago.solicitado/1`, `finanzas/pago.rechazado/1` y `finanzas/pago.ejecutado/1` por el Outbox. Sus destinatarios son `compras`, `ventas` y `postventa`, según el origen de la operación. [Contratos y ejemplos completos de salida](CONTRATO_EVENTOS_ERP.md#catálogo)

## Preparación local

1. Usar el PostgreSQL local del complemento `compose.local.yaml` o un clúster efímero independiente. Una base limpia aplica `01`, `02`, `04`, `06`, `08`, `09`, `10`, `11` y `12`, en ese orden. En una base local existente, aplicar las migraciones incrementales pendientes. [Arranque y migración local](../database/local/USO_LOCAL.md)
2. Para los ejemplos, configurar la API con `APP_ENV=local` o `test`, `DB_NAME=erp_local`, `DB_HOST` local autorizado, `MOCK_AUTH_ENABLED=true`, `INTEGRATION_MODE=local-fixtures` y `ECOMMERCE_AUTORIZADOR_ID=1`. Con Compose usar `DB_HOST=postgres`. Con PostgreSQL nativo, `127.0.0.1` y el puerto local seleccionado. Mantener las credenciales en la configuración local excluida de Git. [Entorno y validadores externos](../back/Finanzas/v2/README.md#entorno)
3. Ejecutar los ejemplos sobre una base local limpia antes de cargar seeders. Los IDs de ejemplo son fixtures. Si ya hay operaciones locales, usar referencias nuevas y verificar que la venta o la OC elegidas estén disponibles.
4. Para el ejemplo de reembolso, configurar `INTEGRATION_REEMBOLSO_ADAPTER=http-bridge` e `INTEGRATION_REEMBOLSO_URL` con la ruta base `/api/postventa/reembolsos` de un servidor local que reproduzca el contrato. Para esta secuencia, el simulador debe responder con `id=9001`, `habilitada=true`, `estado=aprobado`, `id_venta=7003`, `id_pedido=97003`, `id_pago=GUIA-TARJETA-7003` y `monto=25000`, además de moneda, motivo y fecha. [Respuesta JSON completa y configuración](CONTRATO_INTEGRACION_POSTVENTA.md)

La ruta requiere un JWT de usuario con rol `ADMIN` y un entorno local explícitamente autorizado. Finanzas obtiene el contexto de prueba del servidor. En producción el contexto deberá provenir de una credencial de servicio verificada y limitar las fuentes que ese principal puede representar. La autorización financiera de tarjetas se resuelve con el usuario de sistema de Finanzas. Las transferencias y solicitudes de proveedor siguen su proceso de decisión financiera. [SCRUM-43](https://finanzaslego.atlassian.net/browse/SCRUM-43)

## Envío HTTP con emisores simulados

Guardar los bloques JSON en los archivos indicados y enviarlos a `POST /api/finanzas/integracion/eventos` con `Content-Type: application/json`. Usar el mismo archivo para repetir un envío. Estos ejemplos y las suites automatizadas usan fixtures locales y un puente HTTP de prueba.

```powershell
$origenApi = 'http://127.0.0.1:3000'
$apiFinanzas = "$origenApi/api/finanzas"
$credencial = Get-Credential -Message 'Administrador de la API local'
$login = @{ username = $credencial.UserName; password = $credencial.GetNetworkCredential().Password } | ConvertTo-Json
$sesion = Invoke-RestMethod "$origenApi/auth/login" -Method Post -ContentType 'application/json' -Body $login
$cabecera = "Authorization: Bearer $($sesion.access_token)"
curl.exe -i -H $cabecera -H 'Content-Type: application/json' --data-binary '@cobro-tarjeta.json' "$apiFinanzas/integracion/eventos"
curl.exe -i -H $cabecera -H 'Content-Type: application/json' --data-binary '@cobro-transferencia.json' "$apiFinanzas/integracion/eventos"
curl.exe -i -H $cabecera -H 'Content-Type: application/json' --data-binary '@factura.json' "$apiFinanzas/integracion/eventos"
curl.exe -i -H $cabecera -H 'Content-Type: application/json' --data-binary '@pago.json' "$apiFinanzas/integracion/eventos"
curl.exe -i -H $cabecera -H 'Content-Type: application/json' --data-binary '@reembolso.json' "$apiFinanzas/integracion/eventos"
curl.exe -i -H $cabecera "$apiFinanzas/eventos?destinatario=compras&desde_secuencia=0&limite=100"
curl.exe -i -H $cabecera "$apiFinanzas/eventos?destinatario=postventa&desde_secuencia=0&limite=100"
```

### E-Commerce

Enviar el cobro confirmado con el identificador interno del pago, la venta, el pedido y la referencia de transacción. El monto se expresa en CLP enteros. En local, `cobro-tarjeta.json` crea un ingreso por 45990 CLP y `cobro-transferencia.json` registra una operación pendiente. Para producción hay que acordar quién emite `id_venta`, su vínculo con `id_pedido`, el endpoint externo de verificación y el consumo de notificaciones. El POST histórico de cobros conserva su sobre y su respuesta. [Contrato de E-Commerce](CONTRATO_INTEGRACION_ECOMMERCE.md)

`cobro-tarjeta.json`

```json
{
  "id_evento": "314cd5fc-0b9e-4ddb-8a07-7342bf5f35ce",
  "fuente": "ecommerce",
  "tipo": "cobro.confirmado",
  "version": 1,
  "fecha": "2026-11-21T13:05:01Z",
  "datos": {
    "id_venta": 7003,
    "id_pedido": 97003,
    "id_cliente": 55,
    "id_pago": "GUIA-TARJETA-7003",
    "monto_total": 45990,
    "metodo_pago": "tarjeta",
    "estado_pago": "pagada",
    "fecha_confirmacion": "2026-11-21T13:05:00Z",
    "referencia_transaccion": "TRX-7003"
  }
}
```

`cobro-transferencia.json`

```json
{
  "id_evento": "a9f77543-93b6-421e-bdf1-12c483a91ce7",
  "fuente": "ecommerce",
  "tipo": "cobro.confirmado",
  "version": 1,
  "fecha": "2026-11-21T13:07:01Z",
  "datos": {
    "id_venta": 7004,
    "id_pedido": 97004,
    "id_cliente": 56,
    "id_pago": "GUIA-TRANSFERENCIA-7004",
    "monto_total": 30000,
    "metodo_pago": "transferencia",
    "estado_pago": "pagada",
    "fecha_confirmacion": "2026-11-21T13:07:00Z",
    "referencia_transaccion": "TRF-7004"
  }
}
```

### Compras

Primero enviar la factura validada. Después pedir el pago de una factura registrada, con una referencia propia y un monto dentro del saldo disponible. Los POST históricos de Compras reciben el objeto `datos` de cada ejemplo y comparten la idempotencia de negocio. La adopción externa del sobre, la consulta de OC y el modo de consumo siguen pendientes de coordinación. [Contrato de Compras](CONTRATO_INTEGRACION_COMPRAS.md)

`factura.json`

```json
{
  "id_evento": "71543e03-87f6-4c34-b883-b2801bf5a5c1",
  "fuente": "compras",
  "tipo": "factura.validada",
  "version": 1,
  "fecha": "2026-11-21T13:10:00Z",
  "datos": {
    "id_factura_compras": 501,
    "id_oc": 8009,
    "id_proveedor": 42,
    "rut_proveedor": "76.086.428-5",
    "tipo_dte": 33,
    "folio": 1001,
    "monto_neto": 100000,
    "monto_iva": 19000,
    "monto_total": 119000,
    "fecha_emision": "2026-11-20",
    "fecha_vencimiento": "2026-12-20",
    "fecha_validacion": "2026-11-21T13:00:00Z",
    "id_validador": 7
  }
}
```

`pago.json`

```json
{
  "id_evento": "663dd291-fa56-48b1-9be7-6095ea284845",
  "fuente": "compras",
  "tipo": "pago.solicitado",
  "version": 1,
  "fecha": "2026-11-21T13:20:00Z",
  "datos": {
    "referencia_externa": "GUIA-PAGO-501",
    "id_factura_compras": 501,
    "monto": 10000,
    "metodo_pago": "transferencia"
  }
}
```

### Postventa

Enviar el evento después de confirmar el cobro de tarjeta del ejemplo. La primera recepción crea una operación pendiente, reserva 25000 CLP y registra `finanzas/pago.solicitado` para Postventa. El reenvío equivalente devuelve la operación existente. Solo una decisión financiera aprobada genera un egreso. [Contrato confirmado con Postventa](CONTRATO_INTEGRACION_POSTVENTA.md)

`reembolso.json`

```json
{
  "id_evento": "0d6ecc9a-a4ac-4847-93a3-96558411965d",
  "fuente": "postventa",
  "tipo": "reembolso.solicitado",
  "version": 1,
  "fecha": "2026-11-21T14:00:00Z",
  "datos": {
    "id_reembolso": 9001,
    "monto": 25000,
    "descripcion": "Devolución de producto"
  }
}
```

## Respuestas y reintentos

| HTTP | Resultado | Acción del emisor |
|---|---|---|
| `201`, `200` | `{ "id_evento": "<UUID>", "resultado": { … } }`. Es una creación confirmada o un reenvío equivalente, respectivamente. El estado financiero se lee en `resultado`. | Guardar UUID, referencia de negocio y resultado. |
| `400`, `404`, `409` | Formato inválido, combinación no soportada, referencia no encontrada o conflicto. `ID_EVENTO_REUTILIZADO` indica que el UUID se recibió con contenido incompatible. E-Commerce conserva sus códigos específicos. | Corregir el envío o conciliar el conflicto antes de reenviar. |
| `401`, `403`, `413`, `415` | Token ausente o inválido, acceso no autorizado, cuerpo demasiado grande o medio incompatible. | Revisar sesión, permisos y formato. |
| `408`, `429`, `5xx` o fallo de red | Puede haber indisponibilidad temporal o un resultado incierto. `REEMBOLSO_NO_VERIFICABLE` indica que Finanzas no pudo verificar la solicitud. `INBOX_NO_DISPONIBLE` requiere revisar la instalación. | Reintentar únicamente fallos transitorios, con el mismo cuerpo. |

Para Postventa, revisar también los errores de elegibilidad, referencias, integridad del historial y saldo. [Códigos de respuesta](CONTRATO_INTEGRACION_POSTVENTA.md#respuestas)

El emisor conserva `id_evento`, `fecha` y `datos` al reintentar. Aplica espera exponencial con dispersión, limita los intentos y respeta `Retry-After` cuando se informa. Ante un timeout, un reenvío equivalente puede recuperar una operación ya confirmada. El Inbox verifica la huella por fuente y UUID y las claves de negocio protegen frente a un UUID nuevo para una operación existente. Los reintentos agotados requieren conciliación. [Política de transporte](ADR_TRANSPORTE_EVENTOS_ERP.md#respuestas-y-política-de-reintentos-del-emisor)

## Consumo del Outbox

- **Pull.** Leer `GET /api/finanzas/eventos` por destinatario. Guardar `ultima_secuencia` tras aplicar la página. Conservar el cursor anterior en una página vacía. Una transacción que confirma tarde puede quedar detrás de un cursor adelantado. Antes de usar pull como canal único para eventos críticos hay que verificar la recuperación y acordar retención y conciliación. [Límite del cursor](ADR_TRANSPORTE_EVENTOS_ERP.md#emisión-con-el-outbox-existente)
- **Push.** Finanzas envía el mismo sobre al webhook configurado. El receptor verifica `X-Finanzas-Firma` sobre el cuerpo exacto y confirma con `2xx` después de persistir. `Idempotency-Key` coincide con `id_evento`. El publicador de Finanzas programa los reintentos. [Contrato Outbox](CONTRATO_INTEGRACION_COMPRAS.md#4-formato-de-notificación)
- **Aplicación.** Deduplicar por `id_evento` en ambos modos y conservar los estados finales frente a avisos pendientes tardíos. Acordar con Finanzas destinatarios, autenticación, reenvío y recuperación antes de activar el consumo productivo.

## Pruebas reproducibles

```powershell
npm.cmd run test:integraciones --prefix back
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/Test-ModeloCentral.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/Test-FormularioPago.ps1
```

El primer comando compila TypeScript y ejecuta la cobertura sin PostgreSQL. `Test-ModeloCentral.ps1` prepara instancias efímeras, ejecuta el modelo central, la distribución y los reembolsos con un servidor HTTP de Postventa simulado, las migraciones y las regresiones de historial. `Test-FormularioPago.ps1` prueba el cliente de pagos contra su propia instancia efímera. [Verificación de Postventa](AUDITORIA_US13.md#integración-de-postventa)
