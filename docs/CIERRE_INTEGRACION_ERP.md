# Validación final de Finanzas · US16 / SCRUM-89 y SCRUM-90

Validación del **10 de diciembre de 2026**. Estado general: **BLOQUEADO**. No se declara aprobado el intercambio completo del ERP: faltan los flujos reales de E-Commerce y Postventa.

## Resultado ejecutivo

Se verificó `origin/main` mediante fetch con TLS y certificados de Windows: coincide con el commit local `d45c931`. No se hizo merge, push ni cambios en Jira.

En Docker local, los backends reales de Compras, RRHH y CRM intercambiaron datos con Finanzas. Se comprobaron empleados y JWT persistidos en RRHH, permisos, importaciones concurrentes, pago completo, rechazo, notificaciones administrativas y recuperación de entregas. Hubo **17 comprobaciones aprobadas y 2 flujos bloqueados**, sin fallos pendientes del runner final. Postventa respondió `401` a los contratos HTTP utilizados por Finanzas. E-Commerce todavía no implementa la emisión financiera requerida.

La caja pasó de **$10.000.000 a $9.031.000**, con dos egresos ($119.000 y $850.000), seis operaciones y cuatro autorizaciones. No hubo movimientos duplicados ni asociados a operaciones pendientes o rechazadas. El dashboard coincidió con PostgreSQL.

Las bases eran temporales y los datos identificables como QA. No se usó Neon, no se modificaron otros repositorios ni se borraron volúmenes existentes. No se valida aquí la navegación del portal ni el despliegue central completo.

## Versiones exactas

| Módulo | Commit utilizado | Participación en esta sesión |
| --- | --- | --- |
| Finanzas | `d45c931764782bf64aa21366be570af920715d45` | API real; única incorporación local: runner, datos QA y documentación de validación. Sin cambios funcionales. |
| Compras | `57bef910eddc679e3aa6dea47730c2c78944644d` | Backend real, OC artificiales en su esquema local. |
| RRHH | `4bd1ff03329f62a4f1fc72ed54afbad8a8b6a42e` | Backend real, cuentas de empleado en BD, liquidaciones y receptor real de resultados. |
| CRM | `25581c970e0c18846327beeb2a20235e57e516c5` | Backend y publicador HTTP reales; creación del seguimiento mediante su API. |
| Postventa | `c7af1685f39a3a1c4b481631a82cd1e9a2f7f181` | Backend real para diagnóstico de autenticación. Sin migración funcional completa ni ejecución de reembolsos. |
| E-Commerce | `7ac4ceb3b964f9f5b2c7892de528bb132f04c206` | Código compilado/preparado e inspección del contrato pendiente. No se levantó un flujo de cobro bancario ni se usó un emisor simulado. |

Las copias de los otros módulos excluyen todos sus `.env`, Git y dependencias locales. Los cambios de prueba aún no tienen commit propio; la versión funcional validada de Finanzas es la indicada arriba.

## Configuración utilizada, sin secretos

| Aspecto | Configuración |
| --- | --- |
| Aislamiento | Red Docker interna `us16-<id>`, sin puertos publicados ni salida a Internet. PostgreSQL 17 nuevo con almacenamiento temporal. |
| Base financiera y RRHH/CRM | `DB_HOST=db`, base `erp_local`. Cada módulo conserva su esquema. Compras usa `compras_qa`; Postventa `postventa_qa`. No se montan conexiones compartidas. |
| Finanzas | `APP_ENV=production`, `INTEGRATION_MODE=http`, `MOCK_AUTH_ENABLED=false`, SSL desactivado únicamente para este PostgreSQL local. |
| Referencias y autenticación | `RRHH_API_URL=http://rrhh:3000`; consulta de OC en `http://compras:3000`; roles verificados por RRHH real. Adaptadores de referencia sin contrato quedan pendientes, nunca en modo fixture. |
| Compras | `AUTH_MODE=jwt`, `FUENTE_EMPLEADOS=rrhh`, sincronizador de recepciones apagado. `COMPRAS_REST_ENABLED=true`, selección explícita `201,202,203`; sincronización automática apagada. |
| CRM | `AUTH_ENABLED=true`, `RRHH_AUTH_URL=http://rrhh:3000`, `CLIENTE_MAESTRO_MODE=db`, `EMPLEADO_MAESTRO_MODE=http`, `EVENT_DELIVERY_MODE=http`. Destino: receptor real de Finanzas. |
| Claves | Valores de QA generados por ejecución. Independientes para CRM, E-Commerce, Postventa, lectura de resultados de Compras, consulta a Compras y servicio RRHH. No se usan las claves privadas del grupo. |
| Outbox | Apagado al iniciar. Solo después de verificar esquema y destinos se habilita RRHH. El destino Postventa se retira antes de activar el publicador porque su contrato no es compatible. |
| Fallos de comunicación | Intermediario HTTP de QA entre el cliente de liquidaciones y RRHH. Todo resultado exitoso procede del backend real. Pierde una respuesta después de persistir y devuelve `503` temporalmente para la liquidación 506. No genera datos ni respuestas exitosas ficticias. |
| Runtime | Node 22 en Finanzas, RRHH, Compras y CRM; Node 24 en Postventa. El Dockerfile propio de CRM sigue usando Node 20: esta sesión no certifica ese runtime. |
| Puertos del despliegue habitual | Finanzas API **3002**, frontend central **8083**; Compras API **3007**, RRHH API **3001**. En este laboratorio se usa DNS Docker y puerto interno 3000, sin ocupar esos puertos del host. |

Se ejecutaron, con `ON_ERROR_STOP=1`, las migraciones financieras **01, 02, 04, 06 y 08–17**. No se cargó el seeder general 07. Se verificaron Inbox/idempotencia, remuneraciones, CRM, OC importadas y las columnas `reserva_token` / `reserva_vence_en` de la 17. Esta evidencia no afirma que Neon tenga esas migraciones.

Los SQL de QA son antecedentes artificiales en las bases nuevas, no adaptadores simulados: empleados 42/43/50, contrato 75, liquidaciones 501/505/506 y OC 201/202/203. Se reutiliza el conjunto local de OC del runner de Compras para comprobar también la exclusión de históricos. Las dependencias mínimas de Inventario/Logística en esa base son datos auxiliares; **no se certifican sus módulos**. La interacción previa del CRM se carga como antecedente QA; el seguimiento lo crea y publica su API real.

## Matriz completa y evidencias

Evidencia versionable, sin credenciales: [respuestas HTTP, verificaciones, commits y trazas de reintento](evidencias/US16_2026-12-10.json). Los identificadores de esta tabla corresponden a `resultado.pruebas`; las respuestas están en `resultado.http`.

La ejecución final conserva además sus logs locales en [artifacts/us16-e90612b1](../artifacts/us16-e90612b1/). Es una carpeta ignorada por Git; para compartir evidencias, usar el JSON versionable o adjuntar únicamente los logs públicos indicados. **No adjuntar archivos `.private.env`**, que contienen las credenciales temporales.

| ID / ámbito | Resultado esperado | Resultado obtenido | Estado / evidencia |
| --- | --- | --- | --- |
| PRE-01 · Preparación | Migraciones hasta 17, HTTP real, mocks apagados, Outbox inicialmente detenido. | Salud `ok`, integración `http`, autenticación `jwt`, idempotencia persistente, Outbox deshabilitado. Objetos y columnas presentes. Caja inicial $10.000.000, sin operaciones ni movimientos. | **APROBADO** · PRE-01 y `http-inicial.log`. |
| AUT-01 · JWT | Admitir empleados de RRHH y rechazar sesión ausente/inválida. | Login de empleados con `source=db`; jefatura y analista consultan. Sin JWT o con JWT inválido: `401`. | **APROBADO** · AUT-01. Los JWT no se guardan en la evidencia. |
| COM-01 · Importación | OC COMPLETADA/habilitada produce una sola obligación, incluso concurrentemente. | Cuatro solicitudes: un `201` y tres `200`, misma operación 1, una CxP para OC 201, caja intacta. | **APROBADO** · COM-01. |
| AUT-02 · Decisiones | Analista y claves de servicio no pueden aprobar ni alterar caja. | Analista: `403`; cuatro claves de servicio: `401`. Saldo, operaciones, autorizaciones y movimientos iguales antes/después. | **APROBADO** · AUT-02. |
| COM-02 · Pago y resultado | Pago íntegro, una autorización/movimiento y resultado consultable por clave exclusiva. | Egreso $119.000, autorizador empleado 42. GET por clave de lectura: `200`, CxP pagada y saldo pendiente 0; clave CRM: `403`; segunda decisión: `409`, sin duplicado. | **APROBADO** · COM-02. Consulta técnica mediante cliente de QA; no se afirma que la interfaz de Compras consuma el resultado. |
| COM-03 · Rechazo/cancelación | Rechazo conserva deuda; OC cancelada no puede ejecutarse. | OC 202 rechazada conserva deuda pendiente de $238.000. Se cancela exclusivamente la OC artificial 203 en su BD de QA; la API real la devuelve cancelada y Finanzas impide el pago con `409`. Caja y movimientos intactos. | **APROBADO** · COM-03. No se altera ninguna OC real. |
| RRH-01 · Origen | Consultar/importar nómina aprobada; reenvío no duplica ni paga. | Liquidaciones consultadas en RRHH real; 501 importada y recuperada por el mismo ID. 506 queda pendiente para la prueba de recuperación. Caja intacta, sin callbacks mientras Outbox está apagado. | **APROBADO** · RRH-01. |
| RRH-02 · Autorización | Jefatura habilitada ejecuta un egreso; rechazo no modifica caja. | Liquidación 501: operación 4, movimiento 2, egreso $850.000 y autorizador 42. Liquidación 505 rechazada, sin egreso. | **APROBADO** · RRH-02. |
| CRM-01 · Emisión/lectura | CRM emite `seguimiento.creado`; Finanzas persiste, permite leer y deduplica sin flujo financiero. | Login nativo del CRM mediante RRHH; POST de seguimiento `201`; publicador HTTP real entregó a Finanzas. Reenvío del sobre original: `200`, una notificación; lectura persistida por empleado 42. Caja y conteos financieros intactos. | **APROBADO** · CRM-01; log del contenedor CRM y respuestas en JSON. |
| AUT-03 · Aislamiento | Claves inválidas y suplantaciones de módulo/canal no producen efectos. | Clave inválida: `401`; clave E-Commerce contra receptor CRM: `403`; clave E-Commerce intentando evento de Postventa: `403`. Estado financiero intacto. | **APROBADO** · AUT-03. |
| POS-01 · Diagnóstico negativo | Registrar el rechazo real del contrato incompatible sin ejecutar un reembolso. | GET sin cookie: `401`. Callback con HMAC generado por el código real de Finanzas e Idempotency-Key: `401`, porque Postventa exige otra cabecera. | **APROBADO solo el diagnóstico** · POS-01. No acredita integración funcional de Postventa. |
| POS-FLUJO · Reembolso | Solicitud válida ligada a pago, límite disponible, autorización, egreso y recepción deduplicada. | No se continúa tras fallar consulta/autenticación; tampoco existe aún un origen financiero compatible para este flujo conjunto. No se inventa una referencia ni se paga un reembolso. | **BLOQUEADO** · POS-FLUJO; detalle contractual abajo. Todos esos pasos funcionales permanecen sin aprobar. |
| ECO-FLUJO · Cobro | Emisión real, relación pedido/venta/pago, tarjeta/transferencia, ingreso, reenvío y resultado disponible al módulo. | No se encontró emisor financiero en el backend descargado ni validación de venta compatible configurada. No se introduce un emisor simulado ni un cobro externo para completar el caso. | **BLOQUEADO** · ECO-FLUJO. Todos esos pasos reales permanecen sin aprobar. |
| RRH-03 · Entrega | RRHH conserva la autorización/rechazo y su correlación financiera. | 501 autorizada: operación 4, monto $850.000 y movimiento 2. 505 rechazada con motivo persistido, sin monto ni movimiento. | **APROBADO** · RRH-03 y `http-entrega.log`. |
| RRH-04 · Respuesta perdida | Reintentar con UUID/Idempotency-Key estables sin duplicar receptor ni caja. | RRHH persistió la autorización, se perdió su primera respuesta y Outbox repitió el envío. Dos entregas con UUID `b2283963-e5b3-4ae0-a545-39e069ee4f87` y la misma cabecera; sigue habiendo cuatro recepciones distintas en ese instante y dos movimientos totales. | **APROBADO** · RRH-04 y `transporte.json`. No se reabre ningún evento publicado. |
| TRA-00 · Interrupción | Mantener una entrega pendiente mientras el receptor está detenido. | Liquidación 506 conserva el evento pendiente `e29b0b2f-f2ad-4873-9942-866e9eb71ace`, sin tocar operaciones/movimientos ni reescribir eventos publicados. | **APROBADO** · TRA-00 y `http-cola.log`. |
| OUT-REINICIO · Recuperación | Reiniciar Finanzas/RRHH y publicar la entrega pendiente sin duplicados. | El mismo UUID pasa a publicado; RRHH registra una única recepción adicional para 506 pendiente. | **APROBADO** · OUT-REINICIO y `http-reinicio.log`. |
| TRA-01 · Persistencia | Reinicio conserva resultados y reimportaciones recuperan los mismos IDs. | 501 y OC 201 conservan sus operaciones ejecutadas; notificación CRM permanece. Mismos saldos y conteos que antes del reinicio. | **APROBADO** · TRA-01. |
| TRA-02 · Conciliación | Ausencia de duplicados/no autorizados; dashboard coincide con movimientos efectivos. | Cero operaciones con múltiples autorizaciones o movimientos; cero movimientos sobre estados no ejecutados. Ingresos $0, egresos $969.000, caja $9.031.000 tanto en API como dashboard. Dos pendientes y dos rechazadas excluidos del flujo efectivo. | **APROBADO** · TRA-02. |

### Controles locales complementarios, sin elevarlos a integración real

Sobre el mismo commit funcional ya se habían ejecutado las suites de la revisión previa del 10 de diciembre; no se repitieron sin necesidad. Sus emisores/receptores simulados **no aprueban** POS-FLUJO ni ECO-FLUJO.

| Control | Evidencia disponible | Estado y alcance |
| --- | --- | --- |
| Atomicidad decisión/evento y rollback ante fallo | [Suite del modelo, incluido Outbox](../artifacts/revision-repos-20261210/finanzas-modelo.log) · [prueba existente](../back/tests/outbox.integration.cjs) | **APROBADO local**: decisión y evento se revierten juntos. |
| Reservas vencidas, bloqueo de fila y publicadores concurrentes | Mismo log; casos de `outbox.integration.cjs`. | **APROBADO local**: token vencido o reemplazado no puede confirmar; otro proceso recupera una reserva expirada. No se afirma que el receptor de Postventa esté validado. |
| Contratos de entrada/salida y permisos de recepción | [55 pruebas de contratos](../artifacts/revision-repos-20261210/finanzas-contratos.log) | **APROBADO local**, 55/55. |
| Compras REST: invariantes, cambio de contenido, fallos y reinicio | [Suite REST](../artifacts/revision-repos-20261210/finanzas-compras-rest.log) | **APROBADO local** con proveedor simulado. La evidencia real de esta sesión es COM-01/02/03. |
| Suites propias de los otros módulos | [Revisión anterior](../artifacts/revision-repos-20261210/resumen.json) | Compras 217, CRM 85, Postventa 355 backend + 107 frontend aprobadas. E-Commerce tenía 2 fallos backend y 4 frontend. Esa revisión no certifica el intercambio conjunto. |

## Incidencias y dependencias

1. **Postventa: autenticación incompatible.** Su GET requiere cookie `postventa_session`; el puente HTTP de Finanzas consulta sin cookie. El callback de Postventa verifica `X-Finance-Callback-Token`, mientras Outbox envía `X-Finanzas-Firma`. Se observaron ambos `401`. Acordar un contrato de autenticación de servicio y actualizar ambos lados de forma coordinada. No enviar cookies de un usuario como solución implícita.
2. **Postventa: datos de validación diferentes.** Su `RefundDetail` entrega IDs numéricos, importe como cadena y estado propio; no incluye `habilitada`, `id_pago` ni `moneda`. Finanzas exige esos campos, IDs en cadena e importe entero, y necesita distinguir aprobación interna del caso de autorización financiera. Acordar formato, correlación con el cobro original y estados antes de pagar o probar deduplicación real. Ver [lector del módulo](../../postventa/backend/src/refunds/refund-reader.ts), [guard del callback](../../postventa/backend/src/refunds/finance-callback.guard.ts) y [puente de Finanzas](../back/Finanzas/v2/integraciones/puente-reembolso.ts).
3. **E-Commerce: emisor y validación pendientes.** En el backend descargado no aparece la emisión de `cobro.confirmado` hacia Finanzas. Sigue por acordar la validación de venta/pedido/pago y la autenticación de consulta o entrega del resultado. El GET financiero existente no demuestra que E-Commerce lo consuma. Coordinar el contrato y ejecutar luego tarjeta, transferencia y reintentos con el módulo real. No se realizaron transacciones bancarias externas.
4. **Compras: consumo en su aplicación.** La consulta financiera por API Key funciona técnicamente. No se encontró aún un consumidor de ese resultado en el código descargado de Compras; la pantalla o lectura desde su aplicación queda a su equipo. No bloquea el pago local ni el endpoint consultable comprobados aquí.
5. **Entorno central y portal.** El laboratorio no certifica el portal completo, sus URLs de navegación, los módulos ausentes ni los despliegues compartidos. Algunas referencias históricas aún mencionan RRHH 3002, el flujo de facturas de Compras o migración REST 15; para esta sesión se usaron los puertos y el flujo REST/migración 16 indicados arriba. No aplicar instrucciones históricas a la base compartida.
6. **Runner histórico RRHH.** `Test-Rrhh.ps1` y `Test-RrhhDockerLocal.ps1` todavía referencian `08_liquidacion_evento_financiero.sql`; la versión actual de RRHH usa `09_liquidacion_evento_financiero.sql`. El nuevo runner usa el archivo vigente. Propuesta: actualizar los runners históricos al preparar su próxima ejecución; no se modificó RRHH para imitar el nombre antiguo.
7. **Ajustes del runner durante esta validación.** Se corrigieron el search_path requerido por los SQL de Compras y el nombre de columna `tipo_evento`. Un intento inicial de reenviar un evento ya publicado fue rechazado por el trigger: `Un evento publicado no vuelve a enviarse`. Se respetó esa protección y se sustituyó la técnica por pérdida de respuesta en transporte contra RRHH real. Los intentos de preparación quedan en `artifacts/validacion-us16/ejecucion*.log`; la ejecución concluyente es `us16-e90612b1`. No se alteraron triggers ni código funcional para lograr resultados verdes.

## Procedimiento reproducible

1. Situar estos seis repositorios en el mismo directorio padre, comprobar sus commits y tener Docker Desktop iniciado. El runner lee copias del código; no sincroniza ni modifica otros módulos. Si se desea otra ubicación, usar `-DirectorioModulos`.
2. Desde Finanzas, comprobar el estado de Git y sincronizar la referencia remota sin merge. El 10/12 se utilizó el almacén TLS de Windows porque el backend OpenSSL no reconocía la CA local:

   ```powershell
   git status --short --branch
   git -c http.sslBackend=schannel fetch origin main
   git rev-list --left-right --count HEAD...origin/main
   ```

   Para esta evidencia el resultado fue `0 0`. Si difiere, revisar los commits antes de ejecutar; no hacer merge automáticamente ni comparar resultados de versiones distintas como si fueran equivalentes.

3. Ejecutar el laboratorio desde la raíz, sin copiar ningún `.env` real:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test-CierreErp.ps1
   # Ubicación alternativa de los repositorios:
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test-CierreErp.ps1 -DirectorioModulos D:\ERP
   ```

   El runner reutiliza las migraciones y Dockerfiles de QA existentes, construye copias de los backends, crea su red y PostgreSQL temporal, ejecuta los casos y detiene exclusivamente sus contenedores al terminar. No elimina volúmenes existentes. Necesita `.npm-ca.local` para el secreto de CA utilizado por los builds de este equipo; no debe guardarse en Git ni sustituirse por desactivar TLS.

4. Revisar `artifacts/us16-<id>/resultados.json`, `commits.json`, `transporte.json`, `http-inicial.log`, `http-entrega.log`, `http-cola.log`, `http-reinicio.log` y los logs de los servicios. Los UUID y IDs pueden cambiar entre ejecuciones. Una salida de proceso sin error indica que terminó el laboratorio, **no que todos los flujos estén aprobados**: también se deben revisar los casos `BLOQUEADO`.
5. Compartir solo la evidencia sin credenciales. La copia versionable de esta ejecución está en [US16_2026-12-10.json](evidencias/US16_2026-12-10.json); los `.private.env` locales no forman parte del entregable.
6. Para continuar, acordar los contratos pendientes con E-Commerce y Postventa, actualizar sus repositorios y repetir únicamente los flujos afectados y sus regresiones necesarias. No activar su Outbox ni conectar escrituras en Neon por haber aprobado los otros tres módulos.

## Referencias y antecedentes

Se consultaron antes de probar: [Contratos de salida](CONTRATOS_SALIDA_ERP.md), [Autenticación de servicios](AUTENTICACION_SERVICIOS_ERP.md), [Compras REST](INTEGRACION_COMPRAS_REST.md) y [Uso local](../database/local/USO_LOCAL.md). Las referencias a simuladores o revisiones anteriores conservan ese alcance; esta matriz no las convierte en evidencia de módulos reales.

Antecedentes: [US13](AUDITORIA_US13.md), [US14](IDEMPOTENCIA_US14.md), [RRHH local](INTEGRACION_RRHH_LOCAL.md). Esta validación actualiza el cierre con versiones y resultados actuales, sin dar por cerrada US16 globalmente.
