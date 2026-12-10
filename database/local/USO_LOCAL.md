# Uso local

## Integración local en un mismo PC

Inicia Docker Desktop y los módulos que vayas a conectar, cada uno en su puerto. Para iniciar sesión en Finanzas, RRHH debe estar disponible. Desde la raíz de Finanzas, usa el mismo script para iniciar y detener el entorno.

```powershell
.\scripts\Iniciar-Presentacion.ps1
# Detener y conservar el volumen de PostgreSQL
.\scripts\Iniciar-Presentacion.ps1 -Detener
```

En el primer inicio, el script crea `.env.integracion` con la contraseña de PostgreSQL, el secreto JWT y claves independientes para los cuatro emisores. Edita ese archivo privado si necesitas otros puertos, URLs o claves ya acordadas. Ejecuta de nuevo el comando de inicio para recrear los servicios que cambiaron. Usa `-SinCompilar` cuando las imágenes ya existan y quieras reutilizarlas, salvo si cambió `RRHH_PORTAL_URL`, que se incorpora al compilar el frontend.

| Configuración en `.env.integracion` | Valor o uso |
| --- | --- |
| `FINANZAS_PORT` | `5179`. El frontend y la API usan el mismo origen mediante el proxy. Si cambias el puerto, actualiza también la URL de Finanzas en el portal de RRHH y en los módulos que llaman a la API. |
| `FINANZAS_DB_NAME`, `FINANZAS_DB_USER`, `FINANZAS_DB_PASSWORD` | Base y usuario del PostgreSQL del Compose. Solo se inicializan al crear el volumen. PostgreSQL y el puerto interno de NestJS quedan dentro de Compose. |
| `RRHH_PORTAL_URL` | `http://localhost:8081`. URL que abre el navegador. |
| `RRHH_API_URL`, `RRHH_BASE_URL` | `http://host.docker.internal:3002`. URL del puerto publicado por RRHH, vista desde Docker Desktop. La primera se usa para verificar la sesión y la segunda para liquidaciones. |
| `ERP_API_KEY_COMPRAS`, `ERP_API_KEY_ECOMMERCE`, `ERP_API_KEY_POSTVENTA`, `ERP_API_KEY_CRM` | Comparte con cada equipo solo su clave de recepción `X-Api-Key`. `RRHH_MODULE_API_KEY` es la credencial registrada en RRHH para las consultas de Finanzas. |
| `INTEGRATION_*_ADAPTER`, `INTEGRATION_*_URL` | Usa `http-bridge` y la URL accesible desde Docker cuando el módulo confirme el contrato. Deja el adaptador en `pendiente` hasta entonces. |

Desde otros contenedores en Docker Desktop, usa `http://host.docker.internal:5179` como base de Finanzas. Desde el host, usa `http://127.0.0.1:5179`. En el [portal LESGO](http://localhost:8081), inicia sesión con el correo y contraseña de un empleado activo con acceso a Finanzas y selecciona **Finanzas**. El rol `JEFE_FINANZAS` permite decidir operaciones y `ANALISTA_FINANZAS` permite consultarlas y solicitarlas. [Autenticación entre servicios](../../docs/AUTENTICACION_SERVICIOS_ERP.md)

El perfil integrado usa adaptadores HTTP y deshabilita la autenticación simulada y los datos de prueba. Inicializa el volumen propio con 01, 02, 04, 06 y 08 a 17. La comprobación de salud del frontend consulta también a la API a través del proxy. Verifica `estado=ok`, `integracion=http` y, con la configuración inicial, `outbox=deshabilitado`.

```powershell
Invoke-RestMethod http://127.0.0.1:5179/api/finanzas/salud
```

El proyecto `lesgo-finanzas-integracion` crea su propio volumen la primera vez. PostgreSQL ejecuta los scripts de inicio solo al crear el volumen. Ante migraciones pendientes en un volumen existente, respalda y aplica únicamente las que faltan al contenedor local correspondiente antes de arrancar. No uses ningún archivo de conexión a la base compartida.

### Compras y publicación de resultados

Cuando Compras confirme su ruta de validación, configura `INTEGRATION_ORDEN_COMPRA_ADAPTER=http-bridge` y `INTEGRATION_ORDEN_COMPRA_URL`. Compras consultará el resultado por REST. El publicador queda apagado por defecto. Antes de habilitarlo, acuerda los destinos y las credenciales. Para Postventa configura `OUTBOX_POSTVENTA_URL` con `{id_reembolso}` en la ruta y `OUTBOX_SECRETO` para la firma. Para RRHH, usa su receptor nativo con `RRHH_RESULTADOS_ENABLED` y sus credenciales. E-Commerce sigue pendiente de confirmar la recepción. [Contratos de salida](../../docs/CONTRATOS_SALIDA_ERP.md)

### Desarrollo y pruebas aisladas

El perfil de desarrollo usa `.env.presentacion`, su propio volumen y el puerto `5178` por defecto. En una base nueva carga `07_seeders.sql` y admite autenticación local. Si necesitas simular la recepción de eventos, configura explícitamente `MOCK_AUTH_ENABLED=true` en ese archivo. Mantén `FINANZAS_DB_NAME=erp_local` para usar los fixtures. Puedes conectar el portal en desarrollo definiendo también ambas URLs de RRHH.

```powershell
.\scripts\Iniciar-Presentacion.ps1 -Entorno Desarrollo
.\scripts\Iniciar-Presentacion.ps1 -Entorno Desarrollo -Detener
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test-ModeloCentral.ps1
```

La suite ejecuta sus migraciones y fixtures en una red interna y en PostgreSQL efímero. Los archivos privados de ambos perfiles están excluidos de Git.

## Construcción con una CA de npm

Si tu red requiere una CA para npm, guarda el certificado en `.npm-ca.local` y
construye las imágenes con el secreto de BuildKit desde la raíz.

```powershell
docker build --secret id=npm_ca,src=.npm-ca.local -t lesgo-finanzas-integracion-api ./back
docker build --secret id=npm_ca,src=.npm-ca.local --build-arg VITE_RRHH_PORTAL_URL=http://localhost:8081 -t lesgo-finanzas-integracion-frontend ./front
.\scripts\Iniciar-Presentacion.ps1 -SinCompilar
```

`.npm-ca.local` queda fuera de Git y se monta como secreto durante el build.

## Recuperar un volumen local anterior

Monta el volumen anterior en un contenedor PostgreSQL separado. La configuración
anterior de este equipo se conserva en `.env.local`.

```powershell
docker volume inspect finanzas-local_pg_finanzas_v2 --format '{{.Name}}'
if ($LASTEXITCODE -ne 0) { throw 'No existe el volumen local que se quiere recuperar.' }
docker run -d --name finanzas-postgres-local -p 127.0.0.1:15433:5432 -v finanzas-local_pg_finanzas_v2:/var/lib/postgresql/data postgres:17
```

Para ese volumen la conexión es `127.0.0.1:15433`, base `erp_local`, esquema
`finanzas`, usuario `erp_user` y la contraseña local original. Si necesitas una
base limpia para pruebas, usa `scripts/Test-ModeloCentral.ps1`, que crea una base
efímera con las migraciones.

## Actualizar una base existente
Respaldar antes y detener clientes que escriben. No borrar el volumen.
```powershell
docker exec finanzas-postgres-local pg_dump -U erp_user -d erp_local -Fc -f /tmp/antes-central.dump
New-Item -ItemType Directory -Force database/backups
docker cp finanzas-postgres-local:/tmp/antes-central.dump database/backups/antes-central.dump
Get-Content -Raw database/local/sql/06_modelo_central.sql | docker exec -i finanzas-postgres-local psql -U erp_user -d erp_local -v ON_ERROR_STOP=1
```
Revisar el código de salida de psql: si falla no iniciar la API nueva.
Después de 06, aplicar la migración incremental 08 (integración con Compras y Outbox):
```powershell
Get-Content -Raw database/local/sql/08_integracion_compras.sql | docker exec -i finanzas-postgres-local psql -U erp_user -d erp_local -v ON_ERROR_STOP=1
```
08 se niega a ejecutarse dos veces. Para deshacerla en desarrollo, usar
`08_integracion_compras.down.sql`, que se detiene si ya hay facturas o solicitudes.
Reconstruir e iniciar los tres servicios cuando la migración haya confirmado.
No repetir 06 sobre una base ya migrada. Detalles y bloqueos en
[MODELO_CENTRAL.md](../../docs/MODELO_CENTRAL.md).

El script de pruebas aplica 01, 02, 04, 06, 08 a 15 y 17 a bases efímeras.

Para habilitar el receptor común en una base local existente, aplicar la migración 11 después de la 10:

```powershell
Get-Content -Raw -Encoding utf8 database/local/sql/11_evento_inbox.sql | docker exec -i finanzas-postgres-local psql -U erp_user -d erp_local -v ON_ERROR_STOP=1
```

La reversa `11_evento_inbox.down.sql` elimina el Inbox vacío. PostgreSQL rechaza la reversa cuando hay recepciones confirmadas para conservar su historial de idempotencia. [Receptor común](../../back/Finanzas/v2/README.md#receptor-común-de-eventos-erp)

Después de la 11, aplicar la migración 12 para vincular los reembolsos a sus cobros originales.

```powershell
Get-Content -Raw -Encoding utf8 database/local/sql/12_reembolsos_postventa.sql | docker exec -i finanzas-postgres-local psql -U erp_user -d erp_local -v ON_ERROR_STOP=1
```

Conciliar los `id_reembolso` duplicados antes de migrar. Conciliar también los reembolsos pendientes o ejecutados sin cobro vinculado antes de abrir nuevas reservas o aprobar egresos. La reversa requiere un historial de vínculos vacío. [Contrato de Postventa](../../docs/CONTRATO_INTEGRACION_POSTVENTA.md#límites-conocidos)

Para actualizar una base local existente, continuar con las migraciones pendientes en orden. La 13 habilita la idempotencia financiera, la 14 habilita liquidaciones de RRHH y la 15 habilita los seguimientos administrativos de CRM. La 15 usa el Inbox de la 11, por lo que una base que ya tenga CRM puede incorporar la 13 y la 14 sin repetir la 15. [Idempotencia US14](../../docs/IDEMPOTENCIA_US14.md) · [RRHH local](../../docs/INTEGRACION_RRHH_LOCAL.md) · [Contrato de CRM](../../docs/CONTRATO_INTEGRACION_CRM.md)

### Actualizar Outbox a la migración 17

En un volumen integrado existente, detén todas las instancias del publicador anterior
y respalda la base local. Con su contenedor PostgreSQL en ejecución, aplica el SQL
una vez. Sustituye el usuario y la base si personalizaste el archivo de entorno.

```powershell
docker compose --env-file .env.integracion -p lesgo-finanzas-integracion stop api
docker compose --env-file .env.integracion -p lesgo-finanzas-integracion exec -T postgres psql -U finanzas -d erp_local -v ON_ERROR_STOP=1 -f /sql/finanzas/17_outbox_reservas.sql
```

Tras verificar que `psql` terminó correctamente, inicia la API nueva con
`scripts/Iniciar-Presentacion.ps1`. La migración conserva los eventos y sus estados.

### Actualizar Postventa a la migración 18

En el volumen local existente, detén la API y aplica una sola vez la migración 18 después de 16 y 17. En volúmenes nuevos, el Compose la aplica durante la inicialización.

```powershell
docker compose --env-file .env.integracion -p lesgo-finanzas-integracion stop api
docker compose --env-file .env.integracion -p lesgo-finanzas-integracion exec -T postgres psql -U finanzas -d erp_local -v ON_ERROR_STOP=1 -f /sql/finanzas/18_postventa_validacion.sql
```

Configura las direcciones internas y las credenciales privadas antes de reiniciar la API. La prueba de integración usa PostgreSQL efímero y simuladores HTTP de RRHH y Postventa. [Contrato de Postventa](../../docs/CONTRATO_INTEGRACION_POSTVENTA.md)

## Datos de desarrollo
```powershell
Get-Content -Raw database/local/sql/07_seeders.sql | docker exec -i finanzas-postgres-local psql -U erp_user -d erp_local -v ON_ERROR_STOP=1
```
El comando aplica el seeder a un volumen local anterior. En el Compose de desarrollo se carga al crear el volumen. Crea 12 cuentas de cada tipo y, en una instalación
vacía, 24 operaciones, 20 autorizaciones y 16 movimientos. Es repetible: omite
orígenes ya existentes, no reinicia la caja ni duplica operaciones.
La caja tiene una fila por diseño; los IDs externos son fixtures, no maestros reales.
03_pruebas.sql conserva el mismo escenario general que 07_seeders.sql.

## Diez registros originales de Tomas
seeders_finanzas.sql, en la raiz, recupera su escenario del commit bdf3acd:
ventas 5001-5010, diez cuentas por cobrar, diez operaciones ejecutadas, diez
autorizaciones y diez movimientos de ingreso. Conserva los totales, abonos y
metodos originales; no fuerza IDs ni utiliza cuotas o datos personales.

El volumen `finanzas-local_pg_finanzas_v2` conserva los datos al detener o recrear
el contenedor local. Los cambios del esquema se aplican mediante migraciones.

## Seeders del modelo anterior

`sql/05_seeders.sql` corresponde al modelo con cuotas anterior a la migración 06.
En ese modelo, carga al menos 10 registros en cada tabla:
12 cuentas por cobrar, 12 por pagar, sus cuotas, 24 pagos en todos los estados,
20 autorizaciones, 14 movimientos y 16 aplicaciones a cuotas. Los pagos pasan por
`decidir_pago` y `ejecutar_pago`, por lo que saldos, estados y caja quedan
coherentes. `cuenta_financiera` mantiene una sola fila por la restricción
`ck_caja_unica`. El script no se carga automáticamente y se detiene sin cambios
si ya se aplicó. Para el modelo activo, usa los scripts de datos de desarrollo
o el escenario de demostración de esta guía.

## Escenario opcional de demostración
```powershell
Get-Content -Raw seeders_finanzas.sql | docker exec -i finanzas-postgres-local psql -U erp_user -d erp_local -v ON_ERROR_STOP=1
```

Solo cargar en desarrollo local, despues de 06. No se ejecuta automaticamente.
Al cargarlo por primera vez aumenta la caja en 1.175.000 CLP; no reinicia su saldo
inicial. Al repetirlo verifica que las ventas existentes correspondan al escenario
y no crea otro abono. Si encuentra un origen incompatible revierte toda la carga.
Las fechas de solicitud conservan la antiguedad relativa original. La autorizacion
y ejecucion se registran en el momento real de carga, sin alterar historicos.
El script termina mostrando las diez operaciones. En la interfaz, limpiar los
filtros de fecha si alguna solicitud pertenece al mes anterior.

## Comprobación
```powershell
docker ps --filter name=finanzas-postgres-local
docker exec -i finanzas-postgres-local psql -U erp_user -d erp_local -c "SELECT * FROM finanzas.v_saldo_caja;"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test-ModeloCentral.ps1
```
Las pruebas crean y eliminan sus propios contenedores efímeros; no usan el volumen.
