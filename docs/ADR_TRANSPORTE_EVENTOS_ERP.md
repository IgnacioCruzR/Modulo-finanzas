# ADR · Transporte de eventos ERP

**Decisión técnica propuesta para Finanzas · 8 de diciembre de 2026.** Adopción externa pendiente.

SCRUM-72 entrega la decisión documentada. La implementación y la habilitación del receptor común corresponden a trabajo posterior. [SCRUM-72](https://finanzaslego.atlassian.net/browse/SCRUM-72) · [Contrato de eventos ERP (SCRUM-71)](CONTRATO_EVENTOS_ERP.md)

El receptor común ya está implementado en local. Para la idempotencia compartida, el endpoint de consulta confirmado y las dependencias vigentes de Postventa, consultar su contrato. [Contrato de Postventa](CONTRATO_INTEGRACION_POSTVENTA.md)

## Infraestructura al redactar el ADR

| Superficie | Implementado en la rama `eventos` |
|---|---|
| E-Commerce → Finanzas | `POST /api/finanzas/integracion/ecommerce/cobros` recibe el sobre `ecommerce/cobro.confirmado/1`. Valida el DTO, deduplica por `datos.id_pago` y guarda `id_evento` para correlación. Los GET de consulta por `id_pago` y de bandeja son independientes. [Controlador](../back/Finanzas/v2/ecommerce/integracion-ecommerce.controller.ts) · [Servicio](../back/Finanzas/v2/ecommerce/integracion-ecommerce.service.ts) |
| Compras → Finanzas | `POST /api/finanzas/integracion/compras/facturas-validadas` y `POST /api/finanzas/integracion/compras/solicitudes-pago` reciben cuerpos planos. Deduplican por `id_factura_compras` y `referencia_externa` en `compras`, respectivamente. Los sobres de SCRUM-71 son propuestas. [Controlador](../back/Finanzas/v2/compras/integracion-compras.controller.ts) · [Servicio](../back/Finanzas/v2/compras/integracion-compras.service.ts) |
| Postventa → Finanzas | `POST /api/finanzas/operaciones` permite crear una operación con `id_reembolso`. El servicio valida la referencia al crear y al aprobar. La ruta general carece de idempotencia por `id_reembolso` y de recepción del sobre `postventa/reembolso.solicitado/1`. [Controlador](../back/Finanzas/v2/finanzas-v2.controller.ts) · [Servicio](../back/Finanzas/v2/finanzas-v2.service.ts) |
| Finanzas → módulos | PostgreSQL registra las notificaciones en `evento_outbox` dentro de la transacción de la operación. El publicador HTTP push es opcional. La API ofrece pull paginado por destinatario usando el mismo sobre. La migración 10 amplía las salidas de cobro con `datos.cobro`. [Outbox](../back/Finanzas/v2/outbox/outbox.service.ts) · [Migración 08](../database/local/sql/08_integracion_compras.sql) · [Migración 10](../database/local/sql/10_notificaciones_cobro.sql) |
| Validación de referencias | El adaptador `http-bridge` hace un GET síncrono con timeout para consultar venta, OC, reembolso o usuario. Espera `200 application/json` con `id` como cadena y `habilitada` booleana. Envía `Accept: application/json` y carece de credenciales salientes propias. Cada módulo requiere una configuración explícita. Los fixtures se restringen al entorno local. [Adaptadores](../back/Finanzas/v2/integraciones/adaptadores.ts) · [Puente HTTP](../back/Finanzas/v2/integraciones/puente-http.ts) |
| Autenticación | Al redactar este ADR, los controladores de integración y pull usaban `MockAdminGuard`. La rama de US10 contenía JWT y roles de usuario. Tras integrar `main`, el receptor exige JWT de administrador y entorno local. La identidad de servicio sigue pendiente. [Seguridad vigente](../back/Finanzas/v2/README.md#seguridad-y-dependencias) · [SCRUM-43](https://finanzaslego.atlassian.net/browse/SCRUM-43) |

El catálogo identifica los contratos por (`fuente`, `tipo`, `version`). Hay un receptor HTTP específico para un sobre entrante y existen tres tipos de notificación emitidos por Finanzas. La presencia de un evento en el catálogo describe su contrato. La disponibilidad depende de la ruta y del soporte del módulo. [Catálogo TypeScript](../back/Finanzas/v2/contratos/eventos-erp.catalogo.ts)

## Alternativas evaluadas

| Alternativa | Ventajas | Coste y límites |
|---|---|---|
| HTTP REST con eventos JSON, usando llamadas directas en ambos sentidos | Encaja con las integraciones existentes y ofrece una respuesta inmediata al emisor. Requiere poca infraestructura. | Para emitir resultados fiables, una llamada directa necesita resolver la pérdida del aviso entre el commit financiero y la entrega. También necesita seguimiento, reintentos y reconciliación. |
| HTTP REST para recibir y Outbox transaccional para emitir | Conserva los endpoints actuales y el contrato JSON. El cambio financiero y la notificación confirman juntos. El Outbox registra intentos y separa la disponibilidad de cada consumidor de la operación financiera. Admite push y pull usando PostgreSQL y HTTP existentes. | La entrada síncrona depende de los validadores externos. La salida eventual requiere consumidores idempotentes, coordinación de credenciales y tratamiento del desorden y de los límites de replay. |
| Broker de mensajes | Facilita desacoplar productores y consumidores, absorber ráfagas y distribuir eventos a más consumidores. Replay y garantías de orden dependen del producto y su configuración. | Requiere operación, observabilidad, permisos y conectividad adicionales. La publicación fiable desde la transacción financiera seguiría necesitando un puente, y los consumidores aún deben deduplicar. |

## Decisión técnica para Finanzas

Usar **HTTP REST con `EventoErp` para la recepción propuesta** y **reutilizar el Outbox transaccional para toda salida que ya emite Finanzas**. El receptor seleccionará el validador y el caso de uso por (`fuente`, `tipo`, `version`). Las reglas de negocio, la autorización financiera y la creación de notificaciones seguirán en los servicios y transacciones correspondientes. Las consultas externas de referencia seguirán utilizando sus adaptadores.

El diseño conserva las claves de negocio y los códigos HTTP de las rutas vigentes, mantiene separados el intento de entrega y el resultado financiero, y permite rastrear cada evento desde el emisor hasta el registro y la notificación de Finanzas. El fallo de un webhook queda registrado para reintento sin revertir una operación ya confirmada. Las diferencias de autenticación entre entrada, pull y push se resuelven con el contrato de seguridad del ERP. La recepción común y la habilitación productiva quedan pendientes.

Mantener el sobre y los casos de uso independientes del transporte permite reconsiderar un broker si se observan requisitos de volumen, latencia, distribución o replay que HTTP y Outbox no cubren. Esa evaluación conservaría las reglas de idempotencia y trazabilidad.

## Propuesta de recepción común

- **Ruta.** `POST /api/finanzas/integracion/eventos`. Recibe un evento por solicitud en JSON UTF-8, con `Content-Type: application/json`. Las respuestas con cuerpo usan JSON. El tamaño máximo de la solicitud y las cuotas se acuerdan antes de producción.
- **Identidad.** El servicio se autentica por HTTPS según SCRUM-43. Finanzas obtiene el principal de la credencial verificada, lo asocia a las fuentes que puede representar y comprueba sus permisos para publicar ese tipo y versión. `fuente` declara el módulo y debe coincidir con esa autorización. Si el proveedor central acuerda JWT, se validarán firma, emisor, audiencia, vigencia y permisos según su contrato. [SCRUM-43](https://finanzaslego.atlassian.net/browse/SCRUM-43)
- **Validación.** Comprobar el sobre (`id_evento` UUID, `fecha` ISO 8601 con zona, `version` entera positiva y `datos` objeto). Resolver la combinación exacta de entrada y verificar que está habilitada. Aplicar la validación del cuerpo específico y las reglas del caso de uso. Una versión desconocida o una combinación aún sin soporte queda sin procesar. Los cuatro tipos de entrada y sus ejemplos están definidos en SCRUM-71. [Catálogo y ejemplos](CONTRATO_EVENTOS_ERP.md#catálogo)
- **Confirmación.** Responder después de confirmar el efecto de negocio y su registro idempotente. `201` indica registro nuevo, que puede quedar pendiente de autorización financiera. `200` devuelve el resultado vigente del registro existente ante un reenvío equivalente. El cuerpo incluirá `id_evento` y el resultado del caso de uso.

### Respuestas y política de reintentos del emisor

| HTTP o fallo | Significado en la ruta propuesta | Acción del emisor |
|---|---|---|
| `200`, `201` | Registro ya existente equivalente o registro nuevo confirmado, respectivamente. | Guardar la correlación y finalizar el envío. |
| `400`, `413`, `415` | JSON, sobre, combinación o datos inválidos o no soportados, cuerpo demasiado grande o medio incompatible, según el código. | Detener el reintento automático. Corregir el envío o coordinar la versión. |
| `401`, `403` | Credencial ausente o inválida, o bien emisor autenticado sin permiso para la fuente o combinación. | Corregir credenciales o permisos antes de reanudar. |
| `404`, `409` | Ruta o referencia no encontrada, UUID reutilizado con contenido incompatible o conflicto de negocio, según el código. | Conciliar la referencia o el conflicto antes de reanudar. |
| `408`, `429`, `500`, `502`, `503`, `504`, timeout o fallo de red | La entrega no se confirmó o el resultado es incierto. Un `503` puede indicar una dependencia temporalmente caída o una integración aún sin configurar. | Reintentar fallos transitorios dentro del límite acordado. Una configuración ausente requiere intervención antes de reanudar. |

Las respuestas de error de la aplicación incluirán `statusCode`, un `codigo` estable y `message`. El emisor decide con el código y el estado HTTP. Ante un fallo transitorio, conserva la solicitud original, incluido el UUID, y aplica espera exponencial con dispersión aleatoria, tope y número máximo de intentos. Respeta `Retry-After` cuando se informa. Las redirecciones y los demás `4xx` requieren revisión antes de volver a enviar. Al agotar los intentos, conserva el evento para conciliación o reenvío operativo. Finanzas y el módulo emisor acordarán timeouts, límites y ventana de recuperación. [Semántica HTTP y `Retry-After`](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3) · [HTTP `429`](https://www.rfc-editor.org/rfc/rfc6585.html#section-4)

### Duplicados, trazabilidad y compatibilidad

- **Identidad técnica.** La futura recepción deduplicará por (`fuente`, `id_evento`). Un reenvío equivalente devuelve `200`. Reutilizar el UUID con otro tipo, versión o contenido devuelve `409`. El control persistente debe cubrir solicitudes concurrentes y el reenvío después de un commit cuya respuesta HTTP se perdió.
- **Identidad de negocio.** Las claves de E-Commerce y Compras siguen vigentes aunque cambie el UUID o se migre de ruta. El receptor delegará en los casos existentes para conservar un solo efecto financiero. Postventa debe acordar la idempotencia por `id_reembolso` y garantizarla antes de habilitar esa entrada. Durante la migración se debe evitar ingresar la misma solicitud de reembolso por el endpoint genérico y por el nuevo canal.
- **Coexistencia.** Las rutas actuales conservan su URL, estructura JSON, códigos y consultas. Los clientes de Compras continúan enviando el cuerpo plano a su ruta vigente. E-Commerce puede seguir enviando su sobre v1 a la ruta de cobros. La migración a la ruta común será por módulo y combinación habilitada, con pruebas de reenvío cruzado antes del cambio.
- **Registro de auditoría.** Correlacionar el principal autenticado, `id_evento`, la combinación del catálogo, la referencia de negocio, el resultado HTTP y el ID financiero cuando exista. Conservar por separado la identidad del autorizador financiero. Los registros excluyen credenciales y cuerpos completos. `ECOMMERCE_AUTORIZADOR_ID` identifica al autorizador de sistema de las tarjetas y se resuelve en Finanzas. [Contrato de cobro](CONTRATO_INTEGRACION_ECOMMERCE.md#3-procesamiento-estados-y-resultado)

## Emisión con el Outbox existente

**Push.** Con `OUTBOX_PUBLICADOR_ENABLED=true` y una URL válida en `OUTBOX_COMPRAS_URL`, `OUTBOX_VENTAS_URL` o `OUTBOX_POSTVENTA_URL`, Finanzas envía un `POST` JSON con `Idempotency-Key` igual a `id_evento` y `X-Finanzas-Evento` igual al tipo. `X-Finanzas-Firma` es HMAC-SHA256 del cuerpo exacto con `OUTBOX_SECRETO`. Fuera del entorno local el publicador exige ese secreto para arrancar. El receptor debe comprobar la firma y confirmar con `2xx` tras registrar el evento de forma durable. [Publicador](../back/Finanzas/v2/outbox/outbox.service.ts) · [Firma y clasificación HTTP](../back/Finanzas/v2/outbox/notificacion.ts)

El publicador actual reintenta fallos de red, timeout, `408`, `429` y `5xx` con espera exponencial hasta `OUTBOX_MAX_INTENTOS`, con tope de espera de una hora. Los demás `4xx` se marcan como definitivos. El código usa su propio calendario, sin leer `Retry-After`. `GET /api/finanzas/eventos/resumen` devuelve conteos por destinatario y estado. Un evento fallido identificado por UUID se puede reencolar con `POST /api/finanzas/eventos/:idEvento/reintentar`. Ambas rutas son de operación interna en la propuesta de permisos. El receptor tolerará entrega al menos una vez y fuera de orden por reintentos. [Configuración y reintentos](CONTRATO_INTEGRACION_COMPRAS.md#4-formato-de-notificación)

**Pull.** `GET /api/finanzas/eventos?destinatario=<modulo>&desde_secuencia=<cursor>&limite=<n>` devuelve `eventos` y `ultima_secuencia`. La lectura está separada del publicador push y consulta los eventos persistidos por destinatario, independientemente del estado del push. El consumidor guarda el cursor por destinatario después de aplicar la página y conserva el anterior cuando `ultima_secuencia` es `null`. Los eventos llegan ordenados por `secuencia` dentro de la consulta. El consumidor deduplica por `id_evento` tanto en pull como en push y conserva los estados financieros finales ante avisos pendientes tardíos. [Consulta y DTO del cursor](../back/Finanzas/v2/outbox/outbox.service.ts#L75) · [Filtros](../back/Finanzas/v2/compras/compras.dto.ts#L59)

**Límite de replay.** Con `secuencia` asignada por una identidad de PostgreSQL y lectura por `secuencia > cursor`, una transacción que confirme tarde podría dejar visible una fila menor que un cursor ya avanzado. Es un riesgo inferido de la asignación y la consulta actuales. Antes de adoptar pull como única vía para eventos críticos, verificar ese caso con concurrencia y acordar reconciliación o una garantía de lectura apropiada, además de retención y recuperación. [Tabla Outbox](../database/local/sql/08_integracion_compras.sql#L154) · [Secuencias de PostgreSQL](https://www.postgresql.org/docs/17/functions-sequence.html)

## Responsabilidades y condiciones de habilitación

| Responsable | Decisión interna o acuerdo requerido |
|---|---|
| Finanzas | Mantener catálogo, validadores, controles de idempotencia, auditoría y Outbox. Aplicar permisos por principal y evento en recepción, por destinatario en pull y por rol operativo para resumen y reencolado. Coordinar junto a los consumidores pruebas de errores y recuperación. |
| RRHH y responsables de SCRUM-43 | Acordar proveedor y tipo de credencial de servicio, fuentes y permisos por principal, rotación y revocación. Separar el permiso de enviar eventos del permiso de autorizar operaciones financieras. SCRUM-43 figura en curso y exige autenticar a los servicios externos. [SCRUM-43](https://finanzaslego.atlassian.net/browse/SCRUM-43) |
| E-Commerce y Ventas | Acordar emisor, validación externa de `id_venta`, vínculo con `id_pedido`, estado habilitado para cobro y disponibilidad del endpoint de referencia. Confirmar modo de consumo y, si se elige push, URL del webhook. [Acuerdos de E-Commerce](CONTRATO_INTEGRACION_ECOMMERCE.md#8-puntos-abiertos-con-e-commerce) |
| Compras | Acordar la adopción de los sobres, la validación y autenticación para la consulta de OC, y el consumo push o pull. [Acuerdos de Compras](CONTRATO_INTEGRACION_COMPRAS.md#7-puntos-abiertos-con-compras) |
| Postventa | Acordar el evento, la deduplicación por `id_reembolso`, la consulta por ese ID y qué estados habilitan un egreso. Confirmar el modo de consumo. [Contrato propuesto](CONTRATO_EVENTOS_ERP.md#postventa-y-finanzas) |
| Módulos emisores y consumidores | Conservar identificadores en reenvíos, validar contratos al consumir, guardar cursores o confirmar tras persistir, y acordar timeouts, reintentos, retención y recuperación. Para push, habilitar HTTPS, verificar firma y acordar custodia y rotación del secreto. |

Para habilitar recepción productiva deben estar operativos el receptor y el control central de identidad de SCRUM-43, con HTTPS, permisos por emisor, trazabilidad y las validaciones externas acordadas para cada evento. También deben pasar pruebas de acceso sin credencial, permisos insuficientes, suplantación de `fuente`, duplicados concurrentes, timeout y reenvío tras un commit. La habilitación actual del receptor y los fixtures quedan reservados a pruebas locales. La conectividad entre módulos se establece por API y cada módulo conserva el acceso a su propia persistencia.

Para habilitar consumo productivo, el pull debe impedir que un principal consulte eventos de otro destinatario. El push debe usar destinos HTTPS acordados y secretos custodiados fuera del repositorio. La configuración actual usa un solo `OUTBOX_SECRETO` para todos los webhooks habilitados. El aislamiento y la rotación entre destinatarios requieren acuerdo y validación antes de un despliegue que dependa de esa separación. La firma HMAC actual protege el cuerpo enviado por push. La autenticación de ingreso, de pull y de las consultas de referencia se rige por el contrato de seguridad del ERP.

**Preparación de SCRUM-72.** La decisión documentada está disponible para revisión y cierre técnico del entregable. La aprobación de los equipos externos, la implementación de la recepción común y la habilitación productiva permanecen pendientes.
