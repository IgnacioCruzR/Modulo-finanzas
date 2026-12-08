# Auditoría técnica de US13

**8 de diciembre de 2026 · Rama `eventos`.** El receptor común procesa en local los eventos de E-Commerce, Compras y Postventa. La integración productiva requiere autenticación entre servicios, acuerdos externos y verificación del consumo de notificaciones. [Historia y criterios originales](https://finanzaslego.atlassian.net/browse/SCRUM-67)

La matriz incorpora la integración de Postventa y conserva los resultados de SCRUM-75 como evidencia histórica. La integración posterior de `main` incorporó el JWT de usuario de US10. El receptor sigue restringido al entorno local y la autenticación productiva entre servicios permanece pendiente. [Seguridad vigente](../back/Finanzas/v2/README.md#seguridad-y-dependencias)

## Matriz de criterios de SCRUM-67

| Nº | Criterio original | Estado | Componente y prueba | Evidencia y dependencias |
|---|---|---|---|---|
| 1 | Definir una estructura común y versionada para los eventos. | **Cumplido** | [Sobre `EventoErp`](../back/Finanzas/v2/contratos/evento-erp.contrato.ts), [catálogo](../back/Finanzas/v2/contratos/eventos-erp.catalogo.ts) y [pruebas del receptor](../back/tests/eventos-receptor.test.cjs). | Seis campos comunes y selección por fuente, tipo y versión. La API rechaza combinaciones fuera del catálogo. |
| 2 | Documentar los contratos de entrada y salida de E-Commerce, Compras y Postventa. | **Parcial** | [Contratos y ejemplos](CONTRATO_EVENTOS_ERP.md) · [Contrato confirmado de Postventa](CONTRATO_INTEGRACION_POSTVENTA.md) | Los tres módulos tienen ejemplos y las salidas del Outbox están documentadas. Quedan acuerdos externos de E-Commerce y Compras. |
| 3 | Acordar el mecanismo de transporte entre los equipos. | **Bloqueado** | [ADR de transporte](ADR_TRANSPORTE_EVENTOS_ERP.md) y [distribución HTTP en local](../back/tests/eventos-distribucion.integration.cjs). | Se documentó la decisión técnica de HTTP REST y Outbox. La suite acredita viabilidad técnica local. El acuerdo entre equipos sigue pendiente de confirmación. |
| 4 | Implementar validación de identificadores, origen, tipo, versión, fecha y contenido del evento. | **Cumplido localmente** | [DTO del sobre](../back/Finanzas/v2/eventos/eventos.dto.ts), [distribuidor](../back/Finanzas/v2/eventos/eventos-distribuidor.service.ts), [pruebas del receptor](../back/tests/eventos-receptor.test.cjs) y [de distribución](../back/tests/eventos-distribucion.integration.cjs). | Se prueban ausencias, fechas e identificadores inválidos, versiones desconocidas, combinaciones incompatibles, montos y claves desconocidas. La validación productiva del origen autenticado corresponde al criterio 5. |
| 5 | Integrar los controles de autenticación definidos en SCRUM-43. | **Bloqueado** | [Pruebas del guard local](../back/tests/eventos-receptor.test.cjs), [puerto de identidad](../back/Finanzas/v2/eventos/eventos-receptor.port.ts) y pruebas de fuente incompatible. | Se rechaza acceso fuera de local. El principal simulado solo prueba la comprobación de fuente. Faltan las credenciales verificables y los permisos de servicios de [SCRUM-43](https://finanzaslego.atlassian.net/browse/SCRUM-43). |
| 6 | Distribuir los eventos válidos al proceso financiero correspondiente. | **Cumplido localmente** | [Distribuidor y manejadores](../back/Finanzas/v2/eventos/eventos-distribuidor.service.ts) · [Pruebas de Postventa](../back/tests/postventa.integration.cjs) | Los cuatro tipos entrantes llegan a sus servicios financieros. Postventa converge con la ruta histórica, deduplica por `id_reembolso` y crea una operación pendiente. |
| 7 | Rechazar eventos inválidos, desconocidos o incompatibles sin modificar la caja. | **Cumplido localmente** | [Pruebas HTTP](../back/tests/eventos-receptor.test.cjs), [pruebas de distribución y rollback](../back/tests/eventos-distribucion.integration.cjs). | Los rechazos conservan cuentas, operaciones, autorizaciones, movimientos, saldo, Inbox y Outbox. El fallo al confirmar la transacción revierte todos los efectos. |
| 8 | Reutilizar los mecanismos existentes de validación de referencias externas. | **Parcial** | [Adaptadores](../back/Finanzas/v2/integraciones/adaptadores.ts) · [Pruebas de Postventa](../back/tests/postventa.integration.cjs) | Se reutilizan venta, OC, usuario de sistema y el puente HTTP de reembolso. La validación definitiva de `id_venta` sigue pendiente. |
| 9 | Disponer de pruebas automatizadas utilizando emisores simulados en el entorno local. | **Cumplido** | [Receptor](../back/tests/eventos-receptor.test.cjs) · [Distribución](../back/tests/eventos-distribucion.integration.cjs) · [Postventa](../back/tests/postventa.integration.cjs) | La suite de Postventa utiliza el contrato confirmado servido por HTTP y PostgreSQL local. |
| 10 | Documentar el mecanismo de integración para que pueda ser utilizado por los demás integrantes del equipo. | **Cumplido** | [Guía HTTP](GUIA_INTEGRACION_EVENTOS_ERP.md), [API V2](../back/Finanzas/v2/README.md#receptor-común-de-eventos-erp) y [migración local](../database/local/USO_LOCAL.md#actualizar-una-base-existente). | Incluye configuración, cinco ejemplos de entrada, reintentos, migraciones, autorización y verificación local. Los estados de adopción externa se documentan por módulo. |

## Fases y recomendación de cierre

| Fase | Commit local | Recomendación |
|---|---|---|
| SCRUM-71 | `5e970c000e84066e30872efa2a3e39ecacf4fdaf` | Cierre técnico del estándar, catálogo y versionado. Mantener visibles los acuerdos de los contratos propuestos. |
| SCRUM-72 | `0827dcd08feb6406ceaa92d6ae5a7f18d0fd5f8e` | Cierre del entregable documental. Mantener abierto el criterio de acuerdo entre equipos de SCRUM-67. |
| SCRUM-73 | `09cae5d3b66ce03b4e1bc0bb5c563b7ac1a1b1bb` | Cierre técnico del receptor NestJS y su guard local. La activación productiva sigue en SCRUM-43. |
| SCRUM-74 | `d84972cbb3c5ddb1d102f3deeb93d3d1c452bf8c` | Cierre técnico de los tres manejadores originales y de su atomicidad. |
| SCRUM-75 | `b63b0fe` | Cierre técnico de pruebas y documentación. |

## Cobertura al cierre de SCRUM-75

La revisión de las 68 pruebas previas encontró cobertura para contratos, ambos medios de cobro, facturas y solicitudes, rechazo de Postventa, bloqueo productivo, referencias externas, reenvío y concurrencia entre rutas, UUID incompatible y rollback. SCRUM-75 agrega el fallo del autorizador de tarjetas y automatiza la instalación limpia, la actualización con un cobro previo al Inbox y las dos condiciones de reversa. Se conservan las suites de regresión. [Distribución](../back/tests/eventos-distribucion.integration.cjs) · [Migraciones](../back/tests/eventos-migracion.integration.cjs)

| Escenario | Estado comprobado en PostgreSQL |
|---|---|
| Cobro de tarjeta y sus reenvíos | El primer envío del caso automatizado agrega una cuenta por cobrar, una operación, una autorización del usuario de sistema, un ingreso de **12000 CLP**, una recepción y dos notificaciones. El reenvío equivalente conserva esos valores. |
| Transferencia concurrente por ruta histórica y común | Un `201` y dos `200` para la misma operación. Queda pendiente y genera una sola notificación. Conserva autorización, movimientos y saldo. |
| Factura y solicitud concurrentes | Una factura para la OC y una operación pendiente para la solicitud. La recepción crea la cuenta por pagar cuando corresponde. El pago pendiente agrega una notificación sin afectar el saldo de caja. |
| Contenido inválido, Postventa bloqueada, referencia rechazada y fallo del autorizador | Comparación de antes y después con cuentas, operaciones, autorizaciones, movimientos, saldo, Inbox y Outbox iguales. El fallo del autorizador devuelve `503 INTEGRACION_NO_CONFIGURADA`. |
| Fallo diferido al confirmar el Inbox | Se verifica el rollback del alta de tarjeta, incluidas autorización, ingreso, notificaciones y saldo. Corregido el fallo, el mismo UUID puede completar una única creación. |
| Cobro histórico, migración 11 y reenvío | El cobro anterior a la 11 genera un ingreso inicial de **12000 CLP**. La ruta común requiere Inbox. Tras aplicar 11, el reenvío recupera el mismo resultado y solo agrega el registro del Inbox. Se comparan las filas financieras y del Outbox completas, incluida la vista de caja. |

También se ejecutaron los cinco sobres de la guía contra la API local. Los cuatro eventos admitidos devolvieron `201` y después `200` al reenviarlos. Postventa respondió `503` en ambas rondas. El primer envío conjunto agregó dos cuentas por cobrar, una cuenta por pagar, tres operaciones, una autorización, un movimiento, cuatro recepciones y cuatro notificaciones. El saldo aumentó **45990 CLP**, por la tarjeta. La segunda ronda conservó todos esos valores. [Ejemplos reproducidos](GUIA_INTEGRACION_EVENTOS_ERP.md#envío-http-con-emisores-simulados)

## Verificación de SCRUM-75

Entorno de auditoría en Windows con Node **22.21.0**, TypeScript **5.7.3**, Vite **6.4.5** y PostgreSQL nativo **18.4**. El clúster se inicializó con `initdb -D <directorio-efímero> -A trust -U erp_user --encoding=UTF8 --no-locale --no-sync` y se ejecutó con `postgres -D <directorio-efímero> -h 127.0.0.1 -p <puerto-libre>`. Se usaron bases `erp_local` efímeras, puertos locales y una API NestJS apuntando a ese clúster, con fixtures y `FINANZAS_TEST_ISOLATED=1` para las suites. La base compartida quedó fuera de la verificación.

| Comando | Resultado |
|---|---|
| `npm.cmd run test:integraciones --prefix back` | Compilación `tsc -p tsconfig.json` aprobada. **31 aprobadas, 0 fallidas**. Incluye referencias, contratos, Outbox y receptor. |
| Desde `front`, `npm.cmd exec --offline -- tsc -b --pretty false` y `npm.cmd exec --offline -- vite build --configLoader native` | TypeScript y build de producción aprobados. |
| `node --test back/tests/central.integration.cjs` | **14 aprobadas, 0 fallidas**. |
| `node --test back/tests/eventos-distribucion.integration.cjs` | **9 aprobadas, 0 fallidas**. |
| `node --test back/tests/eventos-migracion.integration.cjs` | **3 aprobadas, 0 fallidas**. Comprueba instalación limpia, actualización sobre un cobro persistido, reversa vacía y bloqueo de reversa poblada. |
| `node --test back/tests/tomas-seed.integration.cjs` | **1 aprobada, 0 fallidas**. Seeder repetible y saldo conservado al volver a aplicarlo. |
| `node --test front/tests/cash-date.cjs front/tests/central-flow.cjs front/tests/tomas-seed-query.cjs` | **8 aprobadas, 0 fallidas**. Se compilaron los clientes con esbuild y se dirigió el tráfico de prueba a la API local. |
| `node --test front/tests/payment-request.integration.cjs` | **6 aprobadas, 0 fallidas**. API y base de la prueba de formulario aisladas de las suites anteriores. |
| `psql -h 127.0.0.1 -p <puerto-libre> -U erp_user -d <base-qa> -v ON_ERROR_STOP=1 -f <archivo.sql>` | Preflight y migración 06 comprobados. Ida, reversa e ida de 08, 09, 10 y 11 sobre copias independientes. La reversa de 11 con recepciones falló como estaba previsto y conservó los datos. |
| `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/Test-ModeloCentral.ps1` y el mismo comando para `scripts/Test-FormularioPago.ps1` | Docker bloqueado por permisos sobre su configuración y `buildx`. Ambos comandos se detuvieron en `docker build`. Se ejecutaron las suites equivalentes con PostgreSQL nativo efímero. PostgreSQL 17 bajo Docker sigue pendiente de verificación. |

**Total reportado por Node: 72 aprobadas, 0 fallidas.** Incluye 68 pruebas de regresión y cuatro entradas TAP adicionales correspondientes a tres casos nuevos y un grupo de pruebas de migración. El bloqueo de Docker es un fallo del entorno de ejecución y queda registrado aparte del conteo de pruebas. Se conservaron las migraciones históricas.

## Integración de Postventa

Finanzas consulta el endpoint acordado, contrasta monto, venta, pedido y pago, y exige un ingreso ejecutado. El receptor común y la ruta histórica comparten la idempotencia persistente y la reserva. La migración 12 serializa la comprobación del saldo al reservar y al autorizar. La operación, la solicitud, el Inbox de la ruta común y las notificaciones se confirman en una sola transacción. Los movimientos solo ocurren tras aprobar en Finanzas. [Contrato de Postventa](CONTRATO_INTEGRACION_POSTVENTA.md) · [Pruebas](../back/tests/postventa.integration.cjs)

La compilación TypeScript y las **77 pruebas reportadas por Node** pasaron. El conteo incluye grupos TAP. Pasaron 31 pruebas sin base y 46 entradas de la ejecución local con PostgreSQL nativo 18.4 y un servidor HTTP simulado en loopback. Estas últimas incluyen Postventa (6), modelo central (14), distribución (8), migración de eventos (3), seeder (1) y regresiones de clientes financieros (14). También se verificaron la reversa de la 12 vacía, su bloqueo con vínculos persistidos y el rechazo productivo del receptor incluso con JWT administrador. Docker quedó pendiente por permisos de acceso al daemon.

## Pendientes para producción

1. Integrar SCRUM-43 con identidad verificable por servicio, permisos por fuente y evento, y autorización separada para decisiones financieras. Validar accesos denegados, rotación y revocación con la identidad ERP real. [SCRUM-43](https://finanzaslego.atlassian.net/browse/SCRUM-43)
2. Confirmar transporte, adopción, autenticación y consumo con los equipos. E-Commerce y Ventas deben acordar la relación entre `id_venta` e `id_pedido` y su endpoint de validación. En Compras quedan la adopción del sobre y la validación externa de OC. Postventa debe confirmar cómo verificar una solicitud por caso, pues Finanzas recibe `id_reembolso` y deduplica por ese identificador. [SCRUM-61](https://finanzaslego.atlassian.net/browse/SCRUM-61) · [SCRUM-46](https://finanzaslego.atlassian.net/browse/SCRUM-46) · [SCRUM-49](https://finanzaslego.atlassian.net/browse/SCRUM-49) · [Contrato de Postventa](CONTRATO_INTEGRACION_POSTVENTA.md#límites-conocidos)
3. Acordar seguridad y recuperación de las salidas. Pull requiere permisos por destinatario y una estrategia de recuperación validada antes de usarse como vía única para eventos críticos. El orden de `secuencia` por consulta y los commits concurrentes permiten que aparezca una fila detrás de un cursor que ya avanzó. Push requiere destinos HTTPS, verificación de firma y acuerdos sobre custodia y rotación de secretos. Estos puntos siguen abiertos. [ADR del transporte](ADR_TRANSPORTE_EVENTOS_ERP.md#emisión-con-el-outbox-existente)
4. Verificar las migraciones 11 y 12 en el entorno de integración autorizado y pasar las pruebas con PostgreSQL 17 en Docker. Conciliar los reembolsos históricos que carezcan de un cobro vinculado antes de abrir nuevas reservas o aprobar egresos. Las reversas preservan el historial.

## Resumen para una futura Pull Request

**Título sugerido** · US13 · Recepción de eventos ERP, Inbox transaccional y verificación local.

- Incorpora contrato versionado, ADR, receptor HTTP y distribución para cobros, facturas, solicitudes de pago y reembolsos. Conserva las rutas históricas y el Outbox.
- Agrega las migraciones 11 y 12 con reversas protegidas. Documenta la idempotencia entre rutas, la reserva de saldo para reembolsos, el rollback y el bloqueo productivo.

La rama está preparada para revisión técnica de una futura PR. Mantener **US13 parcialmente integrada** hasta cerrar las dependencias productivas y los criterios de SCRUM-67 pendientes.
