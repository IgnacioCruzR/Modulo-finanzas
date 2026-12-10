# Contratos de salida de Finanzas ERP · US15 / SCRUM-81

## Resultado por módulo

| Módulo | Canal de salida vigente | Correlación e idempotencia del consumidor |
| --- | --- | --- |
| Compras | Para las OC importadas por REST, `GET /api/finanzas/integracion/compras/ordenes/{id_oc}` admite la clave de lectura de Compras o JWT `ADMIN`. El flujo histórico consulta por `GET /api/finanzas/integracion/compras/solicitudes-pago/{referencia_externa}` con JWT `ADMIN`. | `id_oc` identifica la OC y `id_operacion` vincula su último intento de pago. En el flujo histórico se usa `referencia_externa`. [Consulta por OC](INTEGRACION_COMPRAS_REST.md#consulta-de-resultado-desde-compras) · [Resultado histórico](CONTRATO_INTEGRACION_COMPRAS.md#resultado) |
| Postventa | `POST /api/postventa/reembolsos/{id_reembolso}/notificacion-finanzas` recibe `ResolucionReembolsoPostventa` al ejecutar o rechazar. | `id_reembolso` va en la ruta. `id_operacion_finanzas` identifica la operación con prefijo `FIN-`. Deduplicar persistentemente por `Idempotency-Key`, que contiene el UUID del Outbox y se conserva al reenviar. [Contrato de Postventa](CONTRATO_INTEGRACION_POSTVENTA.md#notificación-de-la-resolución) |
| RRHH | `POST /hr/liquidaciones/{payrollId}/resultado-financiero` recibe `ResultadoParaRrhh`. | `payrollId` enlaza la liquidación y `financialOperationId` la operación. Deduplicar por `eventId`, que coincide con `Idempotency-Key`. Cada transición tiene su propio UUID. [Integración RRHH](INTEGRACION_RRHH_LOCAL.md#endpoints-y-resultado-enviado) |
| E-Commerce | `GET /api/finanzas/integracion/ecommerce/cobros/{id_pago}` ya expone `ResultadoCobro`. El Outbox genera eventos para `ventas`. **Sigue pendiente confirmar el mecanismo externo de recepción.** | `id_pago` correlaciona la consulta por REST. Si se acuerda consumir eventos, deduplicar por `id_evento` o por la cabecera equivalente `Idempotency-Key` en push. [Contrato E-Commerce](CONTRATO_INTEGRACION_ECOMMERCE.md#5-notificaciones-de-cobro) |
| CRM | Recibe tratamiento administrativo en Finanzas. | La salida financiera y su clave de consumo quedan fuera del flujo de CRM. [Contrato CRM](CONTRATO_INTEGRACION_CRM.md) |

El catálogo identifica los eventos que persiste el Outbox y el canal acordado para entregar resultados. El sobre interno conserva `id_evento`, `tipo`, `version`, `secuencia`, `fecha`, `fuente`, `destinatario`, `agregado` y `datos`. `secuencia` es el cursor de consulta. Al recibir eventos fuera de orden, conservar el estado final de la operación. [Catálogo ERP](CONTRATO_EVENTOS_ERP.md#catálogo)

## Campos del resultado

| Campo | REST y sobre ERP (`datos`) | Callback Postventa | Publicador RRHH |
| --- | --- | --- | --- |
| Operación financiera | `id_operacion`, equivalente a `agregado.id` en el sobre | `id_operacion_finanzas` | `financialOperationId` |
| Referencia externa | `solicitud.referencia_externa` cuando hay solicitud de origen. E-Commerce también entrega `cobro.id_pago` y Postventa `referencias.id_reembolso`. | `{id_reembolso}` en la ruta | `payrollId` en la ruta y el cuerpo |
| Estado financiero | `estado` con valores `pendiente`, `ejecutada` o `rechazada` | `estado` con valores `aprobado` o `rechazado` | `status` con valores `pendiente`, `autorizada` o `rechazada` |
| Importe y moneda | `monto` como cadena decimal y `moneda: "CLP"` | Disponibles en el sobre de Finanzas | `paidAmount` numérico al ejecutar, con CLP implícito en el contrato |
| Fecha de ejecución | `fecha_ejecucion` al ejecutar | Disponible en el sobre de Finanzas | `executionDate` al ejecutar, en formato `YYYY-MM-DD` de `America/Santiago` |
| Movimiento | `movimiento.id_mov_fin`, `tipo_flujo` y `fecha_movimiento` al ejecutar | Disponible en el sobre de Finanzas | `financialMovementId` al ejecutar |
| Motivo de rechazo | `autorizacion.observacion`. E-Commerce también entrega `cobro.motivo_rechazo` cuando proviene de esa integración. | `detalle` al rechazar | `rejectionReason` al rechazar |

El callback de Postventa usa `FINANCE_CALLBACK_TOKEN` y conserva sus tres campos. El importe, la moneda, la fecha y el movimiento se consultan en `GET /api/finanzas/eventos?destinatario=postventa`. El sobre y las consultas REST de Finanzas conservan los identificadores `BIGINT` y los importes `NUMERIC` como cadenas. El receptor nativo de RRHH conserva sus campos numéricos `payrollId` y `paidAmount`. [Contrato de Postventa](CONTRATO_INTEGRACION_POSTVENTA.md#notificación-de-la-resolución) · [Contrato común](../back/Finanzas/v2/contratos/integracion-compras.contrato.ts) · [Contrato nativo de RRHH](../back/Finanzas/v2/contratos/integracion-rrhh.contrato.ts)

## Ejecución financiera y confirmación bancaria

`ejecutada`, `pago.ejecutado`, el `aprobado` con detalle `Pago confirmado` de Postventa y el `autorizada` con `paidAmount` de RRHH acreditan el registro del movimiento en la caja de Finanzas. La transferencia bancaria real requiere una confirmación externa. Elegir `transferencia` como método registra cómo se clasificó el movimiento. En el resultado interno de remuneraciones, `bankConfirmation` sigue en `no_integrada` y `paidAmount` permanece en `null`. [Integración RRHH](INTEGRACION_RRHH_LOCAL.md#endpoints-y-resultado-enviado)
