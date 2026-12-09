# Uso local
## Base compartida del profesor (Neon)
Completa `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` y `JWT_SECRET` en el
`.env` privado.
Mantén `DB_SSL=true`, `APP_ENV=production`, `MOCK_AUTH_ENABLED=false` e
`INTEGRATION_MODE=http` para Neon. El Compose principal inicia la API y el frontend.

```powershell
docker compose up -d --build --wait
```

El frontend sigue en localhost:8080. Con Neon, `/api/finanzas/salud` comprueba la
conexión a la base compartida `si2_22026`, esquema `finanzas`. El administrador y
las referencias de prueba están restringidos al entorno local. Mantén el archivo
fuera de Git. Los pasos de migración y seeders de esta guía corresponden a las
bases locales de desarrollo.

## Construcción con una CA de npm

Si tu red requiere una CA para npm, guarda el certificado en `.npm-ca.local` y
construye las imágenes con el secreto de BuildKit desde la raíz.

```powershell
docker build --secret id=npm_ca,src=.npm-ca.local -t finanzas-local-api ./back
docker build --secret id=npm_ca,src=.npm-ca.local -t finanzas-local-frontend ./front
docker compose up -d --no-build --wait
```

`.npm-ca.local` queda fuera de Git y se monta como secreto durante el build.

## Arranque local

Compose usa la base externa. Para recuperar una instalación local anterior,
monta el volumen existente en un contenedor PostgreSQL separado. La configuración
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

El script de pruebas aplica 01, 02, 04, 06, 08, 09, 10, 11 y 12 a una base efímera.

Para habilitar el receptor común en una base local existente, aplicar la migración 11 después de la 10:

```powershell
Get-Content -Raw -Encoding utf8 database/local/sql/11_evento_inbox.sql | docker exec -i finanzas-postgres-local psql -U erp_user -d erp_local -v ON_ERROR_STOP=1
```

La reversa `11_evento_inbox.down.sql` elimina el Inbox vacío. PostgreSQL rechaza la reversa cuando hay recepciones confirmadas para conservar su historial de idempotencia. [Receptor común](../../back/Finanzas/v2/README.md#receptor-común-de-eventos-erp)

Para habilitar los seguimientos administrativos de CRM en la base local, aplicar la migración 15 después de la 11.

```powershell
Get-Content -Raw -Encoding utf8 database/local/sql/15_seguimientos_crm.sql | docker exec -i finanzas-postgres-local psql -U erp_user -d erp_local -v ON_ERROR_STOP=1
```

La campana de Finanzas muestra los seguimientos al iniciar sesión con una cuenta de rol `ADMIN`. [Contrato de CRM](../../docs/CONTRATO_INTEGRACION_CRM.md)

Después de la 11, aplicar la migración 12 para vincular los reembolsos a sus cobros originales.

```powershell
Get-Content -Raw -Encoding utf8 database/local/sql/12_reembolsos_postventa.sql | docker exec -i finanzas-postgres-local psql -U erp_user -d erp_local -v ON_ERROR_STOP=1
```

Conciliar los `id_reembolso` duplicados antes de migrar. Conciliar también los reembolsos pendientes o ejecutados sin cobro vinculado antes de abrir nuevas reservas o aprobar egresos. La reversa requiere un historial de vínculos vacío. [Contrato de Postventa](../../docs/CONTRATO_INTEGRACION_POSTVENTA.md#límites-conocidos)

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
