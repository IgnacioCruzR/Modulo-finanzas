param([string]$RrhhPath = 'D:\ProyectosTrabajo\Universidad\Lesgo-RRHH',[switch]$Visual,[switch]$SoloConstruir)
$ErrorActionPreference='Stop'
$taskRoot=Split-Path -Parent $PSScriptRoot
Push-Location $taskRoot
$taskId=[guid]::NewGuid().ToString('N').Substring(0,8)
$taskNetwork="finanzas-rrhh-net-$taskId"
$taskPg="finanzas-rrhh-db-$taskId"
$taskApi="finanzas-rrhh-api-$taskId"
$taskHr="finanzas-rrhh-source-$taskId"
$taskFront="finanzas-rrhh-front-$taskId"
$taskCopy=Join-Path $env:TEMP "finanzas-rrhh-source-$taskId"
$taskKey=('qa-finanzas-rrhh-' + $taskId).PadRight(64,'x')
function Invoke-TaskDocker {
  & docker @args
  if($LASTEXITCODE -ne 0){throw "Docker falló: $($args[0])"}
}
function Invoke-TaskSql([string]$file) {
  Get-Content -Raw -Encoding UTF8 -LiteralPath $file | & docker exec -i $taskPg psql -U erp_user -d erp_local -v ON_ERROR_STOP=1 -q
  if($LASTEXITCODE -ne 0){throw "Falló SQL aislado: $file"}
}
try {
  # Copia explícita: no .env, Git, node_modules, ni SQL de prueba propio de RRHH.
  New-Item -ItemType Directory -Path "$taskCopy/backend","$taskCopy/frontend" -Force | Out-Null
  foreach($file in @('package.json','package-lock.json')) { Copy-Item -LiteralPath (Join-Path $RrhhPath $file) -Destination $taskCopy }
  foreach($file in @('package.json','tsconfig.json','tsconfig.build.json','nest-cli.json')) {
    Copy-Item -LiteralPath (Join-Path $RrhhPath "backend/$file") -Destination "$taskCopy/backend"
  }
  Copy-Item -LiteralPath (Join-Path $RrhhPath 'backend/src') -Destination "$taskCopy/backend/src" -Recurse
  Copy-Item -LiteralPath (Join-Path $RrhhPath 'frontend/package.json') -Destination "$taskCopy/frontend/package.json"
  $taskSecret=@()
  if(Test-Path '.npm-ca.local'){$taskSecret=@('--secret','id=npm_ca,src=.npm-ca.local')}
  Invoke-TaskDocker build @taskSecret -f scripts/rrhh/Dockerfile -t finanzas-rrhh-source-test $taskCopy
  Invoke-TaskDocker build @taskSecret -t finanzas-central-test-api ./back
  if($SoloConstruir){Invoke-TaskDocker build @taskSecret -t finanzas-visual-front ./front;return}
  Invoke-TaskDocker network create --internal $taskNetwork
  Invoke-TaskDocker run -d --name $taskPg --network $taskNetwork --network-alias db --tmpfs /var/lib/postgresql/data -e POSTGRES_USER=erp_user -e POSTGRES_PASSWORD=qa-local -e POSTGRES_DB=erp_local postgres:17
  $ready=$false
  for($i=0;$i -lt 30;$i++){
    & docker exec $taskPg pg_isready -U erp_user -d erp_local *> $null
    if($LASTEXITCODE -eq 0){$ready=$true;break}; Start-Sleep -Seconds 1
  }
  if(!$ready){throw 'PostgreSQL QA no inició.'}
  foreach($file in @('01_schema.sql','02_operaciones.sql','04_cuotas.sql','06_modelo_central.sql','08_integracion_compras.sql','09_integracion_ecommerce.sql','10_notificaciones_cobro.sql','11_evento_inbox.sql','12_reembolsos_postventa.sql','13_idempotencia.sql','14_integracion_rrhh.sql','17_outbox_reservas.sql')) {
    Invoke-TaskSql "database/local/sql/$file"
  }
  foreach($file in @('01_create_rrhh_schema.sql','03_usuario.sql','07_liquidacion.sql','08_liquidacion_evento_financiero.sql')) {Invoke-TaskSql (Join-Path $RrhhPath "sql/$file")}
  Invoke-TaskSql 'back/tests/rrhh.fixture.sql'
  $taskKeys=@{finanzas=$taskKey}|ConvertTo-Json -Compress
  "MODULE_API_KEYS=$taskKeys" | Set-Content -LiteralPath "$taskCopy/rrhh-qa.env" -Encoding ascii
  @("RRHH_MODULE_API_KEY=$taskKey",'RRHH_AUTORIZADORES_MAP={"1":42}') | Set-Content -LiteralPath "$taskCopy/finanzas-qa.env" -Encoding ascii
  Invoke-TaskDocker run -d --name $taskHr --network $taskNetwork --network-alias rrhh --env-file "$taskCopy/rrhh-qa.env" -e PGHOST=db -e PGPORT=5432 -e PGDATABASE=erp_local -e PGUSER=erp_user -e PGPASSWORD=qa-local -e PGSSLMODE=disable -e PORT=3000 -e JWT_SECRET=qa-only-rrhh-isolated finanzas-rrhh-source-test
  Invoke-TaskDocker run -d --name $taskApi --network $taskNetwork --network-alias api --env-file "$taskCopy/finanzas-qa.env" -e DB_HOST=db -e DB_PORT=5432 -e DB_NAME=erp_local -e DB_USER=erp_user -e DB_PASSWORD=qa-local -e DB_SSL=false -e DB_SCHEMA=finanzas -e APP_ENV=local -e INTEGRATION_MODE=local-fixtures -e API_HOST=0.0.0.0 -e RRHH_ENABLED=true -e RRHH_BASE_URL=http://rrhh:3000 -e RRHH_USERNAME=admin -e RRHH_PASSWORD=admin123 -e RRHH_RESULTADOS_ENABLED=true -e OUTBOX_PUBLICADOR_ENABLED=true -e OUTBOX_INTERVALO_MS=500 finanzas-central-test-api
  foreach($container in @($taskHr,$taskApi)) {
    $ready=$false
    $path=if($container -eq $taskApi){'/api/finanzas/salud'}else{'/'}
    for($i=0;$i -lt 45;$i++) {
      & docker exec $container node -e "fetch('http://127.0.0.1:3000$path').then(()=>process.exit(0)).catch(()=>process.exit(1))" *> $null
      if($LASTEXITCODE -eq 0){$ready=$true;break}; Start-Sleep -Seconds 1
    }
    if(!$ready){Invoke-TaskDocker logs $container;throw 'Una API aislada no inició.'}
  }
  if($Visual){
    Invoke-TaskDocker build @taskSecret -t finanzas-visual-front ./front
    Invoke-TaskDocker build @taskSecret -f scripts/rrhh/Dockerfile.visual -t finanzas-rrhh-visual-test ./scripts/rrhh
    Invoke-TaskDocker run -d --name $taskFront --network $taskNetwork --network-alias front finanzas-visual-front
    $taskArtifacts=Join-Path $taskRoot "artifacts/rrhh-visual-$taskId"
    New-Item -ItemType Directory -Path $taskArtifacts -Force | Out-Null
    $taskVisualTest=Join-Path $taskRoot 'back/tests/rrhh.visual.cjs'
    Invoke-TaskDocker run --rm --network $taskNetwork --shm-size=256m -e FINANZAS_VISUAL_ISOLATED=1 --mount "type=bind,source=$taskVisualTest,target=/tests/rrhh.visual.cjs,readonly" --mount "type=bind,source=$taskArtifacts,target=/artifacts" finanzas-rrhh-visual-test
    Write-Output "Capturas y comprobación: $taskArtifacts"
    return
  }
  Invoke-TaskDocker exec $taskApi mkdir -p /app/tests
  foreach($file in @('auth-helper.cjs','rrhh.integration.cjs')) {Invoke-TaskDocker cp "back/tests/$file" "${taskApi}:/app/tests/$file"}
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 $taskApi node --test /app/tests/rrhh.integration.cjs
  Invoke-TaskDocker restart $taskApi
  $ready=$false
  for($i=0;$i -lt 30;$i++) {
    & docker exec $taskApi node -e "fetch('http://127.0.0.1:3000/api/finanzas/salud').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" *> $null
    if($LASTEXITCODE -eq 0){$ready=$true;break}; Start-Sleep -Seconds 1
  }
  if(!$ready){throw 'Finanzas no inició después del reinicio.'}
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 -e RRHH_TRAS_REINICIO=1 $taskApi node --test /app/tests/rrhh.integration.cjs
  Write-Output 'Integración verificada con el código real de RRHH y datos ficticios. Sin modificar el repositorio de RRHH ni Neon.'
} finally {
  $ErrorActionPreference='Continue'
  & docker rm -f $taskFront $taskApi $taskHr $taskPg 2>$null | Out-Null
  & docker network rm $taskNetwork 2>$null | Out-Null
  if(Test-Path -LiteralPath $taskCopy) {
    $taskResolved=(Resolve-Path -LiteralPath $taskCopy).Path
    $taskExpected=[System.IO.Path]::GetFullPath((Join-Path $env:TEMP "finanzas-rrhh-source-$taskId"))
    if($taskResolved -eq $taskExpected -and (Split-Path $taskResolved -Leaf) -eq "finanzas-rrhh-source-$taskId") {
      Remove-Item -LiteralPath $taskResolved -Recurse -Force
    }
  }
  Pop-Location
}
