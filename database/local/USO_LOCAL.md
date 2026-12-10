# Uso local

## Presentación con RRHH

Con Docker Desktop y el entorno habitual de RRHH en ejecución, Finanzas encuentra la API en `3002` y el portal en `8081`. La sesión del portal permite consultar los permisos vigentes de la cuenta. El script genera la contraseña del PostgreSQL local de Finanzas en `.env.presentacion` si falta.

Desde Finanzas, ejecutar:

```powershell
.\scripts\Iniciar-Presentacion.ps1
```

Abrir el [portal LESGO](http://localhost:8081), iniciar sesión con el correo y la contraseña de una cuenta de empleado de RRHH con acceso a Finanzas y seleccionar **Finanzas**. El portal abre [Finanzas](http://localhost:5179) con la misma sesión. El Compose de Finanzas incluye su API, su frontend y su base PostgreSQL local.

El usuario `admin` de demostración puede abrir el selector de módulos. Si lo usaste, cierra la sesión en LESGO antes de entrar a Finanzas con tu cuenta de empleado. Para consultar el correo de una cuenta habilitada, desde RRHH abre **Usuarios y roles**, filtra por **Finanzas** y marca **Mostrar solo usuarios con acceso a Finanzas**.

| Rol de la cuenta de RRHH | Resultado esperado |
| --- | --- |
| `JEFE_FINANZAS` | Puede consultar y decidir movimientos de caja. |
| `ANALISTA_FINANZAS` | Puede consultar y solicitar movimientos. |
| `ANALISTA_VENTAS` sin roles de Finanzas | Finanzas responde `403` si se usa esa sesión. |

Los cobros automáticos con tarjeta verifican su autorizador de sistema mediante `RRHH_MODULE_API_KEY` cuando RRHH ya tiene una clave para Finanzas.

Para la presentación, conservar el archivo `.env.presentacion` y las imágenes y ejecutar el siguiente comando. Docker reutiliza las imágenes locales sin descargar ni compilar.

```powershell
.\scripts\Iniciar-Presentacion.ps1 -SinCompilar
```

Si RRHH se publica en otra dirección, ajustar `RRHH_API_URL` y `RRHH_PORTAL_URL` en `.env.presentacion`. Usar una URL accesible desde el contenedor para la API y una URL accesible desde el navegador para el portal. Si cambia `PRESENTACION_FINANZAS_PORT`, ajustar también el destino de Finanzas en el portal de RRHH. Volver a compilar el frontend cuando cambie la URL que incorpora.

Para probar reembolsos entre los módulos, levanta Postventa en el mismo equipo y publica su endpoint de notificación en el puerto `5180`. El Compose apunta a ese puerto desde Docker. Si Postventa usa otro puerto, define `POSTVENTA_LOCAL_PORT` en `.env.presentacion`. [Contrato de Postventa](../../docs/CONTRATO_INTEGRACION_POSTVENTA.md#notificación-de-la-resolución)

Para detener el entorno y conservar sus datos:

```powershell
docker compose --env-file .env.presentacion stop
```
## Base compartida del profesor (Neon)
Completa `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` y `JWT_SECRET` en el
`.env` privado.
Mantén `DB_SSL=true`, `APP_ENV=production`, `MOCK_AUTH_ENABLED=false` e
`INTEGRATION_MODE=http` para Neon. Inicia la API directamente para cargar ese `.env`.

```powershell
npm.cmd run start:dev --prefix back
```

Con Neon, `/api/finanzas/salud` comprueba la
conexión a la base compartida `si2_22026`, esquema `finanzas`. El administrador y
las referencias de prueba están restringidos al entorno local. Mantén el archivo
fuera de Git. Los pasos de migración y seeders de esta guía corresponden a las
bases locales de desarrollo.

## Construcción con una CA de npm

Si tu red requiere una CA para npm, guarda el certificado en `.npm-ca.local` y
construye las imágenes con el secreto de BuildKit desde la raíz.

```powershell
docker build --secret id=npm_ca,src=.npm-ca.local -t lesgo-presentacion-api ./back
docker build --secret id=npm_ca,src=.npm-ca.local --build-arg VITE_RRHH_PORTAL_URL=http://localhost:8081 -t lesgo-presentacion-frontend ./front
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

El script de pruebas aplica 01, 02, 04, 06 y 08 a 15 a una base efímera.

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

Para actualizar una base local existente, continuar con las migraciones pendientes en orden. La 13 habilita la idempotencia financiera, la 14 habilita liquidaciones de RRHH y la 15 habilita los seguimientos administrativos de CRM. La 15 usa el Inbox de la 11, por lo que una base que ya tenga CRM puede incorporar la 13 y la 14 sin repetir la 15. Las instalaciones nuevas de presentación aplican las migraciones al crear la base. [Idempotencia US14](../../docs/IDEMPOTENCIA_US14.md) · [RRHH local](../../docs/INTEGRACION_RRHH_LOCAL.md) · [Contrato de CRM](../../docs/CONTRATO_INTEGRACION_CRM.md)

## Datos de desarrollo
```powershell
Get-Content -Raw database/local/sql/07_seeders.sql | docker exec -i finanzas-postgres-local psql -U erp_user -d erp_local -v ON_ERROR_STOP=1
```
No se ejecutan automáticamente. Crea 12 cuentas de cada tipo y, en una instalación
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
