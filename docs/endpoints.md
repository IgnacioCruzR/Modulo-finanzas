# Documentación de API REST — Módulo de Finanzas

**Proyecto:** ERP LESGO — Sistemas de Información II  
**Grupo:** 7 · Finanzas  
**Fecha:** 1 de diciembre de 2026  
**Estado:** Documentación basada en el código fuente; pendiente de validación en ejecución.

## 1. Introducción

El presente documento establece los mecanismos de comunicación e integración entre Finanzas y los demás módulos del ERP LESGO. La comunicación utiliza una API REST desarrollada en NestJS, estructuras JSON y PostgreSQL para la persistencia.

Finanzas centraliza las cuentas por cobrar, cuentas por pagar, solicitudes de operaciones financieras, autorizaciones administrativas y movimientos de caja. Los módulos externos podrán solicitar operaciones y consultar sus resultados; la autorización final de los movimientos monetarios corresponde a Finanzas.

## 2. Catálogo general de endpoints

Todas las rutas de esta tabla son relativas al prefijo `/api/finanzas`.

| Método | Ruta | Función |
|---|---|---|
| GET | /salud | Estado del servicio |
| GET | /usuario | Usuario de prueba |
| GET | /cuentas-cobrar | Listar cuentas por cobrar |
| GET | /cuentas-cobrar/:id | Consultar cuenta por cobrar |
| POST | /cuentas-cobrar | Crear cuenta por cobrar |
| GET | /cuentas-pagar | Listar cuentas por pagar |
| GET | /cuentas-pagar/:id | Consultar cuenta por pagar |
| POST | /cuentas-pagar | Crear cuenta por pagar |
| GET | /operaciones | Listar operaciones |
| GET | /operaciones/:id | Consultar operación |
| POST | /operaciones | Solicitar operación financiera |
| POST | /operaciones/:id/decision | Autorizar o rechazar operación |
| GET | /caja/saldo | Consultar saldo de caja |
| GET | /movimientos | Historial de movimientos |
| POST | /integracion/compras/facturas-validadas | Recibir factura validada |
| GET | /integracion/compras/facturas-validadas/:idFacturaCompras | Consultar factura recibida |
| POST | /integracion/compras/solicitudes-pago | Solicitar pago de factura |
| GET | /integracion/compras/solicitudes-pago/:referencia | Consultar solicitud de pago |
| GET | /facturas-proveedor | Listar facturas de proveedores |
| POST | /integracion/ecommerce/cobros | Recibir cobro confirmado por E-commerce |
| GET | /integracion/ecommerce/cobros/:idPago | Consultar cobro recibido |
| GET | /cobros-ecommerce | Listar cobros de E-commerce |
| GET | /eventos | Consultar notificaciones |
| GET | /eventos/resumen | Monitorear Outbox |
| POST | /eventos/:idEvento/reintentar | Reintentar evento fallido |

Los endpoints de autorización y las consultas globales de caja son de uso interno o restringido hasta definir los permisos definitivos.

## 3. Configuración de la API

| Propiedad | Valor |
|---|---|
| Protocolo | HTTP / HTTPS según despliegue |
| Arquitectura | REST |
| Formato | JSON UTF-8 |
| URL base local | http://127.0.0.1:3000 |
| Prefijo | /api/finanzas |
| Moneda | CLP |
| Autenticación actual | JWT y roles. El receptor común se habilita únicamente en el entorno local autorizado |
| Base de datos | PostgreSQL |
| Esquema | finanzas |

La URL definitiva deberá comunicarse cuando exista un entorno de despliegue compartido. Las entradas utilizan identificadores y montos numéricos JSON; las salidas BIGINT y NUMERIC se representan como cadenas. Las fechas utilizan YYYY-MM-DD y los instantes ISO 8601 con zona horaria cuando corresponda. Los campos desconocidos se rechazan con HTTP 400.

## 4. Integración con los módulos del ERP

| Módulo | Responsabilidad financiera | Estado en código |
|---|---|---|
| Compras | Facturas de proveedores y solicitudes de pago | Contrato específico implementado |
| E-commerce y Ventas | Cuentas por cobrar e ingresos por ventas | Contrato específico implementado |
| Postventa | Solicitudes de reembolso | Endpoints generales |
| Recursos Humanos | Identidad de usuarios y coordinación de nóminas | Integración pendiente |
| Inventario | Sin contrato financiero específico | No identificado |
| CRM | Sin contrato financiero específico | No identificado |
| Logística | Sin contrato financiero específico | No identificado |

```mermaid
flowchart TD
    C[Compras] <--> F[Finanzas: API REST y control de caja]
    V[E-commerce y Ventas] <--> F
    P[Postventa] <--> F
    R[Recursos Humanos] -. Pendiente de acuerdo .-> F
```

Las conexiones representan capacidades contempladas en el modelo, no conexiones productivas verificadas.

## 5. Integración con Compras — Grupo 1

Compras valida las facturas de proveedores contra las órdenes de compra y sus recepciones. Posteriormente comunica la información a Finanzas para gestionar la obligación y solicitar el pago.

### 5.1. Registrar factura validada

`POST /api/finanzas/integracion/compras/facturas-validadas`

Registra una factura previamente validada por Compras y la vincula con una cuenta por pagar.

| Campo | Tipo | Obligatorio |
|---|---|---|
| id_factura_compras | Integer | Sí |
| id_oc | Integer | Sí |
| id_proveedor | Integer | Sí |
| rut_proveedor | String | Sí |
| tipo_dte | Integer (33 o 34) | No |
| folio | Integer | Sí |
| monto_neto | Integer | Sí |
| monto_exento | Integer | No |
| monto_iva | Integer | Sí |
| monto_total | Integer | Sí |
| fecha_emision | Date | Sí |
| fecha_vencimiento | Date | No |
| fecha_validacion | ISO 8601 | Sí |
| id_validador | Integer | Sí |

Ejemplo de solicitud:

```json
{
  "id_factura_compras": 501,
  "id_oc": 7001,
  "id_proveedor": 42,
  "rut_proveedor": "76.086.428-5",
  "tipo_dte": 33,
  "folio": 1001,
  "monto_neto": 100000,
  "monto_iva": 19000,
  "monto_total": 119000,
  "fecha_emision": "2026-11-20",
  "fecha_vencimiento": "2026-12-20",
  "fecha_validacion": "2026-11-21T10:00:00-03:00",
  "id_validador": 7
}
```

La respuesta incluye la factura registrada, su cuenta por pagar asociada, el monto pagado, el monto en proceso y el saldo disponible. El identificador id_factura_compras es la clave de idempotencia. La primera creación responde 201; un reenvío equivalente responde 200 y una reutilización incompatible responde 409.

### 5.2. Solicitar pago de factura

`POST /api/finanzas/integracion/compras/solicitudes-pago`

Permite solicitar el pago total o parcial de una factura previamente registrada.

| Campo | Tipo | Obligatorio |
|---|---|---|
| referencia_externa | String | Sí |
| id_factura_compras | Integer | Sí |
| monto | Number | Sí |
| metodo_pago | String | No |
| descripcion | String | No |
| id_solicitante | Integer | No |

```json
{
  "referencia_externa": "SP-2026-0001",
  "id_factura_compras": 501,
  "monto": 100000,
  "metodo_pago": "transferencia",
  "descripcion": "Pago de factura proveedor",
  "id_solicitante": 7
}
```

El registro no implica ejecución inmediata. La operación permanece pendiente hasta la decisión de Finanzas. Se admiten pagos parciales sujetos al saldo disponible. La referencia externa es la clave de idempotencia; el reenvío compara factura y monto. Tras un rechazo se requiere una referencia nueva para otra solicitud.

### 5.3. Consultas

| Método | Ruta relativa a /api/finanzas |
|---|---|
| GET | /integracion/compras/facturas-validadas/:idFacturaCompras |
| GET | /integracion/compras/solicitudes-pago/:referencia |
| GET | /facturas-proveedor?orden_compra=7001 |
| GET | /facturas-proveedor?proveedor=42 |

Para registrar previamente una obligación por el total de una OC, especialmente si existe facturación parcial, utilizar `POST /api/finanzas/cuentas-pagar` con id_oc, monto_total y, opcionalmente, fecha_emision y fecha_vencimiento.

### 5.4. Flujo de integración

```mermaid
flowchart TD
    A[Compras valida factura] --> B[Finanzas registra factura y CxP]
    B --> C[Compras solicita pago]
    C --> D[Operación pendiente]
    D --> E{Finanzas autoriza}
    E -->|Sí| F[Ejecutar egreso y notificar]
    E -->|No| G[Rechazar solicitud y notificar]
```

Para el detalle completo de validaciones y respuestas, consultar [Contrato de integración Compras](CONTRATO_INTEGRACION_COMPRAS.md).

## 6. Integración con E-commerce y Ventas — Grupo 3

E-commerce notifica cada pago confirmado (pago listo para ser registrado). Finanzas registra el ingreso en la cuenta por cobrar de la venta y lo autoriza: con tarjeta, de inmediato; con transferencia, tras la validación de un analista, Finanzas devuelve una respuesta (autorizado, rechazado, pendiente).

### 6.1. Registrar cobro confirmado

`POST /api/finanzas/integracion/ecommerce/cobros`

| Campo | Tipo | Obligatorio |
|---|---|---|
| id_evento | UUID | Sí |
| tipo | String (cobro.confirmado) | Sí |
| version | Integer (1) | Sí |
| fecha | ISO 8601 | Sí |
| fuente | String (ecommerce) | Sí |
| datos.id_venta | Integer | Sí |
| datos.id_pedido | Integer | Sí |
| datos.id_cliente | Integer | Sí |
| datos.id_pago | String (máx. 64) | Sí |
| datos.monto_total | Integer | Sí |
| datos.metodo_pago | String (tarjeta o transferencia) | Sí |
| datos.estado_pago | String (pagada) | Sí |
| datos.fecha_confirmacion | ISO 8601 | Sí |
| datos.referencia_transaccion | String (máx. 100) | Sí |

```json
{
  "id_evento": "6f1d2c9a-3b7e-4c11-9a0e-5d2f8b7c4e21",
  "tipo": "cobro.confirmado",
  "version": 1,
  "fecha": "2026-12-01T10:00:05-03:00",
  "fuente": "ecommerce",
  "datos": {
    "id_venta": 3001,
    "id_pedido": 9001,
    "id_cliente": 55,
    "id_pago": "PAY-2026-0001",
    "monto_total": 45990,
    "metodo_pago": "tarjeta",
    "estado_pago": "pagada",
    "fecha_confirmacion": "2026-12-01T09:58:00-03:00",
    "referencia_transaccion": "pi_3QxAbC123"
  }
}
```

id_pago es la clave de idempotencia: la primera recepción responde 201, un reenvío equivalente responde 200 y una reutilización incompatible responde 409. Solo se aceptan cobros completos: monto_total debe ser igual al total de la venta. La tarjeta se autoriza al recibirla (usuario de sistema `ECOMMERCE_AUTORIZADOR_ID`). La transferencia queda pendiente hasta `POST /operaciones/:id/decision`.

La respuesta incluye la operación y un bloque `cobro` con id_operacion, estado_autorizacion, ingreso_registrado, fecha_registro, id_mov_fin y motivo_rechazo.

### 6.2. Consultas

| Método | Ruta relativa a /api/finanzas |
|---|---|
| GET | /integracion/ecommerce/cobros/:idPago |
| GET | /cobros-ecommerce?estado=pendiente&metodo_pago=transferencia |
| GET | /cobros-ecommerce?venta=3001 |
| GET | /eventos?destinatario=ventas |

Los eventos a ventas incluyen el mismo bloque `cobro`. Los endpoints generales (`/cuentas-cobrar` y `/operaciones` con id_cxc) quedan para registros manuales de Finanzas.

### 6.3. Flujo de integración

```mermaid
flowchart TD
    A[E-commerce confirma pago] --> B[Finanzas registra cobro y CxC]
    B --> C{Método de pago}
    C -->|Tarjeta| D[Autorizar y registrar ingreso]
    C -->|Transferencia| E[Operación pendiente]
    E --> F{Analista valida}
    F -->|Sí| D
    F -->|No| G[Rechazar con motivo]
    D --> H[Notificar a Ventas]
    G --> H
```

Pendiente con E-commerce: correspondencia entre id_venta e id_pedido y endpoint de validación de la venta. Para el detalle completo, consultar [Contrato de integración E-commerce](CONTRATO_INTEGRACION_ECOMMERCE.md).

## 7. Integración con Postventa — Grupo 8

### 7.1. Solicitar reembolso

Postventa puede enviar su JSON a `POST /api/finanzas/integracion/postventa/reembolsos` con JWT de rol `ADMIN`. Finanzas toma `id` como identificador de reembolso y busca el cobro por `id_venta` e `id_pedido`. [Cuerpo de la solicitud](CONTRATO_INTEGRACION_POSTVENTA.md#solicitud-enviada-por-postventa)

`POST /api/finanzas/operaciones`

```json
{
  "id_reembolso": 25,
  "monto": 29990,
  "metodo_pago": "transferencia",
  "descripcion": "Reembolso por devolución de producto"
}
```

| Campo | Tipo | Obligatorio |
|---|---|---|
| id_reembolso | Integer | Sí |
| monto | Integer positivo en CLP | Sí |
| metodo_pago | String | No |
| descripcion | String | No |

Finanzas consulta la solicitud aprobada en Postventa, verifica el ingreso original y reserva saldo para una operación pendiente. Un reenvío equivalente devuelve `200` y la operación existente. La aprobación financiera vuelve a verificar el saldo antes de generar el egreso. [Contrato e idempotencia](CONTRATO_INTEGRACION_POSTVENTA.md)

### 7.2. Consultar reembolsos

| Método | Ruta relativa a /api/finanzas |
|---|---|
| GET | /operaciones?origen=reembolso |
| GET | /operaciones/:id |
| GET | /eventos?destinatario=postventa |

### 7.3. Notificar la resolución

Cuando se confirma la decisión, el Outbox envía `POST /api/postventa/reembolsos/{id_reembolso}/notificacion-finanzas` con `estado`, `id_operacion_finanzas` y `detalle`. [Configuración y cuerpo de la resolución](CONTRATO_INTEGRACION_POSTVENTA.md#notificación-de-la-resolución)

## 8. Gestión de operaciones financieras

El endpoint general `POST /api/finanzas/operaciones` admite tres orígenes:

| Origen | Identificador requerido | Flujo |
|---|---|---|
| Cobro de venta | id_cxc | Ingreso |
| Pago a proveedor | id_cxp | Egreso |
| Reembolso | id_reembolso | Egreso |

Cada solicitud debe contener exactamente uno de estos identificadores y un monto positivo. El reembolso requiere CLP enteros. Los cobros y pagos a proveedores admiten hasta dos decimales. El método y la descripción son opcionales al solicitar la operación.

### 8.1. Autorización de operaciones

`POST /api/finanzas/operaciones/:id/decision`

Uso administrativo de Finanzas.

Aprobación:

```json
{
  "decision": "aprobada",
  "metodo_pago": "transferencia",
  "observacion": "Operación validada"
}
```

Rechazo:

```json
{
  "decision": "rechazada",
  "observacion": "Documentación insuficiente"
}
```

La aprobación exige método de pago, previamente registrado o indicado en la decisión. El rechazo exige motivo y no admite método de pago.

### 8.2. Ciclo de vida

```mermaid
flowchart TD
    A[Pendiente] -->|Aprobar| B[Ejecutada: genera movimiento]
    A -->|Rechazar| C[Rechazada: sin movimiento]
```

| Estado | Significado |
|---|---|
| pendiente | Espera autorización financiera |
| ejecutada | Operación autorizada y movimiento registrado |
| rechazada | Operación denegada sin movimiento de dinero |

Los estados ejecutada y rechazada son definitivos.

### 8.3. Métodos de pago admitidos

| Valor | Descripción |
|---|---|
| efectivo | Pago en efectivo |
| transferencia | Transferencia bancaria |
| tarjeta | Pago con tarjeta |
| simulado | Operación simulada |

## 9. Notificaciones entre módulos

El patrón Transactional Outbox persiste las notificaciones junto con las transacciones financieras y permite entregarlas posteriormente a los módulos correspondientes.

```mermaid
flowchart TD
    A[Operación financiera] --> B[Transactional Outbox]
    B -->|Push / Pull| C[Compras]
    B -->|Push / Pull| D[Ventas]
    B -->|Push / Pull| E[Postventa]
```

### 9.1. Eventos disponibles

| Evento | Descripción |
|---|---|
| pago.solicitado | Se registra una operación financiera |
| pago.ejecutado | Se autoriza y ejecuta una operación |
| pago.rechazado | Se rechaza una operación |

### 9.2. Consulta de eventos (Pull)

```http
GET /api/finanzas/eventos?destinatario=compras&desde_secuencia=0&limite=100
```

| Parámetro | Tipo | Obligatorio |
|---|---|---|
| destinatario | String | Sí |
| desde_secuencia | Integer | No |
| limite | Integer (1-500) | No |

Destinatarios admitidos: compras, ventas y postventa. La respuesta contiene eventos y ultima_secuencia; el consumidor debe conservar este cursor para la siguiente lectura.

### 9.3. Notificaciones automáticas (Push)

| Variable | Propósito |
|---|---|
| OUTBOX_PUBLICADOR_ENABLED | Habilitar publicación automática |
| OUTBOX_COMPRAS_URL | Webhook de Compras |
| OUTBOX_VENTAS_URL | Webhook de Ventas |
| OUTBOX_POSTVENTA_URL | Webhook de Postventa |
| OUTBOX_SECRETO | Secreto compartido para firma HMAC |

El receptor deberá deduplicar mediante id_evento, debido a la entrega al menos una vez. No deberá reemplazar un estado final por pendiente. La confirmación de recepción requiere una respuesta HTTP 2xx. Las cabeceras del webhook incluyen Content-Type, Idempotency-Key, X-Finanzas-Evento y X-Finanzas-Firma cuando corresponda.

## 10. Códigos de respuesta HTTP

| Código | Significado |
|---|---|
| 200 OK | Consulta, decisión o reenvío idempotente exitoso en Compras y E-commerce |
| 201 Created | Registro creado correctamente |
| 400 Bad Request | Parámetros inválidos o reglas de validación incumplidas |
| 403 Forbidden | Acceso no habilitado por el guard actual |
| 404 Not Found | Recurso financiero inexistente |
| 409 Conflict | Conflicto de estado, duplicidad o saldo insuficiente |
| 500 Internal Server Error | Error inesperado de Finanzas |
| 503 Service Unavailable | Dependencia externa no disponible |

En las rutas de E-commerce, los errores incluyen además un `codigo` estable (por ejemplo, `COBRO_PARCIAL` o `VENTA_YA_COBRADA`).

## 11. Seguridad y autenticación

Los endpoints protegidos usan JWT y permisos por rol. `POST /auth/login` emite el token de usuario y `GET /api/finanzas/salud` es público. El receptor común de eventos exige rol `ADMIN` y la habilitación local.

```env
MOCK_AUTH_ENABLED=true
```

También debe cumplirse la condición de entorno local establecida en el código. La autenticación definitiva entre servicios deberá coordinarse con Recursos Humanos. La API no debe considerarse habilitada para una integración productiva segura.

### Referencias técnicas

- [Controlador principal](../back/Finanzas/v2/finanzas-v2.controller.ts)
- [DTO de Finanzas V2](../back/Finanzas/v2/finanzas-v2.dto.ts)
- [Servicio de Finanzas V2](../back/Finanzas/v2/finanzas-v2.service.ts)
- [Controlador de Compras](../back/Finanzas/v2/compras/integracion-compras.controller.ts)
- [Contrato de Compras](CONTRATO_INTEGRACION_COMPRAS.md)
- [Contrato TypeScript](../back/Finanzas/v2/contratos/integracion-compras.contrato.ts)
- [Controlador de E-commerce](../back/Finanzas/v2/ecommerce/integracion-ecommerce.controller.ts)
- [Contrato de E-commerce](CONTRATO_INTEGRACION_ECOMMERCE.md)
- [Contrato TypeScript de E-commerce](../back/Finanzas/v2/contratos/integracion-ecommerce.contrato.ts)
- [Módulo principal](../back/app.module.ts)
- [Guard JWT](../back/auth/jwt-auth.guard.ts)
- [Restricción local del receptor](../back/Finanzas/v2/eventos/eventos-local.guard.ts)
