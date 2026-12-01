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
| Autenticación actual | Administrador simulado en entorno local |
| Base de datos | PostgreSQL |
| Esquema | finanzas |

La URL definitiva deberá comunicarse cuando exista un entorno de despliegue compartido. Las entradas utilizan identificadores y montos numéricos JSON; las salidas BIGINT y NUMERIC se representan como cadenas. Las fechas utilizan YYYY-MM-DD y los instantes ISO 8601 con zona horaria cuando corresponda. Los campos desconocidos se rechazan con HTTP 400.

## 4. Integración con los módulos del ERP

| Módulo | Responsabilidad financiera | Estado en código |
|---|---|---|
| Compras | Facturas de proveedores y solicitudes de pago | Contrato específico implementado |
| E-commerce y Ventas | Cuentas por cobrar e ingresos por ventas | Endpoints generales |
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

Permite registrar obligaciones correspondientes a ventas y gestionar sus cobros mediante los endpoints generales.

### 6.1. Registrar cuenta por cobrar

`POST /api/finanzas/cuentas-cobrar`

| Campo | Tipo | Obligatorio |
|---|---|---|
| id_venta | Integer | Sí |
| monto_total | Number | Sí |
| fecha_emision | Date | No |
| fecha_vencimiento | Date | No |

```json
{
  "id_venta": 1001,
  "monto_total": 59990,
  "fecha_emision": "2026-12-01",
  "fecha_vencimiento": "2026-12-01"
}
```

Finanzas valida la referencia externa mediante su adaptador y genera una cuenta por cobrar.

### 6.2. Solicitar registro de cobro

`POST /api/finanzas/operaciones`

```json
{
  "id_cxc": 15,
  "monto": 59990,
  "metodo_pago": "tarjeta",
  "descripcion": "Cobro asociado a venta 1001"
}
```

El id_cxc corresponde a la cuenta por cobrar generada por Finanzas, no a la venta. La operación requiere autorización antes de generar el ingreso.

### 6.3. Consultar estado financiero

| Método | Ruta relativa a /api/finanzas |
|---|---|
| GET | /cuentas-cobrar?venta=1001 |
| GET | /cuentas-cobrar/:id |
| GET | /operaciones?origen=cobro |
| GET | /operaciones/:id |
| GET | /eventos?destinatario=ventas |

El código utiliza id_venta, no id_pedido. Se debe acordar la correspondencia entre ambos con E-commerce. Una autorización administrativa no equivale a confirmación de una pasarela de pago externa.

## 7. Integración con Postventa — Grupo 8

### 7.1. Solicitar reembolso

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
| monto | Number | Sí |
| metodo_pago | String | No |
| descripcion | String | No |

Finanzas valida la referencia externa y registra una operación pendiente. Una vez autorizada, genera un movimiento de egreso.

### 7.2. Consultar reembolsos

| Método | Ruta relativa a /api/finanzas |
|---|---|
| GET | /operaciones?origen=reembolso |
| GET | /operaciones/:id |
| GET | /eventos?destinatario=postventa |

## 8. Gestión de operaciones financieras

El endpoint general `POST /api/finanzas/operaciones` admite tres orígenes:

| Origen | Identificador requerido | Flujo |
|---|---|---|
| Cobro de venta | id_cxc | Ingreso |
| Pago a proveedor | id_cxp | Egreso |
| Reembolso | id_reembolso | Egreso |

Cada solicitud debe contener exactamente uno de estos identificadores, un monto positivo con hasta dos decimales y, opcionalmente, método de pago y descripción.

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
| 200 OK | Consulta, decisión o reenvío idempotente exitoso en Compras |
| 201 Created | Registro creado correctamente |
| 400 Bad Request | Parámetros inválidos o reglas de validación incumplidas |
| 403 Forbidden | Acceso no habilitado por el guard actual |
| 404 Not Found | Recurso financiero inexistente |
| 409 Conflict | Conflicto de estado, duplicidad o saldo insuficiente |
| 503 Service Unavailable | Dependencia externa no disponible |

## 11. Seguridad y autenticación

Los endpoints protegidos utilizan MockAdminGuard, que asigna una identidad administrativa simulada en el entorno local. El endpoint de salud no utiliza dicho guard.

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
- [Módulo principal](../back/app.module.ts)
- [Guard de autenticación](../back/Finanzas/v2/mock-admin.guard.ts)
