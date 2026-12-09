# API de Finanzas: modelo central
La carpeta mantiene su nombre v2; el modelo activo tiene seis tablas y no usa cuotas.
Prefijo: `/api/finanzas`. BIGINT y NUMERIC se devuelven como cadenas.

| Método | Ruta | Uso |
|---|---|---|
| GET | /salud | Verifica el modelo activo y la conexión sin credenciales |
| GET | /usuario | Identidad del administrador autenticado |
| GET, POST | /cuentas-cobrar | Consultar o recibir una obligación de Ventas |
| GET | /cuentas-cobrar/:id | Detalle |
| GET, POST | /cuentas-pagar | Consultar o recibir una obligación de Compras |
| GET | /cuentas-pagar/:id | Detalle |
| GET, POST | /operaciones | Consultar o solicitar operación |
| GET | /operaciones/:id | Incluye autorización y movimiento |
| POST | /operaciones/:id/decision | Rechazar o aprobar y ejecutar atómicamente |
| GET | /caja/saldo | Vista de saldo |
| GET | /movimientos | Movimientos confirmados |
| GET | /eventos-recibidos/:emisor/:clave | Recepción persistida, resultado inicial y referencias financieras (migración 11) |
| GET | /integracion/rrhh/estado | Estado de configuración y migración 12 |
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
| GET | /eventos | Notificaciones del Outbox (pull) por destinatario y cursor |
| GET | /eventos/resumen | Conteo del Outbox por destinatario y estado |
| POST | /eventos/:id_evento/reintentar | Reencolar un evento fallido |

Las rutas de integración requieren la migración 08. Contrato completo, validaciones y
formato de notificación: [CONTRATO_INTEGRACION_COMPRAS.md](../../../docs/CONTRATO_INTEGRACION_COMPRAS.md).
Las rutas de E-Commerce requieren además las migraciones 09 y 10 y `ECOMMERCE_AUTORIZADOR_ID`
(usuario de sistema que autoriza los cobros con tarjeta). Sus errores llevan un `codigo` estable
(el resto de la API conserva su formato): [CONTRATO_INTEGRACION_ECOMMERCE.md](../../../docs/CONTRATO_INTEGRACION_ECOMMERCE.md).

Se retiran /pagos y /pagos/:id/ejecutar. No existe ejecución separada.
Los consumidores deben actualizar rutas, id_operacion, fecha_ejecucion y estados.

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
(pendiente/rechazada/ejecutada) y origen (cobro/proveedor/reembolso).

Las creaciones devuelven `201` y las decisiones `200`. Las rutas de negocio
requieren JWT: sin credenciales devuelven `401`; sin el rol necesario, `403`.

## Entorno
RRHH requiere la migración 12 y las variables `RRHH_*` de `.env.example`.
Desde Docker, el backend de RRHH local se consulta en `http://host.docker.internal:3002`.
La sincronización y la integración están deshabilitadas por defecto. No aplicar
migraciones ni arrancar contra Neon para probar; usar `scripts/Test-Rrhh.ps1`.
El resultado queda en Finanzas y su Outbox. Con `RRHH_RESULTADOS_ENABLED=true`
y `OUTBOX_PUBLICADOR_ENABLED=true` se envía con JWT de RRHH al receptor
`/hr/liquidaciones/:id/resultado-financiero`, respetando el orden por operación.
La cuenta configurada en `RRHH_USERNAME` debe tener un rol autorizado por RRHH
para registrar resultados (no basta una cuenta de consulta).

US14.1 y US14.3 requieren `11_idempotencia.sql` después de 10. Las recepciones de
Compras y E-Commerce comparten un servicio transaccional de idempotencia. Ver
[diseño, claves y compatibilidad histórica](../../../docs/IDEMPOTENCIA_US14.md).

Node 22 y PostgreSQL 17. Configuración .env en back/ o raíz; synchronize=false.
`POST /auth/login` y `/api/auth/login` reciben `{username,password}` y devuelven
`access_token`, `token_type` y `user`. Enviar `Authorization: Bearer <token>`.
Salud es pública e informa `autenticacion: "jwt"`. Las decisiones y las rutas de
integración/trazabilidad requieren `ADMIN`; las consultas operativas admiten
`ADMIN` y `CAJERO`, conforme a US10. Esta nomenclatura aún debe acordarse con los
roles generales del ERP (jefatura, analista y asistente).

Solo si la tabla de usuarios está vacía y el entorno es local/test con base
`erp_local` en `localhost`, `127.0.0.1`, `::1`, `postgres` o `db`, se crean
`admin / Admin123!` y `cajero / Cajero123!`. Fuera de ese entorno no se crean
cuentas de demostración; configurar `JWT_SECRET`. No hay integración de identidad
con RRHH ni autenticación servicio a servicio acordada todavía.

## Validación externa

`INTEGRATION_MODE=local-fixtures` usa los siguientes IDs, con los mismos
requisitos de entorno y base de las cuentas locales de demostración.

| Recurso | IDs de prueba | Prefijo de configuración |
|---|---|---|
| Venta | 101, 5001–5010, 7001–7012 | `INTEGRATION_VENTA` |
| Orden de compra | 75, 7001, 8001–8012 | `INTEGRATION_ORDEN_COMPRA` |
| Reembolso | 9001, 9002 | `INTEGRATION_REEMBOLSO` |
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
| `400` | ID o referencia externa inválida. Una referencia externa inexistente conserva el `400` que espera la API, incluso si el puente devuelve `404`. |
| `404` | Cuenta u operación interna inexistente. |
| `409` | Conflicto de negocio, como una referencia existente e inhabilitada, un `409` del puente, un duplicado local o saldo incompatible. |
| `503` | Contrato pendiente, configuración inválida, fallo de red, timeout o respuesta incompatible. También se usa si el servicio externo rechaza la autenticación del puente. |

Los contratos nativos y los puntos pendientes están en el
[modelo y auditoría de integraciones](../../../docs/MODELO_CENTRAL.md#contratos-observados-y-pendientes).
Las pruebas unitarias se ejecutan con `npm run test:integraciones --prefix back`.

Ver [modelo y migración](../../../docs/MODELO_CENTRAL.md).
