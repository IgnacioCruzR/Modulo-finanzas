# Integración Finanzas ↔ RRHH en Docker local

## Qué está comprobado

Validación del 9 de diciembre de 2026 con RRHH `398e528`, sin modificar su
repositorio ni utilizar Neon. Se ejecutaron ambos backends en **proyectos Compose
y redes diferentes**, con una base de datos de prueba para cada módulo.

```text
Navegador → localhost:8080 → frontend Finanzas → API Finanzas:3000
API Finanzas → host.docker.internal:3002 → API RRHH:3000
```

`localhost` dentro de un contenedor apunta a ese contenedor. Para llegar al
puerto de RRHH publicado en el computador, Finanzas usa
`http://host.docker.internal:3002`. El Compose de Finanzas incluye el host gateway.
No es necesario juntar las redes de los dos proyectos.

## Cómo repetir la prueba real de Docker

Requisitos: Docker Desktop iniciado y repositorio RRHH disponible junto a Finanzas.
Los puertos 3180, 3002, 8080 y 15435 deben estar libres. El script no detiene otros
servicios si encuentra un puerto ocupado.

Desde la raíz de Finanzas:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test-RrhhDockerLocal.ps1 -Mantener
```

Si RRHH está en otra ubicación, agregar `-RrhhPath "ruta del repositorio"`.
El script construye una copia seleccionada de su código, sin `.env`, Git ni
dependencias del directorio original. Genera sus propios Compose y credenciales
ficticias. No carga el `.env` real de ninguno de los módulos.

Con `-Mantener`, conserva los contenedores después de pasar las pruebas:

| Servicio | Dirección |
|---|---|
| Interfaz Finanzas | http://localhost:8080 |
| API Finanzas | http://localhost:3180/api/finanzas |
| API RRHH | http://localhost:3002 |

Acceso de demostración a Finanzas: `admin / Admin123!`.
Las liquidaciones y personas son ficticias. Se verifica una aprobada, una rechazada,
otras pendientes y un solo movimiento de egreso. No se realizan pagos bancarios.

Las bases usan almacenamiento temporal: perderán sus datos al detener sus
contenedores. Esta demostración no reemplaza el entorno habitual del equipo.
Sin `-Mantener`, el script elimina sus contenedores y redes al finalizar.

## Qué verifican los tests

| Comprobación | Resultado esperado |
|---|---|
| Redes de los proyectos | Ninguna red compartida entre las dos APIs. |
| Acceso a RRHH desde Finanzas | Llamada al puerto 3002 del host, con autenticación. |
| Consulta de liquidaciones | Solo se importan las aprobadas por RRHH. |
| Seis importaciones simultáneas | Una sola operación, sin egreso al recibir. |
| Aprobación | Valida JEFE_FINANZAS, registra autorización, movimiento y saldo atómicamente. |
| Fecha futura o caja insuficiente | No autoriza ni genera movimiento. |
| Usuario bloqueado o fuente modificada | Impide decidir/ejecutar. |
| Rechazo | Persiste motivo sin mover caja. |
| Respuesta financiera | RRHH guarda el resultado y conserva su aprobación interna separada. |
| Pérdida de respuesta y reenvío | No duplica el evento ni el egreso. |
| Reinicio de Finanzas | Recupera la operación existente. |

El resultado de la prueba, rutas de Compose y nombres de proyectos se guardan en
`artifacts/rrhh-docker-<identificador>/resultado.json`.

Para detener **solo esta demostración**, usar los nombres y archivos que indica ese
JSON. Por ejemplo, reemplazando `<identificador>` por el de la ejecución:

```powershell
docker compose --env-file artifacts/rrhh-docker-<identificador>/qa.env -p finanzas-qa-<identificador> -f artifacts/rrhh-docker-<identificador>/finanzas.yaml down
docker compose --env-file artifacts/rrhh-docker-<identificador>/qa.env -p rrhh-qa-<identificador> -f artifacts/rrhh-docker-<identificador>/rrhh.yaml down
```

## Configuración del entorno habitual

El código está preparado, pero no se han cambiado credenciales reales ni aplicado
migraciones a la base compartida. Antes de habilitarlo en el entorno habitual,
comprobar la migración 14 en Finanzas y la migración de eventos financieros en RRHH,
y acordar cualquier cambio sobre datos reales con el equipo.

Las variables están en `.env.example`:

| Variable | Uso |
|---|---|
| RRHH_ENABLED | Habilita la integración. |
| RRHH_BASE_URL | `http://host.docker.internal:3002` desde el contenedor de Finanzas. |
| RRHH_USERNAME / RRHH_PASSWORD | Cuenta de RRHH con permiso para consultar y registrar resultados financieros. |
| RRHH_ACCESS_TOKEN | Alternativa a la cuenta; es un JWT de RRHH, no de Finanzas. Si se vence, reemplazarlo. |
| RRHH_MODULE_API_KEY | Clave registrada por RRHH para el módulo Finanzas; se usa para validar roles. |
| RRHH_AUTORIZADORES_MAP | Relación explícita entre ID de usuario Finanzas e ID de empleado RRHH. |
| RRHH_SYNC_ENABLED | Consulta periódica opcional; también existe importación desde Gestión de caja. |
| RRHH_RESULTADOS_ENABLED | Adapta y envía resultados al receptor de RRHH. |
| OUTBOX_PUBLICADOR_ENABLED | Activa la entrega automática de los eventos persistidos. |

No copiar la relación ficticia de IDs de las pruebas al entorno habitual. Una
cuenta ADMIN de Finanzas no demuestra por sí sola identidad laboral ni rol en RRHH.
No configurar una URL fija con `/liquidaciones/1/`: el emisor construye la ruta de
cada liquidación a partir de `RRHH_BASE_URL`.

## Endpoints y resultado enviado

En Finanzas, las rutas siguientes requieren JWT propio y rol ADMIN:

- `GET /api/finanzas/integracion/rrhh/estado`
- `GET /api/finanzas/integracion/rrhh/liquidaciones`
- `POST /api/finanzas/integracion/rrhh/sincronizar`
- `POST /api/finanzas/integracion/rrhh/liquidaciones/:id/importar`
- `GET /api/finanzas/integracion/rrhh/liquidaciones/:id/resultado`

Finanzas consulta `GET /hr/liquidaciones?estado=aprobada` en RRHH y envía el
resultado a `POST /hr/liquidaciones/:id/resultado-financiero`, usando JWT de RRHH.
El cuerpo contiene `eventId`, `payrollId`, `financialOperationId` y `status`.
Al ejecutar agrega `paidAmount`, `executionDate` y `financialMovementId`; al
rechazar agrega `rejectionReason`. La fecha se convierte al calendario chileno.
El consumidor deduplica por `eventId`. El encabezado `Idempotency-Key` contiene el mismo UUID y lo conserva al reenviar. El publicador mantiene el orden por operación. [Tipo del cuerpo enviado](../back/Finanzas/v2/contratos/integracion-rrhh.contrato.ts) · [Contratos de salida ERP](CONTRATOS_SALIDA_ERP.md)

En este contrato, `paidAmount` representa el egreso **registrado localmente**;
no acredita una transferencia bancaria. El motivo de rechazo admite 255 caracteres
para ser compatible con el receptor actual.

## Qué funciona y qué falta mostrar en RRHH

La integración fue verificada en Docker local: Finanzas importa liquidaciones,
autoriza o rechaza las operaciones y entrega el resultado al backend de RRHH,
que lo guarda en su base de prueba. Esto no acredita ejecución bancaria externa.

La pantalla actual de liquidaciones de RRHH solo muestra `approvalStatus`, su
aprobación interna. Esa aprobación es distinta de la autorización financiera:
una liquidación aprobada internamente puede ser rechazada posteriormente por
Finanzas sin que deba cambiar su aprobación interna.

El equipo de RRHH debe exponer en su API de consulta y mostrar en su interfaz
el resultado financiero guardado: estado, operación, monto registrado, fecha,
movimiento y motivo de rechazo cuando corresponda. Actualmente su listado no
devuelve esos datos. Recargar esa pantalla no permite ver la decisión financiera.
No se modificó su código para incorporar esta presentación.

En la demostración local, Finanzas está en `http://localhost:8080` y RRHH en
`http://localhost:8081`. Ambas interfaces usan exclusivamente los datos ficticios
del entorno Docker; la base compartida real no fue modificada.

## Diagnóstico rápido

- Consultar `/integracion/rrhh/estado` y `/eventos/resumen` en Finanzas.
- Si no conecta, revisar el backend RRHH y su publicación del puerto 3002.
- Si responde 401/403, revisar la cuenta/token de RRHH; su clave de módulo es
  una credencial distinta y el receptor actual todavía usa JWT.
- Si no habilita una decisión, revisar el mapa de identidades, cuenta activa
  y rol JEFE_FINANZAS en RRHH.
- Si falla una notificación, corregir la causa y reencolarla mediante
  `POST /api/finanzas/eventos/:id_evento/reintentar`. Un evento anterior fallido
  bloquea los posteriores de la misma operación para conservar el orden.

Pendientes del receptor RRHH: comparar contenido cuando se repite un UUID y
proteger los datos de un resultado ya autorizado frente a sustituciones.
No se modificaron esas reglas en su repositorio.

Otras pruebas disponibles: `scripts/Test-Rrhh.ps1` usa una red aislada común;
`scripts/Test-Rrhh.ps1 -Visual` recorre la interfaz con Chromium y guarda capturas;
`scripts/Test-ModeloCentral.ps1` ejecuta la regresión financiera.
