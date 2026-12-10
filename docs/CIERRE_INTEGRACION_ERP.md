# Preparación del cierre de integración ERP · SCRUM-89 y SCRUM-90

Rama `integracion/cierre-erp`, base `ad25713`. Consolidación del 10 de diciembre de 2026. Los resultados corresponden a ejecuciones anteriores y conservan el alcance de cada entorno. La prueba conjunta con todos los módulos queda pendiente.

## Evidencia disponible

| Entorno | Resultado documentado | Evidencia |
| --- | --- | --- |
| **Local aislado.** Finanzas, frontend y PostgreSQL propios | En `0081ba9` se verificaron las migraciones 01, 02, 04, 06 y 08 a 15, arranque, salud vía Nginx desde el host y otro contenedor, y persistencia tras reiniciar. En `35adb19` se contrastaron los indicadores de caja con PostgreSQL y se validaron filtros y estados del dashboard. | [Arranque local](../database/local/USO_LOCAL.md) · [Regresión del modelo y del dashboard](../back/tests/central.integration.cjs) |
| **Simulado.** Emisores, referencias o receptores de QA | Las pruebas locales de Compras y E-Commerce cubren altas, concurrencia e idempotencia. Postventa usa un puente HTTP de prueba para la consulta y el callback. La evidencia de US14 cubre rollback y reenvío tras reiniciar. Los contratos de salida documentan la correlación y serialización para cada consumidor. | [Evidencia US13](AUDITORIA_US13.md#integración-de-postventa) · [Idempotencia US14](IDEMPOTENCIA_US14.md) · [Salida US15](CONTRATOS_SALIDA_ERP.md) · [Pruebas del callback](../back/tests/postventa.integration.cjs) |
| **Local integrado con proveedor de sesión simulado.** SCRUM-88 | Pasaron 18 pruebas existentes y 39 comprobaciones HTTP con PostgreSQL de QA. RRHH de prueba verificó JWT. Se comprobó aislamiento por API Key, rechazo de suplantación, recepción de CRM y ausencia de cambios financieros ante solicitudes denegadas. El perfil mantuvo deshabilitados los mocks de autenticación y los fixtures. | [Resultados de SCRUM-88](AUTENTICACION_SERVICIOS_ERP.md#verificación-local-de-scrum-88) |
| **Módulo real en laboratorio.** Backend de RRHH `398e528`, 9 de diciembre | Finanzas y RRHH intercambiaron liquidaciones y resultados en Compose separados, con bases efímeras y datos ficticios. Se verificaron aprobación, rechazo, un egreso registrado y reenvío sin duplicarlo. La prueba usó el login local de Finanzas. Queda por validar el recorrido completo desde el portal con sesiones y permisos reales. | [Resultado y alcance de RRHH](INTEGRACION_RRHH_LOCAL.md#qué-está-comprobado) · [Configuración de la prueba](../scripts/Test-RrhhDockerLocal.ps1) |

## Matriz de integración

Las rutas de Finanzas usan el prefijo `/api/finanzas`. Las rutas marcadas «en el módulo» se sirven desde la API de ese módulo. Las decisiones usan `POST /operaciones/{id}/decision` con JWT de usuario `ADMIN` o sesión de RRHH con `JEFE_FINANZAS`. Las API Keys de recepción solo habilitan los eventos del emisor. [Permisos de servicio](AUTENTICACION_SERVICIOS_ERP.md)

| Módulo | Endpoint y dirección | Autenticación | Flujo financiero | Resultado y evidencia | Dependencia pendiente |
| --- | --- | --- | --- | --- | --- |
| **Compras** | Entrada existente: `POST /integracion/compras/facturas-validadas`, `POST /integracion/compras/solicitudes-pago`. Entrada de eventos v1 propuesta: `POST /integracion/eventos`. Resultado acordado: `GET /integracion/compras/solicitudes-pago/{referencia_externa}`. | JWT `ADMIN` en rutas REST. `ERP_API_KEY_COMPRAS` para los eventos propuestos. | Factura vinculada a una cuenta por pagar. Solicitud pendiente. La ejecución registra un egreso y actualiza la obligación. | **Local con referencias simuladas.** El resultado se consulta por REST y se correlaciona con `referencia_externa` e `id_operacion`. El acuerdo no contempla callback a Compras. [Pruebas](../back/tests/eventos-distribucion.integration.cjs) · [Contrato](CONTRATO_INTEGRACION_COMPRAS.md) | El equipo de Compras debe completar su adaptación, confirmar la ruta y credencial de validación de OC y acordar cómo obtendrá acceso al GET protegido. |
| **E-Commerce** | Entrada: `POST /integracion/eventos` con `cobro.confirmado` v1. Existe `POST /integracion/ecommerce/cobros` y consulta `GET /integracion/ecommerce/cobros/{id_pago}`. | `ERP_API_KEY_ECOMMERCE` para el evento. JWT `ADMIN` en las rutas específicas. La tarjeta requiere un autorizador de sistema habilitado. | Tarjeta registra un ingreso único. Transferencia queda pendiente de una decisión y afecta la caja solo al ejecutarse. | **Local con referencias simuladas.** Se verificaron tarjeta, transferencia, reenvío y fallo del autorizador. El GET técnico devuelve el resultado por `id_pago`. [Pruebas](../back/tests/eventos-distribucion.integration.cjs) · [Contrato](CONTRATO_INTEGRACION_ECOMMERCE.md) | Confirmar validación de venta, relación venta–pedido–pago, autorizador de sistema y mecanismo externo de recepción del resultado. |
| **Postventa** | Entrada vigente por eventos: `POST /integracion/eventos` con `reembolso.solicitado` v1. Existe también `POST /integracion/postventa/reembolsos`. En Postventa: `GET /api/postventa/reembolsos/{id_reembolso}` valida la referencia para el evento y `POST /api/postventa/reembolsos/{id_reembolso}/notificacion-finanzas` recibe la resolución. | `ERP_API_KEY_POSTVENTA` para eventos, JWT `ADMIN` en el POST específico. Callback con `X-Finanzas-Firma` e `Idempotency-Key` en el perfil integrado. | Vincula el ingreso ejecutado y reserva un reembolso parcial. Aprobar registra un egreso. Rechazar libera la reserva y conserva el saldo de caja. | **Simulador HTTP.** La suite cubre la consulta, la reserva y el callback con JSON plano, identificador `FIN-…` y clave de entrega estable al reenviar. [Pruebas](../back/tests/postventa.integration.cjs) · [Contrato](CONTRATO_INTEGRACION_POSTVENTA.md) | Confirmar URLs de consulta y callback, unicidad por caso y validación de firma y deduplicación en el receptor real. |
| **RRHH** | En Finanzas: `GET /integracion/rrhh/liquidaciones` y `POST /integracion/rrhh/liquidaciones/{id}/importar`. En RRHH: `GET /hr/liquidaciones?estado=aprobada` y `POST /hr/liquidaciones/{id}/resultado-financiero`. | Sesión de RRHH con `JEFE_FINANZAS` en el perfil integrado. JWT de RRHH para consulta y resultado. `RRHH_MODULE_API_KEY` para verificar elegibilidad del autorizador cuando corresponda. | Importa una liquidación aprobada por RRHH como operación pendiente. La aprobación financiera registra el egreso. El rechazo conserva el motivo. | **Backend real con datos QA.** RRHH guardó la decisión y el reenvío conservó el mismo `eventId`. La prueba de SCRUM-88 con el proveedor de sesión simulado es evidencia separada. [Evidencia real](INTEGRACION_RRHH_LOCAL.md) | Validar portal, empleados, roles y credenciales acordados. Confirmar la migración del receptor en RRHH y mostrar en su interfaz el resultado financiero persistido. |
| **CRM** | `POST /integracion/crm/seguimientos`, `GET /notificaciones/crm/{idSeguimientoCrm}` y `POST /notificaciones/crm/{idSeguimientoCrm}/lectura`. | `ERP_API_KEY_CRM` para recibir. JWT `ADMIN` para consultar y marcar leído. | Notificación administrativa. El estado de lectura local se guarda por usuario y el estado informado por CRM se conserva. Sin flujo de caja. | **Envío de prueba contra Finanzas integrado.** `201` en el alta y `200` al reenviar. La suite local cubre persistencia y lectura. El flujo termina en Finanzas. [Evidencia](AUTENTICACION_SERVICIOS_ERP.md#verificación-local-de-scrum-88) · [Contrato](CONTRATO_INTEGRACION_CRM.md) | Validar emisión desde CRM, distribución de su clave y correlación de IDs con el módulo real. |

## Procedimiento para la sesión conjunta

### Configuración y orden de arranque

1. Acordar con cada equipo el commit a usar, el puerto, la URL y el registro de prueba que enviará. Usar proyectos Compose y bases de QA propios en el mismo PC. Mantener la base compartida fuera de la sesión. Registrar como pendiente cada flujo cuyo módulo, contrato, credencial o dato maestro falte.
2. Configurar `.env.integracion` a partir de [la plantilla](../.env.integracion.example). Completar `FINANZAS_PORT`, `FINANZAS_DB_NAME`, `FINANZAS_DB_USER`, `FINANZAS_DB_PASSWORD` y `JWT_SECRET`. Distribuir a cada emisor solo su `ERP_API_KEY_*`. Los contenedores de otros módulos llaman a Finanzas con `http://host.docker.internal:5179` por defecto. Desde el host se usa `http://127.0.0.1:5179`. Las URL que consume el navegador y las que consume Docker se configuran por separado. [Variables y puertos](../database/local/USO_LOCAL.md#integración-local-en-un-mismo-pc)
3. Arrancar las bases locales de cada módulo mediante sus propios procedimientos. Levantar primero la API y el portal de RRHH (por defecto `3002` y `8081`) y configurar `RRHH_API_URL`, `RRHH_PORTAL_URL` y, para liquidaciones, `RRHH_BASE_URL`, `RRHH_ENABLED` y las credenciales acordadas. Levantar después los módulos que proveen referencias o reciben resultados. Para cada ruta de consulta confirmada, configurar `INTEGRATION_*_ADAPTER=http-bridge` y su `INTEGRATION_*_URL`. Mantener la emisión y sincronización automáticas en pausa hasta comprobar la salud de Finanzas.
4. Arrancar Finanzas al final, desde su repositorio. El script inicia primero su PostgreSQL y aplica el esquema en un volumen nuevo. Ajustar las variables del ejemplo al archivo privado. Abrir Finanzas desde el portal y consultar una vez con un analista y con una jefatura antes de iniciar los casos.

   ```powershell
   $puertoFinanzas = 5179
   $apiFinanzas = "http://127.0.0.1:$puertoFinanzas/api/finanzas"
   .\scripts\Iniciar-Presentacion.ps1
   Invoke-RestMethod "$apiFinanzas/salud"
   ```

   Esperar `estado=ok`, `integracion=http`, `autenticacion=jwt` e `idempotencia=persistente`. Al inicio, `outbox=deshabilitado`. Para probar entregas, configurar solo receptores QA confirmados. En Postventa, usar `OUTBOX_POSTVENTA_URL` con `{id_reembolso}` literal y compartir `OUTBOX_SECRETO` por el canal privado. En RRHH, usar `RRHH_RESULTADOS_ENABLED=true` y su autenticación nativa. Habilitar `OUTBOX_PUBLICADOR_ENABLED=true`, ejecutar de nuevo el inicio y comprobar `outbox=activo` antes de generar las resoluciones. [Configuración de salida](CONTRATOS_SALIDA_ERP.md)

### Casos y criterios de registro

Guardar una línea base de cada caso antes de enviar solicitudes. Consultar la caja con `GET /api/finanzas/caja/saldo` bajo sesión autorizada. Para registrar el saldo y los conteos directamente en PostgreSQL local, usar el mismo nombre de base y usuario del archivo integrado.

```powershell
$usuarioDb = 'finanzas'
$baseDb = 'erp_local'
@'
SELECT saldo_actual,
  (SELECT count(*) FROM finanzas.cuenta_cobrar) AS cuentas_cobrar,
  (SELECT count(*) FROM finanzas.cuenta_pagar) AS cuentas_pagar,
  (SELECT count(*) FROM finanzas.operacion_financiera) AS operaciones,
  (SELECT count(*) FROM finanzas.autorizacion_financiera) AS autorizaciones,
  (SELECT count(*) FROM finanzas.movimiento_financiero) AS movimientos,
  (SELECT count(*) FROM finanzas.evento_inbox) AS entradas,
  (SELECT count(*) FROM finanzas.evento_outbox) AS salidas
FROM finanzas.v_saldo_caja WHERE id_cuenta=1;
'@ | docker compose -f compose.yaml --env-file .env.integracion -p lesgo-finanzas-integracion exec -T postgres psql -X -v ON_ERROR_STOP=1 -U $usuarioDb -d $baseDb
```

| Orden | Acción a ejecutar desde el módulo y resultado esperado |
| --- | --- |
| 1. Acceso | Enviar una clave inválida y un evento con clave válida que suplante otra fuente. Confirmar `401` para la credencial inválida y `403` para la fuente o canal ajenos. Comparar saldo y conteos antes y después. La prueba de permisos financieros se ejecuta con la primera operación pendiente creada por un flujo de la sesión. |
| 2. E-Commerce | Enviar una tarjeta y una transferencia de ventas distintas. Guardar los `id_pago`. Comprobar un solo ingreso para tarjeta y saldo intacto al recibir transferencia. Con sesión de analista intentar aprobar la operación pendiente y comprobar `403` y que la operación y caja siguen iguales. Decidir con jefatura y consultar el resultado técnico por `id_pago`. La entrega externa se evalúa cuando exista un canal acordado. |
| 3. Postventa | Sobre el cobro ya ejecutado, enviar dos casos parciales con IDs distintos y montos dentro del saldo disponible. Comprobar la reserva y el saldo inicial. Ejecutar uno y rechazar el otro. Verificar un solo egreso, liberación de la reserva rechazada y callbacks correlacionados en el receptor. Si se simula un `503` en QA, registrar si el reenvío conserva `Idempotency-Key` y si el receptor guarda una sola resolución. |
| 4. Compras | Con el equipo de Compras, enviar factura y solicitud usando el flujo que haya confirmado. Comprobar la obligación, la decisión y el GET por `referencia_externa` desde el cliente del módulo. Registrar qué credencial autorizó el GET. El rechazo conserva la caja. |
| 5. RRHH | Importar dos liquidaciones de QA aprobadas en origen. Ejecutar una y rechazar la otra. Correlacionar `payrollId`, `financialOperationId` y `eventId` y revisar qué persistió RRHH. |
| 6. CRM | Enviar el mismo seguimiento dos veces desde CRM. Verificar `201` y `200`, una sola notificación y lectura local con el estado CRM intacto. Comparar las obligaciones, operaciones, autorizaciones, movimientos y saldo con la línea base. |

Para cada caso registrar fecha, commits de ambos módulos, perfil, si el emisor y el receptor eran reales o simulados, ruta y HTTP obtenido, IDs de correlación, saldo antes y después, evidencia del receptor y estado `Verificado`, `Fallido` o `Pendiente`. El código `2xx` acredita recepción HTTP. Para registrar entrega funcional, recoger también el resultado persistido en el módulo consumidor. La ejecución de caja acredita un movimiento local. [Criterio de ejecución financiera](CONTRATOS_SALIDA_ERP.md#ejecución-financiera-y-confirmación-bancaria)

Al terminar, pausar los emisores y sincronizaciones de QA, guardar las evidencias sin credenciales y detener Finanzas con `.scriptsIniciar-Presentacion.ps1 -Detener`. Detener los demás módulos mediante sus procedimientos de QA. El script conserva el volumen de Finanzas.
