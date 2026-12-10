$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
Push-Location $taskRoot
$taskId = [guid]::NewGuid().ToString('N').Substring(0, 8)
$taskJwt = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$taskNetwork = "finanzas-qa-net-$taskId"
$taskPg = "finanzas-qa-pg-$taskId"
$taskApi = "finanzas-qa-api-$taskId"
$taskApiImage = 'finanzas-central-test-api'
$taskFrontImage = 'finanzas-central-test-front'
function Invoke-TaskDocker {
  & docker @args
  if ($LASTEXITCODE -ne 0) { throw "Docker falló: $($args[0])" }
}
function Invoke-TaskSql($database, $file) {
  Get-Content -Raw -Encoding UTF8 -LiteralPath $file | & docker exec -i $taskPg psql -U erp_user -d $database -v ON_ERROR_STOP=1 -q
  if ($LASTEXITCODE -ne 0) { throw "SQL falló: $file" }
}
try {
  $taskSecret = @()
  if (Test-Path -LiteralPath '.npm-ca.local') { $taskSecret = @('--secret', 'id=npm_ca,src=.npm-ca.local') }
  Invoke-TaskDocker build @taskSecret -t $taskApiImage ./back
  Invoke-TaskDocker build @taskSecret --target build -t $taskFrontImage ./front
  Invoke-TaskDocker network create --internal $taskNetwork
  Invoke-TaskDocker run -d --name $taskPg --network $taskNetwork --network-alias db --tmpfs /var/lib/postgresql/data -e POSTGRES_USER=erp_user -e POSTGRES_PASSWORD=qa-local -e POSTGRES_DB=erp_local postgres:17
  $taskReady = $false
  for ($attempt=0; $attempt -lt 30; $attempt++) {
    & docker exec $taskPg pg_isready -U erp_user -d erp_local *> $null
    if ($LASTEXITCODE -eq 0) { $taskReady=$true; break }
    Start-Sleep -Seconds 1
  }
  if (!$taskReady) { throw 'PostgreSQL de pruebas no inició.' }
  foreach ($file in @('01_schema.sql','02_operaciones.sql','04_cuotas.sql')) { Invoke-TaskSql erp_local "database/local/sql/$file" }
  Invoke-TaskSql erp_local 'back/tests/legacy_fixture.sql'
  # Copia independiente para probar que un preflight fallido revierte todo.
  Invoke-TaskDocker exec $taskPg createdb -U erp_user -T erp_local preflight_qa
  "INSERT INTO finanzas.pago(id_cxp,tipo_operacion,monto,metodo_pago) VALUES(1,'proveedor',1,'simulado'); SELECT finanzas.decidir_pago(currval(pg_get_serial_sequence('finanzas.pago','id_pago')),1,true);" | & docker exec -i $taskPg psql -U erp_user -d preflight_qa -v ON_ERROR_STOP=1 -q
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo preparar el caso aprobado.' }
  $ErrorActionPreference = 'Continue'
  $taskFailure = Get-Content -Raw database/local/sql/06_modelo_central.sql | & docker exec -i $taskPg psql -U erp_user -d preflight_qa -v ON_ERROR_STOP=1 2>&1
  $taskExit = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($taskExit -eq 0 -or ($taskFailure -join ' ') -notmatch 'aprobados sin ejecutar') { throw 'El preflight no bloqueó el pago aprobado.' }
  # Verifica que la migración fallida conserve el nombre y los cinco pagos originales del caso.
  $taskCount = & docker exec $taskPg psql -U erp_user -d preflight_qa -Atc 'SELECT count(*) FROM finanzas.pago'
  if ($taskCount -ne '5') { throw 'El rollback del preflight no conservó los datos.' }
  Invoke-TaskSql erp_local 'database/local/sql/06_modelo_central.sql'
  # 08 es aditiva: se comprueba ida, reversa e ida sobre una copia antes de aplicarla.
  Invoke-TaskDocker exec $taskPg createdb -U erp_user -T erp_local migracion08_qa
  foreach ($file in @('08_integracion_compras.sql','08_integracion_compras.down.sql','08_integracion_compras.sql')) { Invoke-TaskSql migracion08_qa "database/local/sql/$file" }
  Invoke-TaskSql erp_local 'database/local/sql/08_integracion_compras.sql'
  # 09 es aditiva sobre 08: misma comprobación de ida, reversa e ida sobre una copia.
  Invoke-TaskDocker exec $taskPg createdb -U erp_user -T erp_local migracion09_qa
  foreach ($file in @('09_integracion_ecommerce.sql','09_integracion_ecommerce.down.sql','09_integracion_ecommerce.sql')) { Invoke-TaskSql migracion09_qa "database/local/sql/$file" }
  Invoke-TaskSql erp_local 'database/local/sql/09_integracion_ecommerce.sql'
  # 10 solo reemplaza funciones: ida, reversa e ida sobre una copia con 09.
  Invoke-TaskDocker exec $taskPg createdb -U erp_user -T erp_local migracion10_qa
  foreach ($file in @('10_notificaciones_cobro.sql','10_notificaciones_cobro.down.sql','10_notificaciones_cobro.sql')) { Invoke-TaskSql migracion10_qa "database/local/sql/$file" }
  Invoke-TaskSql erp_local 'database/local/sql/10_notificaciones_cobro.sql'
  Invoke-TaskDocker exec $taskPg createdb -U erp_user -T erp_local migracion11_qa
  foreach ($file in @('11_evento_inbox.sql','11_evento_inbox.down.sql','11_evento_inbox.sql')) { Invoke-TaskSql migracion11_qa "database/local/sql/$file" }
  Invoke-TaskSql erp_local 'database/local/sql/11_evento_inbox.sql'
  Invoke-TaskDocker exec $taskPg createdb -U erp_user -T erp_local migracion12_qa
  foreach ($file in @('12_reembolsos_postventa.sql','12_reembolsos_postventa.down.sql','12_reembolsos_postventa.sql')) { Invoke-TaskSql migracion12_qa "database/local/sql/$file" }
  Invoke-TaskSql erp_local 'database/local/sql/12_reembolsos_postventa.sql'
  Invoke-TaskDocker exec $taskPg createdb -U erp_user -T erp_local migracion13_qa
  foreach ($file in @('13_idempotencia.sql','13_idempotencia.down.sql','13_idempotencia.sql')) { Invoke-TaskSql migracion13_qa "database/local/sql/$file" }
  Invoke-TaskSql erp_local 'database/local/sql/13_idempotencia.sql'
  Invoke-TaskSql erp_local 'database/local/sql/14_integracion_rrhh.sql'
  Invoke-TaskSql erp_local 'database/local/sql/17_outbox_reservas.sql'
  Invoke-TaskSql erp_local 'database/local/sql/18_postventa_validacion.sql'
  Invoke-TaskDocker exec $taskPg createdb -U erp_user -T erp_local outbox_qa
  Invoke-TaskDocker exec $taskPg createdb -U erp_user -T erp_local postventa_sso_qa
  Invoke-TaskDocker run -d --name $taskApi --network $taskNetwork -e DB_HOST=db -e DB_PORT=5432 -e DB_NAME=erp_local -e DB_USER=erp_user -e DB_PASSWORD=qa-local -e DB_SCHEMA=finanzas -e APP_ENV=local -e MOCK_AUTH_ENABLED=true -e INTEGRATION_MODE=local-fixtures -e INTEGRATION_REEMBOLSO_ADAPTER=http-bridge -e INTEGRATION_REEMBOLSO_URL=http://127.0.0.1:3081/api/postventa/reembolsos -e "JWT_SECRET=$taskJwt" -e ECOMMERCE_AUTORIZADOR_ID=1 -e API_HOST=0.0.0.0 -e OUTBOX_PUBLICADOR_ENABLED=true -e OUTBOX_INTERVALO_MS=500 -e OUTBOX_ESPERA_BASE_MS=100 -e 'OUTBOX_POSTVENTA_URL=http://127.0.0.1:3081/api/postventa/reembolsos/{id_reembolso}/notificacion-finanzas' $taskApiImage
  $taskReady=$false
  for ($attempt=0; $attempt -lt 30; $attempt++) {
    & docker exec $taskApi node -e "fetch('http://127.0.0.1:3000/api/finanzas/salud').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" *> $null
    if ($LASTEXITCODE -eq 0) { $taskReady=$true; break }
    Start-Sleep -Seconds 1
  }
  if (!$taskReady) { throw 'La API de pruebas no inició.' }
  Invoke-TaskDocker exec $taskApi mkdir -p /app/tests
  Invoke-TaskDocker cp back/tests/outbox.integration.cjs "${taskApi}:/app/tests/outbox.integration.cjs"
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 -e DB_NAME=outbox_qa $taskApi node --test /app/tests/outbox.integration.cjs
  Invoke-TaskDocker cp back/tests/auth-helper.cjs "${taskApi}:/app/tests/auth-helper.cjs"
  Invoke-TaskDocker cp back/tests/auth.integration.cjs "${taskApi}:/app/tests/auth.integration.cjs"
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 $taskApi node --test /app/tests/auth.integration.cjs
  Invoke-TaskDocker cp back/tests/postventa-qa.cjs "${taskApi}:/app/tests/postventa-qa.cjs"
  Invoke-TaskDocker exec -d -e FINANZAS_TEST_ISOLATED=1 $taskApi node /app/tests/postventa-qa.cjs
  Invoke-TaskDocker cp back/tests/token-qa.cjs "${taskApi}:/app/tests/token-qa.cjs"
  $taskToken = Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 $taskApi node /app/tests/token-qa.cjs
  $taskTokenEnv = "FINANZAS_TEST_TOKEN=$taskToken"
  Invoke-TaskDocker cp back/tests/central.integration.cjs "${taskApi}:/app/tests/central.integration.cjs"
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 -e $taskTokenEnv $taskApi node --test /app/tests/central.integration.cjs
  Invoke-TaskDocker cp back/tests/eventos-distribucion.integration.cjs "${taskApi}:/app/tests/eventos-distribucion.integration.cjs"
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 -e $taskTokenEnv $taskApi node --test /app/tests/eventos-distribucion.integration.cjs
  Invoke-TaskDocker cp back/tests/postventa.integration.cjs "${taskApi}:/app/tests/postventa.integration.cjs"
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 -e DB_NAME=postventa_sso_qa $taskApi node --test /app/tests/postventa.integration.cjs
  Invoke-TaskDocker cp back/tests/eventos-migracion.integration.cjs "${taskApi}:/app/tests/eventos-migracion.integration.cjs"
  Invoke-TaskDocker cp database/local/sql "${taskApi}:/tmp/us13-sql"
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 -e FINANZAS_TEST_SQL_DIR=/tmp/us13-sql $taskApi node --test /app/tests/eventos-migracion.integration.cjs
  Invoke-TaskDocker cp back/tests/idempotencia.integration.cjs "${taskApi}:/app/tests/idempotencia.integration.cjs"
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 $taskApi node --test /app/tests/idempotencia.integration.cjs
  # Reinicio real del proceso NestJS: la recepción no puede depender de memoria.
  Invoke-TaskDocker restart $taskApi
  $taskReady=$false
  for ($attempt=0; $attempt -lt 30; $attempt++) {
    & docker exec $taskApi node -e "fetch('http://127.0.0.1:3000/api/finanzas/salud').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" *> $null
    if ($LASTEXITCODE -eq 0) { $taskReady=$true; break }
    Start-Sleep -Seconds 1
  }
  if (!$taskReady) { throw 'La API no respondió después del reinicio.' }
  Invoke-TaskDocker exec -d -e FINANZAS_TEST_ISOLATED=1 $taskApi node /app/tests/postventa-qa.cjs
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 -e US14_TRAS_REINICIO=1 $taskApi node --test /app/tests/idempotencia.integration.cjs
  Invoke-TaskDocker run --rm --network $taskNetwork -e "FINANZAS_TEST_API=http://${taskApi}:3000" $taskFrontImage sh -c 'node_modules/.bin/esbuild src/features/payments/cash.api.ts --bundle --platform=node --format=cjs --outfile=/tmp/cash-client.cjs && node_modules/.bin/esbuild src/shared/services/api/client.ts --bundle --platform=node --format=cjs --outfile=/tmp/auth-client.cjs && node --test tests/cash-date.cjs tests/central-flow.cjs tests/auth-client.cjs'
  Invoke-TaskSql erp_local 'database/local/sql/07_seeders.sql'
  $taskBefore = & docker exec $taskPg psql -U erp_user -d erp_local -Atc "SELECT (SELECT count(*) FROM finanzas.operacion_financiera)||':'||saldo_actual FROM finanzas.v_saldo_caja"
  Invoke-TaskSql erp_local 'database/local/sql/07_seeders.sql'
  $taskAfter = & docker exec $taskPg psql -U erp_user -d erp_local -Atc "SELECT (SELECT count(*) FROM finanzas.operacion_financiera)||':'||saldo_actual FROM finanzas.v_saldo_caja"
  if ($taskBefore -ne $taskAfter) { throw 'El seeder no fue repetible.' }
  $taskBalanceBefore = & docker exec $taskPg psql -U erp_user -d erp_local -Atc 'SELECT saldo_actual FROM finanzas.v_saldo_caja'
  Invoke-TaskSql erp_local 'seeders_finanzas.sql'
  $taskBalanceAfter = & docker exec $taskPg psql -U erp_user -d erp_local -Atc 'SELECT saldo_actual FROM finanzas.v_saldo_caja'
  if (([decimal]::Parse($taskBalanceAfter,[cultureinfo]::InvariantCulture) - [decimal]::Parse($taskBalanceBefore,[cultureinfo]::InvariantCulture)) -ne 1175000) { throw 'El escenario de Tomas no coincide con los abonos originales.' }
  $taskBefore = & docker exec $taskPg psql -U erp_user -d erp_local -Atc "SELECT (SELECT count(*) FROM finanzas.operacion_financiera)||':'||saldo_actual FROM finanzas.v_saldo_caja"
  Invoke-TaskSql erp_local 'seeders_finanzas.sql'
  $taskAfter = & docker exec $taskPg psql -U erp_user -d erp_local -Atc "SELECT (SELECT count(*) FROM finanzas.operacion_financiera)||':'||saldo_actual FROM finanzas.v_saldo_caja"
  if ($taskBefore -ne $taskAfter) { throw 'El escenario de Tomas duplico operaciones o cambio el saldo al repetirse.' }
  Invoke-TaskDocker cp back/tests/tomas-seed.integration.cjs "${taskApi}:/app/tests/tomas-seed.integration.cjs"
  Invoke-TaskDocker cp back/tests/tomas-seed.expected.json "${taskApi}:/app/tests/tomas-seed.expected.json"
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 -e $taskTokenEnv $taskApi node --test /app/tests/tomas-seed.integration.cjs
  Invoke-TaskDocker run --rm --network $taskNetwork -e "FINANZAS_TEST_API=http://${taskApi}:3000" -e $taskTokenEnv $taskFrontImage sh -c 'node_modules/.bin/esbuild src/features/payments/cash.api.ts --bundle --platform=node --format=cjs --outfile=/tmp/cash-client.cjs && node --test tests/tomas-seed-query.cjs'
  # El reinicio de la API para CRM también detiene el simulador de Postventa.
  Invoke-TaskDocker cp back/tests/crm.integration.cjs "${taskApi}:/app/tests/crm.integration.cjs"
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 -e CRM_SIN_MIGRACION=1 $taskApi node --test /app/tests/crm.integration.cjs
  Invoke-TaskSql erp_local 'database/local/sql/15_seguimientos_crm.sql'
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 $taskApi node --test /app/tests/crm.integration.cjs
  Invoke-TaskDocker restart $taskApi
  $taskReady=$false
  for ($attempt=0; $attempt -lt 30; $attempt++) {
    & docker exec $taskApi node -e "fetch('http://127.0.0.1:3000/api/finanzas/salud').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" *> $null
    if ($LASTEXITCODE -eq 0) { $taskReady=$true; break }
    Start-Sleep -Seconds 1
  }
  if (!$taskReady) { throw 'La API no respondió al reiniciar para la prueba de CRM.' }
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 -e CRM_TRAS_REINICIO=1 $taskApi node --test /app/tests/crm.integration.cjs
  Write-Output 'Pruebas completadas: migración, API, cliente React, concurrencia y seed repetible.'
}
finally {
  $ErrorActionPreference = 'Continue'
  & docker rm -f $taskApi $taskPg 2>$null | Out-Null
  & docker network rm $taskNetwork 2>$null | Out-Null
  Pop-Location
}
