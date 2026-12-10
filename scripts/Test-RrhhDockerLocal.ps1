param([string]$RrhhPath='D:\ProyectosTrabajo\Universidad\Lesgo-RRHH',[switch]$Mantener)
$ErrorActionPreference='Stop'
$taskRoot=Split-Path -Parent $PSScriptRoot
Push-Location $taskRoot
$taskId=[guid]::NewGuid().ToString('N').Substring(0,8)
$taskDir=Join-Path $taskRoot "artifacts/rrhh-docker-$taskId"
$taskFinProject="finanzas-qa-$taskId"
$taskHrProject="rrhh-qa-$taskId"
$taskKeep=$false
$taskFinFile=Join-Path $taskDir 'finanzas.yaml'
$taskHrFile=Join-Path $taskDir 'rrhh.yaml'
$taskEnv=Join-Path $taskDir 'qa.env'
function Invoke-TaskDocker {
  & docker @args
  if($LASTEXITCODE -ne 0){throw "Docker falló: $($args[0])"}
}
function Invoke-TaskCompose([string]$module,[string[]]$arguments){
  $project=if($module -eq 'finanzas'){$taskFinProject}else{$taskHrProject}
  $file=if($module -eq 'finanzas'){$taskFinFile}else{$taskHrFile}
  Invoke-TaskDocker compose --env-file $taskEnv -p $project -f $file @arguments
}
function Invoke-TaskSql([string]$container,[string]$file){
  Get-Content -Raw -Encoding UTF8 -LiteralPath $file | & docker exec -i $container psql -U erp_user -d erp_local -v ON_ERROR_STOP=1 -q
  if($LASTEXITCODE -ne 0){throw "SQL QA falló: $file"}
}
try{
  $occupied=Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue|Where-Object {$_.LocalPort -in @(3180,3002,8080,15435)}
  if($occupied){throw 'Hay puertos ocupados (3180, 3002, 8080 o 15435). No se detuvo ningún servicio existente.'}
  & powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test-Rrhh.ps1 -RrhhPath $RrhhPath -SoloConstruir
  if($LASTEXITCODE -ne 0){throw 'Falló la construcción de las imágenes de prueba.'}
  New-Item -ItemType Directory -Path $taskDir -Force|Out-Null
  ''|Set-Content -LiteralPath $taskEnv -Encoding ascii
  $taskKey=('qa-local-finanzas-'+$taskId).PadRight(64,'x')
  @"
services:
  db:
    image: postgres:17
    environment:
      POSTGRES_DB: erp_local
      POSTGRES_USER: erp_user
      POSTGRES_PASSWORD: qa-local
    tmpfs: ["/var/lib/postgresql/data"]
  api:
    image: finanzas-central-test-api
    environment:
      DB_HOST: db
      DB_PORT: 5432
      DB_NAME: erp_local
      DB_USER: erp_user
      DB_PASSWORD: qa-local
      DB_SSL: "false"
      DB_SCHEMA: finanzas
      APP_ENV: local
      JWT_SECRET: qa-only-finanzas-local
      INTEGRATION_MODE: local-fixtures
      API_HOST: 0.0.0.0
      RRHH_ENABLED: "true"
      RRHH_BASE_URL: http://host.docker.internal:3002
      RRHH_USERNAME: admin
      RRHH_PASSWORD: admin123
      RRHH_MODULE_API_KEY: $taskKey
      RRHH_AUTORIZADORES_MAP: '{"1":42}'
      RRHH_RESULTADOS_ENABLED: "true"
      OUTBOX_PUBLICADOR_ENABLED: "true"
      OUTBOX_INTERVALO_MS: 500
    extra_hosts: ["host.docker.internal:host-gateway"]
    ports: ["127.0.0.1:3180:3000"]
  frontend:
    image: finanzas-visual-front
    ports: ["127.0.0.1:8080:80"]
"@|Set-Content -LiteralPath $taskFinFile -Encoding utf8
  @"
services:
  db:
    image: postgres:17
    environment:
      POSTGRES_DB: erp_local
      POSTGRES_USER: erp_user
      POSTGRES_PASSWORD: qa-local
    tmpfs: ["/var/lib/postgresql/data"]
    ports: ["127.0.0.1:15435:5432"]
  backend:
    image: finanzas-rrhh-source-test
    environment:
      PGHOST: db
      PGPORT: 5432
      PGDATABASE: erp_local
      PGUSER: erp_user
      PGPASSWORD: qa-local
      PGSSLMODE: disable
      JWT_SECRET: qa-only-rrhh-local
      MODULE_API_KEYS: '{"finanzas":"$taskKey"}'
      PORT: 3000
    ports: ["127.0.0.1:3002:3000"]
"@|Set-Content -LiteralPath $taskHrFile -Encoding utf8
  Invoke-TaskCompose finanzas @('up','-d','db')
  Invoke-TaskCompose rrhh @('up','-d','db')
  $taskFinDb=Invoke-TaskCompose finanzas @('ps','-q','db')
  $taskHrDb=Invoke-TaskCompose rrhh @('ps','-q','db')
  foreach($container in @($taskFinDb,$taskHrDb)){
    $ready=$false
    for($i=0;$i -lt 30;$i++){
      & docker exec $container pg_isready -U erp_user -d erp_local *> $null
      if($LASTEXITCODE -eq 0){$ready=$true;break};Start-Sleep -Seconds 1
    }
    if(!$ready){throw 'No inició una base de datos QA.'}
  }
  foreach($file in @('01_schema.sql','02_operaciones.sql','04_cuotas.sql','06_modelo_central.sql','08_integracion_compras.sql','09_integracion_ecommerce.sql','10_notificaciones_cobro.sql','11_evento_inbox.sql','12_reembolsos_postventa.sql','13_idempotencia.sql','14_integracion_rrhh.sql','17_outbox_reservas.sql')){
    Invoke-TaskSql $taskFinDb "database/local/sql/$file"
  }
  foreach($file in @('01_create_rrhh_schema.sql','03_usuario.sql','07_liquidacion.sql','08_liquidacion_evento_financiero.sql')){Invoke-TaskSql $taskHrDb (Join-Path $RrhhPath "sql/$file")}
  Invoke-TaskSql $taskHrDb 'back/tests/rrhh.fixture.sql'
  Invoke-TaskCompose rrhh @('up','-d','backend')
  Invoke-TaskCompose finanzas @('up','-d','api','frontend')
  $taskApi=Invoke-TaskCompose finanzas @('ps','-q','api')
  $taskHr=Invoke-TaskCompose rrhh @('ps','-q','backend')
  foreach($container in @($taskApi,$taskHr)){
    $ready=$false
    for($i=0;$i -lt 45;$i++){
      & docker exec $container node -e "fetch('http://127.0.0.1:3000/').then(()=>process.exit(0)).catch(()=>process.exit(1))" *> $null
      if($LASTEXITCODE -eq 0){$ready=$true;break};Start-Sleep -Seconds 1
    }
    if(!$ready){Invoke-TaskDocker logs $container;throw 'Una API no inició.'}
  }
  $finNetworks=(& docker inspect $taskApi|ConvertFrom-Json).NetworkSettings.Networks.PSObject.Properties.Name
  $hrNetworks=(& docker inspect $taskHr|ConvertFrom-Json).NetworkSettings.Networks.PSObject.Properties.Name
  if(@($finNetworks|Where-Object {$_ -in $hrNetworks}).Count -ne 0){throw 'La prueba exige redes separadas sin conexiones compartidas.'}
  Invoke-TaskDocker exec $taskApi node -e "fetch('http://host.docker.internal:3002/hr/liquidaciones?estado=aprobada').then(r=>{console.log('Finanzas -> host.docker.internal:3002: HTTP '+r.status);process.exit(r.status===401?0:1)}).catch(e=>{console.error(e.message);process.exit(1)})"
  Invoke-TaskDocker exec $taskApi mkdir -p /app/tests
  foreach($file in @('auth-helper.cjs','rrhh.integration.cjs')){Invoke-TaskDocker cp "back/tests/$file" "${taskApi}:/app/tests/$file"}
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 -e RRHH_TEST_DB_HOST=host.docker.internal $taskApi node --test /app/tests/rrhh.integration.cjs
  Invoke-TaskDocker restart $taskApi
  $ready=$false
  for($i=0;$i -lt 30;$i++){
    & docker exec $taskApi node -e "fetch('http://127.0.0.1:3000/api/finanzas/salud').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" *> $null
    if($LASTEXITCODE -eq 0){$ready=$true;break};Start-Sleep -Seconds 1
  }
  if(!$ready){throw 'Finanzas no respondió después de reiniciar.'}
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 -e RRHH_TRAS_REINICIO=1 -e RRHH_TEST_DB_HOST=host.docker.internal $taskApi node --test /app/tests/rrhh.integration.cjs
  # Restaura únicamente el cambio artificial de fuente usado por la prueba negativa.
  'UPDATE rrhh.liquidacion SET monto_liquido=100 WHERE id_liquidacion=506;'|& docker exec -i $taskHrDb psql -U erp_user -d erp_local -v ON_ERROR_STOP=1 -q
  if($LASTEXITCODE -ne 0){throw 'No se pudo restaurar el fixture QA.'}
  Invoke-TaskCompose finanzas @('ps')
  Invoke-TaskCompose rrhh @('ps')
  @{
    resultado='APROBADO';topologia='dos proyectos Compose y dos redes sin red compartida';
    finanzasUrl='http://localhost:3180';frontendUrl='http://localhost:8080';rrhhUrl='http://localhost:3002';
    conexionDesdeFinanzas='http://host.docker.internal:3002';redFinanzas=$finNetworks;redRrhh=$hrNetworks;
    composeFinanzas=$taskFinFile;composeRrhh=$taskHrFile;proyectoFinanzas=$taskFinProject;proyectoRrhh=$taskHrProject;
    datos='ficticios';neon='no utilizado'
  }|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $taskDir 'resultado.json') -Encoding utf8
  $taskKeep=[bool]$Mantener
  Write-Output "PRUEBA APROBADA: Compose separados, RRHH por puerto 3002 del host. Evidencia: $taskDir"
  if($taskKeep){Write-Output 'Contenedores QA conservados. Finanzas: http://localhost:8080 (admin / Admin123!). No usan Neon.'}
}finally{
  $ErrorActionPreference='Continue'
  if(!$taskKeep -and (Test-Path -LiteralPath $taskEnv)){
    if(Test-Path -LiteralPath $taskFinFile){& docker compose --env-file $taskEnv -p $taskFinProject -f $taskFinFile down 2>$null|Out-Null}
    if(Test-Path -LiteralPath $taskHrFile){& docker compose --env-file $taskEnv -p $taskHrProject -f $taskHrFile down 2>$null|Out-Null}
  }
  Pop-Location
}
