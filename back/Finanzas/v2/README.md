# API de Finanzas: modelo central
La carpeta mantiene su nombre v2; el modelo activo tiene seis tablas y no usa cuotas.
Prefijo: `/api/finanzas`. BIGINT y NUMERIC se devuelven como cadenas.

| Método | Ruta | Uso |
|---|---|---|
| GET | /salud | Verifica el modelo activo y la conexión sin credenciales |
| GET | /sesion | Identidad y rol del usuario autenticado |
| GET | /usuario | Usuario administrador autenticado |
| GET, POST | /cuentas-cobrar | Consultar o recibir una obligación de Ventas |
| GET | /cuentas-cobrar/:id | Detalle |
| GET, POST | /cuentas-pagar | Consultar o recibir una obligación de Compras |
| GET | /cuentas-pagar/:id | Detalle |
| GET, POST | /operaciones | Consultar o solicitar operación |
| GET | /operaciones/:id | Incluye autorización y movimiento |
| POST | /operaciones/:id/decision | Rechazar o aprobar y ejecutar atómicamente |
| GET | /caja/saldo | Vista de saldo |
| GET | /movimientos | Movimientos confirmados |
| GET | /dashboard | Totales de caja y serie mensual de los últimos 12 meses en horario de Chile |
| GET | /eventos-recibidos/:emisor/:clave | Recepción persistida, resultado inicial y referencias financieras (migración 13) |
| GET | /integracion/rrhh/estado | Estado de configuración y migración 14 |
| GET | /integracion/rrhh/liquidaciones | Consulta las liquidaciones aprobadas en RRHH |
| POST | /integracion/rrhh/sincronizar | Importa las aprobadas individualmente, sin duplicar |
| POST | /integracion/rrhh/liquidaciones/:id/importar | Importa una liquidación de RRHH |
| GET | /integracion/rrhh/liquidaciones/:id/resultado | Resultado financiero local y evidencia del autorizador RRHH |
| POST | /integracion/compras/facturas-validadas | Recibir factura validada por Compras (idempotente) |
| GET | /integracion/compras/facturas-validadas/:id_factura_compras | Factura y saldo disponible |
| POST | /integracion/compras/solicitudes-pago | Solicitar el pago de una factura (idempotente) |
| GET | /integracion/compras/solicitudes-pago/:referencia_externa | Estado y resultado de la solicitud |
| GET | /facturas-proveedor | Facturas recibidas; filtros orden_compra y proveedor |
| POST | /integracion/ecommerce/cobros | Recibir un cobro confirmado por E-Commerce (idempotente por id_pago); tarjeta se autoriza al recibirla, transferencia queda pendiente |
| GET | /integracion/ecommerce/cobros/:id_pago | Estado y resultado del cobro |
| GET | /cobros-ecommerce | Bandeja de cobros; filtros estado (pendiente/autorizada/rechazada), metodo_pago, venta y pedido |
| POST | /integracion/eventos | Validar y distribuir eventos ERP en entorno local de pruebas |
| GET | /eventos | Notificaciones del Outbox (pull) por destinatario y cursor |
| GET | /eventos/resumen | Conteo del Outbox por destinatario y estado |
| POST | /eventos/:id_evento/reintentar | Reencolar un evento fallido |

Las rutas de Compras y el Outbox requieren la migración 08. Contrato completo, validaciones y
formato de notificación: [CONTRATO_INTEGRACION_COMPRAS.md](../../../docs/CONTRATO_INTEGRACION_COMPRAS.md).
Las rutas de E-Commerce requieren además las migraciones 09 y 10 y `ECOMMERCE_AUTORIZADOR_ID`
(usuario de sistema que autoriza los cobros con tarjeta). Sus errores llevan un `codigo` estable.
[CONTRATO_INTEGRACION_ECOMMERCE.md](../../../docs/CONTRATO_INTEGRACION_ECOMMERCE.md)

Se retiran /pagos y /pagos/:id/ejecutar. No existe ejecución separada.
Los consumidores deben actualizar rutas, id_operacion, fecha_ejecucion y estados.

## Receptor común de eventos ERP

`POST /api/finanzas/integracion/eventos` recibe JSON UTF-8 con el [sobre de SCRUM-71](../../../docs/CONTRATO_EVENTOS_ERP.md#sobre-común). El distribuidor valida `datos` con los DTOs vigentes y selecciona el caso de uso por (`fuente`, `tipo`, `version`).

| Entrada v1 | Manejador local | Resultado |
|---|---|---|
| `ecommerce/cobro.confirmado` | Integración E-Commerce | La tarjeta registra el ingreso con el autorizador de sistema configurado. La transferencia queda pendiente. |
| `compras/factura.validada` | Integración Compras | Registra la factura y la vincula con su cuenta por pagar. |
| `compras/pago.solicitado` | Integración Compras | Crea una solicitud pendiente de decisión financiera. |
| `postventa/reembolso.solicitado` | Integración Postventa | Valida el caso comercial y el ingreso original. Reserva el saldo y registra una operación pendiente una sola vez por `id_reembolso`. |

Las entradas habilitadas devuelven `{ id_evento, resultado }` con `201` tras el commit de una creación o `200` al recuperar un resultado equivalente. Un formato inválido recibe `400 FORMATO_INVALIDO` y una combinación desconocida recibe `400 EVENTO_NO_SOPORTADO`. Los conflictos reciben `409`. Las dependencias externas indisponibles reciben `503`. E-Commerce conserva sus códigos de negocio. El límite del parser devuelve `413` y un medio incompatible devuelve `415`. [ADR del transporte](../../../docs/ADR_TRANSPORTE_EVENTOS_ERP.md#propuesta-de-recepción-común)

### Idempotencia y atomicidad

La [migración 11](../../../database/local/sql/11_evento_inbox.sql) registra (`fuente`, `id_evento`), tipo, versión, referencia de negocio y huella SHA-256 de `fecha` y `datos` después de validar y transformar el DTO. Un UUID reutilizado con otro contrato o contenido recibe `409 ID_EVENTO_REUTILIZADO` en la ruta común. Cambiar el UUID conserva la idempotencia por `id_pago`, `id_factura_compras` o `referencia_externa` en Compras. Los reenvíos equivalentes recuperan el estado vigente.

La restricción única del Inbox serializa recepciones concurrentes del mismo UUID. El Inbox y las escrituras del servicio comparten el mismo `EntityManager` y confirman junto con los disparadores del Outbox. Compras vuelve a consultar la clave de negocio al tomar el candado de la cuenta, incluso si la solicitud rival llegó por la ruta histórica. El POST histórico de E-Commerce comparte el Inbox cuando está instalado y conserva el formato de respuesta. Antes de la migración continúa con sus claves originales. Para cobros anteriores a la 11, se compara el UUID original con el `id_pago` y la fecha de confirmación almacenados. Esos registros carecen de una huella del sobre y de los UUID alternativos de reenvíos. La ruta común requiere la 11 y responde `503 INBOX_NO_DISPONIBLE` si falta.

### Seguridad y dependencias

El receptor exige JWT de usuario con rol `ADMIN` y devuelve `403 NO_AUTORIZADO` fuera del entorno local autorizado. El contexto local se genera en el servidor. El contexto de servicio admite fuentes atribuidas a un principal verificado, cuya autenticación y autorización productivas siguen dependiendo de SCRUM-43. Los identificadores y la fuente declarados en el evento carecen de autoridad financiera. Los adaptadores verifican la venta, la OC y el reembolso según sus contratos. Quedan pendientes la definición y validación externa de `id_venta`, la adopción de los sobres de Compras y la comprobación independiente de una solicitud por caso en Postventa.

## Payloads
Cuenta por cobrar: `{"id_venta":7001,"monto_total":100000}`.
Cuenta por pagar: `{"id_oc":8001,"monto_total":200000}`.
Ambas admiten fecha_emision y fecha_vencimiento (YYYY-MM-DD). El saldo inicial
es el total y el estado pendiente. No aceptan terceros, cuotas, saldo ni estado.

Operación: `{"id_cxp":1,"monto":1000,"metodo_pago":"transferencia","descripcion":"Abono a orden de compra"}`.
Exactamente uno de id_cxc/id_cxp/id_reembolso; los otros pueden omitirse o ser null,
nunca cero. Sin tipo_operacion ni nómina. Monto positivo, hasta dos decimales.
Método opcional al solicitar; obligatorio para ejecutar.

Aprobar: `{"decision":"aprobada"}`, o agregar metodo_pago si estaba pendiente.
Rechazar: `{"decision":"rechazada","observacion":"Motivo"}`.
El autorizador viene de la sesión; no se admite en el cuerpo. Campos desconocidos
se rechazan. Una segunda decisión devuelve 409 y no duplica movimientos.

Filtros de cuentas: estado y venta/orden_compra. De operaciones: estado
(pendiente/rechazada/ejecutada) y origen (cobro/proveedor/reembolso/remuneracion).

Las creaciones devuelven `201` y las decisiones `200`. Las rutas de negocio
devuelven `401` sin un JWT válido y `403` cuando el rol carece de permiso.

## Entorno
La importación de liquidaciones requiere la migración 14 y las variables `RRHH_*` de `.env.example`.
Desde Docker, el backend de RRHH local se consulta en `http://host.docker.internal:3002`.
La sincronización y la integración están deshabilitadas por defecto. No aplicar
migraciones ni arrancar contra Neon para probar; usar `scripts/Test-Rrhh.ps1`.
El resultado queda en Finanzas y su Outbox. Con `RRHH_RESULTADOS_ENABLED=true`
y `OUTBOX_PUBLICADOR_ENABLED=true` se envía con JWT de RRHH al receptor
`/hr/liquidaciones/:id/resultado-financiero`, respetando el orden por operación.
La cuenta configurada en `RRHH_USERNAME` debe tener un rol autorizado por RRHH
para registrar resultados (no basta una cuenta de consulta).

US14.1 y US14.3 requieren `13_idempotencia.sql` después de la migración 12. Las recepciones de
Compras y E-Commerce comparten un servicio transaccional de idempotencia. Ver
[diseño, claves y compatibilidad histórica](../../../docs/IDEMPOTENCIA_US14.md).

Node 22 y PostgreSQL 17. Configuración .env en back/ o raíz; synchronize=false.
En la presentación, la sesión proviene del portal de RRHH. La API consulta los roles vigentes y exige jefatura para decidir operaciones. En el modo autónomo, `POST /auth/login` y `POST /api/auth/login` emiten un JWT local. Salud informa `autenticacion: "jwt"`.
El receptor común requiere además `MOCK_AUTH_ENABLED=true`, `APP_ENV=local` o `test`, y la base `erp_local` en `localhost`, `127.0.0.1`, `::1`, `postgres` o `db`. La variable habilita la ruta local. El guard global sigue verificando el token.

## Validación externa

`INTEGRATION_MODE=local-fixtures` usa los siguientes IDs y exige el entorno y la base local descritos arriba.

| Recurso | IDs de prueba | Prefijo de configuración |
|---|---|---|
| Venta | 101, 5001–5010, 7001–7012 | `INTEGRATION_VENTA` |
| Orden de compra | 75, 7001, 8001–8012 | `INTEGRATION_ORDEN_COMPRA` |
| Reembolso | Puente HTTP con el contrato completo para crear y aprobar | `INTEGRATION_REEMBOLSO` |
| Usuario habilitado para decidir operaciones | 1 | `INTEGRATION_USUARIO` |

`INTEGRATION_MODE=http` es el modo predeterminado. Cada recurso sin adaptador
seleccionado devuelve `503`. Si existe un puente confirmado que implementa el
contrato histórico de Finanzas, configura `<PREFIJO>_ADAPTER=http-bridge` y
`<PREFIJO>_URL` con su URL base. El puente hace `GET {URL}/{id}` y verifica
`200 application/json` con `{ "id": "<id solicitado>", "habilitada": true }`.
La URL base sola deja pendiente el adaptador. La selección se puede hacer por
módulo también en local, manteniendo los fixtures en los demás recursos.
`INTEGRATION_TIMEOUT_MS` admite de 1 a 30000 ms y el valor predeterminado es
5000 ms. El plazo abarca la consulta y la lectura de la respuesta.

| HTTP de Finanzas | Significado |
|---|---|
| `400` | ID o referencia externa inválida. La validación genérica de una referencia inexistente conserva el `400`, incluso si el puente devuelve `404`. |
| `404` | Cuenta u operación interna inexistente. En el flujo de reembolsos también indica una solicitud o un pago original inexistente. |
| `409` | Conflicto de negocio, como una referencia existente e inhabilitada, un `409` del puente, un duplicado local o saldo incompatible. |
| `503` | Contrato pendiente, configuración inválida, fallo de red, timeout o respuesta incompatible. También se usa si el servicio externo rechaza la autenticación del puente. |

Los contratos nativos y los puntos pendientes están en el
[modelo y auditoría de integraciones](../../../docs/MODELO_CENTRAL.md#contratos-observados-y-pendientes).
Los reembolsos requieren la migración 12. La recepción directa en `POST /api/finanzas/integracion/postventa/reembolsos` también requiere la migración 13. Las altas por evento ERP y por `/api/finanzas/operaciones` consultan la URL base de Postventa. Configura el Outbox con la URL de notificación para enviar la resolución. [Contrato de Postventa](../../../docs/CONTRATO_INTEGRACION_POSTVENTA.md)
Las pruebas unitarias se ejecutan con `npm run test:integraciones --prefix back`.

Ver [modelo y migración](../../../docs/MODELO_CENTRAL.md).
