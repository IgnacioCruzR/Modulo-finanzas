param([switch]$Visual)
$ErrorActionPreference='Stop'
$taskOutputEncoding=$OutputEncoding
$OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$taskRoot=Split-Path -Parent $PSScriptRoot
Push-Location $taskRoot
$taskId=[guid]::NewGuid().ToString('N').Substring(0,8)
$taskNetwork="compras-rest-qa-$taskId"
$taskPg="compras-rest-db-$taskId"
$taskApi="compras-rest-api-$taskId"
$taskMock="compras-rest-mock-$taskId"
$taskFront="compras-rest-front-$taskId"
$taskImage='finanzas-compras-rest-build'
$taskArtifacts=Join-Path $taskRoot "artifacts/compras-rest-$taskId"
function Invoke-TaskDocker {
  & docker @args
  if($LASTEXITCODE -ne 0){throw "Docker fallo: $($args[0])"}
}
function Invoke-TaskSql([string]$file) {
  Get-Content -Raw -Encoding utf8 -LiteralPath $file|& docker exec -i $taskPg psql -U erp_user -d erp_local -v ON_ERROR_STOP=1 -q
  if($LASTEXITCODE -ne 0){throw "SQL QA fallo: $file"}
}
function Wait-TaskApi {
  for($i=0;$i -lt 40;$i++){
    & docker exec $taskApi node -e "fetch('http://127.0.0.1:3000/api/finanzas/salud').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" *> $null
    if($LASTEXITCODE -eq 0){return};Start-Sleep -Seconds 1
  }
  Invoke-TaskDocker logs $taskApi
  throw 'La API QA no respondio.'
}
try {
  New-Item -ItemType Directory -Force -Path $taskArtifacts|Out-Null
  Start-Transcript -LiteralPath (Join-Path $taskArtifacts 'pruebas.log')|Out-Null
  $taskSecret=@()
  if(Test-Path '.npm-ca.local'){$taskSecret=@('--secret','id=npm_ca,src=.npm-ca.local')}
  Invoke-TaskDocker build @taskSecret --target build -t $taskImage ./back
  Invoke-TaskDocker build @taskSecret -t finanzas-compras-rest-front ./front
  # Red sin salida y sin puertos publicados; no se leen archivos .env reales.
  Invoke-TaskDocker network create --internal $taskNetwork
  Invoke-TaskDocker run -d --name $taskPg --network $taskNetwork --network-alias db --tmpfs /var/lib/postgresql/data -e POSTGRES_USER=erp_user -e POSTGRES_PASSWORD=qa-local -e POSTGRES_DB=erp_local postgres:17
  $ready=$false
  for($i=0;$i -lt 30;$i++){
    & docker exec $taskPg pg_isready -U erp_user -d erp_local *> $null
    if($LASTEXITCODE -eq 0){$ready=$true;break};Start-Sleep -Seconds 1
  }
  if(!$ready){throw 'No inicio PostgreSQL QA.'}
  foreach($file in @('01_schema.sql','02_operaciones.sql','04_cuotas.sql','06_modelo_central.sql','08_integracion_compras.sql','09_integracion_ecommerce.sql','10_notificaciones_cobro.sql','11_evento_inbox.sql','12_reembolsos_postventa.sql','13_idempotencia.sql','14_integracion_rrhh.sql')){
    Invoke-TaskSql "database/local/sql/$file"
  }
  # Historial ficticio previo a 15: la migracion debe dejarlo intacto.
  "INSERT INTO finanzas.cuenta_pagar(id_oc,monto_total,saldo_pendiente) VALUES(7001,100,100); INSERT INTO finanzas.operacion_financiera(id_cxp,monto) SELECT id_cxp,100 FROM finanzas.cuenta_pagar WHERE id_oc=7001; SELECT finanzas.decidir_operacion(currval(pg_get_serial_sequence('finanzas.operacion_financiera','id_operacion')),1,false,'Historial QA anterior');"|& docker exec -i $taskPg psql -U erp_user -d erp_local -v ON_ERROR_STOP=1 -q
  if($LASTEXITCODE -ne 0){throw 'Fallo el historial ficticio.'}
  $taskSnapshot="SELECT md5(concat((SELECT jsonb_agg(c ORDER BY id_cxp) FROM finanzas.cuenta_pagar c)::text,(SELECT jsonb_agg(o ORDER BY id_operacion) FROM finanzas.operacion_financiera o)::text,(SELECT jsonb_agg(a ORDER BY id_autorizacion) FROM finanzas.autorizacion_financiera a)::text,(SELECT jsonb_agg(m ORDER BY id_mov_fin) FROM finanzas.movimiento_financiero m)::text,(SELECT saldo_actual FROM finanzas.v_saldo_caja)::text))"
  $antes=& docker exec $taskPg psql -U erp_user -d erp_local -Atc $taskSnapshot
  Invoke-TaskSql 'database/local/sql/15_seguimientos_crm.sql'
  Invoke-TaskSql 'database/local/sql/16_integracion_compras_rest.sql'
  $despues=& docker exec $taskPg psql -U erp_user -d erp_local -Atc $taskSnapshot
  if($LASTEXITCODE -ne 0 -or $antes -ne $despues){throw 'La migracion altero el historial QA anterior.'}
  $taskMockFile=Join-Path $taskRoot 'back/tests/compras-rest.mock.cjs'
  $taskClaves=@(
    '-e', "COMPRAS_RESULTADOS_API_KEY=$([guid]::NewGuid().ToString('N'))",
    '-e', "ERP_API_KEY_COMPRAS=$([guid]::NewGuid().ToString('N'))",
    '-e', "ERP_API_KEY_ECOMMERCE=$([guid]::NewGuid().ToString('N'))"
  )
  Invoke-TaskDocker run -d --name $taskMock --network $taskNetwork --network-alias compras -e FINANZAS_TEST_ISOLATED=1 --mount "type=bind,source=$taskMockFile,target=/qa/compras-rest.mock.cjs,readonly" $taskImage node /qa/compras-rest.mock.cjs
  Invoke-TaskDocker run -d --name $taskApi --network $taskNetwork --network-alias api -e DB_HOST=db -e DB_NAME=erp_local -e DB_USER=erp_user -e DB_PASSWORD=qa-local -e DB_SSL=false -e DB_SCHEMA=finanzas -e APP_ENV=test -e API_HOST=0.0.0.0 -e JWT_SECRET=qa-only-compras-rest-local -e INTEGRATION_MODE=local-fixtures -e COMPRAS_REST_ENABLED=true -e "COMPRAS_REST_OC_PERMITIDAS=14,15,16,17,18,19,20,21,22,23,99" -e COMPRAS_REST_BASE_URL=http://compras:3100 -e COMPRAS_REST_API_KEY=qa-compras-solo-local -e OUTBOX_PUBLICADOR_ENABLED=false @taskClaves $taskImage node dist/main.js
  Wait-TaskApi
  Invoke-TaskDocker exec $taskApi mkdir -p /app/tests
  foreach($file in @('auth-helper.cjs','compras-rest.test.cjs','compras-rest.integration.cjs')){Invoke-TaskDocker cp "back/tests/$file" "${taskApi}:/app/tests/$file"}
  Invoke-TaskDocker exec $taskApi node --test /app/tests/compras-rest.test.cjs
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 $taskApi node --test /app/tests/compras-rest.integration.cjs
  Invoke-TaskDocker restart $taskApi
  Wait-TaskApi
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 -e COMPRAS_REST_TRAS_REINICIO=1 $taskApi node --test /app/tests/compras-rest.integration.cjs
  if($Visual){
    Invoke-TaskDocker build @taskSecret -f scripts/rrhh/Dockerfile.visual -t finanzas-rrhh-visual-test ./scripts/rrhh
    Invoke-TaskDocker run -d --name $taskFront --network $taskNetwork --network-alias front finanzas-compras-rest-front
    $taskVisualFile=Join-Path $taskRoot 'back/tests/compras-rest.visual.cjs'
    Invoke-TaskDocker run --rm --network $taskNetwork --shm-size=256m -e FINANZAS_TEST_ISOLATED=1 --mount "type=bind,source=$taskVisualFile,target=/qa/compras-rest.visual.cjs,readonly" --mount "type=bind,source=$taskArtifacts,target=/artifacts" finanzas-rrhh-visual-test node /qa/compras-rest.visual.cjs
  }
  @{resultado='APROBADO';fecha=(Get-Date -Format o);compras='simulador del contrato propuesto, no repositorio de Compras';base='PostgreSQL efimero erp_local';historialAnterior='sin cambios';reinicio='verificado';neon='no utilizado';visual=[bool]$Visual}|ConvertTo-Json|Set-Content -Encoding utf8 -LiteralPath (Join-Path $taskArtifacts 'resultado.json')
  Write-Output "Compras REST QA aprobada. Evidencia: $taskArtifacts"
} finally {
  $ErrorActionPreference='Continue'
  foreach($container in @($taskFront,$taskApi,$taskMock,$taskPg)){& docker rm -f $container 2>$null|Out-Null}
  & docker network rm $taskNetwork 2>$null|Out-Null
  Stop-Transcript -ErrorAction SilentlyContinue|Out-Null
  $OutputEncoding=$taskOutputEncoding
  Pop-Location
}
