param([string]$ComprasPath='D:\ProyectosTrabajo\Universidad\compras_SI2',
  [ValidateRange(1024,65535)][int]$PuertoApiFinanzas=3002,
  [ValidateRange(1024,65535)][int]$PuertoApiCompras=3181,
  [ValidateRange(1024,65535)][int]$PuertoFrontend=8180,
  [switch]$Mantener)
$ErrorActionPreference='Stop'
$taskOutputEncoding=$OutputEncoding
$OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$taskRoot=Split-Path -Parent $PSScriptRoot
Push-Location $taskRoot
$taskId=[guid]::NewGuid().ToString('N').Substring(0,8)
$taskArtifacts=Join-Path $taskRoot "artifacts/compras-reales-$taskId"
$taskCopy=Join-Path $taskArtifacts 'backend-compras'
$taskFinanceProject="compras-real-fin-$taskId"
$taskComprasProject="compras-real-fuente-$taskId"
$taskFinanceFile=Join-Path $taskArtifacts 'finanzas.yaml'
$taskComprasFile=Join-Path $taskArtifacts 'compras.yaml'
$taskEnv=Join-Path $taskArtifacts 'qa.env'
$taskKeep=$false
function Invoke-TaskDocker {
  & docker @args
  if($LASTEXITCODE -ne 0){throw "Docker fallo: $($args[0])"}
}
function Invoke-TaskCompose([string]$modulo,[string[]]$argumentos){
  $project=if($modulo -eq 'finanzas'){$taskFinanceProject}else{$taskComprasProject}
  $file=if($modulo -eq 'finanzas'){$taskFinanceFile}else{$taskComprasFile}
  Invoke-TaskDocker compose --env-file $taskEnv -p $project -f $file @argumentos
}
function Invoke-TaskSql([string]$container,[string]$file){
  Get-Content -Raw -Encoding utf8 -LiteralPath $file|& docker exec -i -e 'PGOPTIONS=-csearch_path=compras,public' $container psql -U erp_user -d erp_local -v ON_ERROR_STOP=1 -q
  if($LASTEXITCODE -ne 0){throw "SQL QA fallo: $file"}
}
function Wait-TaskHttp([string]$container,[string]$url){
  for($i=0;$i -lt 40;$i++){
    & docker exec $container node -e "fetch('$url').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))" *> $null
    if($LASTEXITCODE -eq 0){return};Start-Sleep -Seconds 1
  }
  Invoke-TaskDocker logs $container
  throw 'Un backend QA no respondio.'
}
try{
  if(@(@($PuertoApiFinanzas,$PuertoApiCompras,$PuertoFrontend)|Select-Object -Unique).Count -ne 3){throw 'Los tres puertos deben ser distintos.'}
  $ocupados=Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue|Where-Object {$_.LocalPort -in @($PuertoApiFinanzas,$PuertoApiCompras,$PuertoFrontend)}
  if($ocupados){throw 'Hay puertos de prueba ocupados. Usa los parametros PuertoApiFinanzas, PuertoApiCompras y PuertoFrontend; no se detuvo ningun servicio.'}
  New-Item -ItemType Directory -Path $taskCopy -Force|Out-Null
  Start-Transcript -LiteralPath (Join-Path $taskArtifacts 'pruebas.log')|Out-Null
  ''|Set-Content -LiteralPath $taskEnv -Encoding ascii
  $taskCommit=& git -c "safe.directory=$($ComprasPath.Replace('\','/'))" -C $ComprasPath rev-parse HEAD
  if($LASTEXITCODE -ne 0){throw 'No se pudo identificar la version de Compras.'}
  # Solo una copia de archivos de codigo: excluye .env, Git y node_modules.
  foreach($file in @('package.json','package-lock.json','tsconfig.json','tsconfig.build.json','nest-cli.json')){
    Copy-Item -LiteralPath (Join-Path $ComprasPath "backend/$file") -Destination $taskCopy
  }
  foreach($dir in @('src','test')){Copy-Item -LiteralPath (Join-Path $ComprasPath "backend/$dir") -Destination (Join-Path $taskCopy $dir) -Recurse}
  $taskSecret=@()
  if(Test-Path '.npm-ca.local'){$taskSecret=@('--secret','id=npm_ca,src=.npm-ca.local')}
  Invoke-TaskDocker build @taskSecret -f scripts/compras/Dockerfile -t finanzas-compras-source-real $taskCopy
  Invoke-TaskDocker run --rm --network none finanzas-compras-source-real npm test -- --runInBand
  Invoke-TaskDocker build @taskSecret --target build -t finanzas-compras-rest-build ./back
  Invoke-TaskDocker build @taskSecret -t finanzas-compras-rest-front ./front
  Invoke-TaskDocker build @taskSecret -f scripts/rrhh/Dockerfile.visual -t finanzas-rrhh-visual-test ./scripts/rrhh
  @'
services:
  db:
    image: postgres:17
    environment:
      POSTGRES_DB: erp_local
      POSTGRES_USER: erp_user
      POSTGRES_PASSWORD: qa-local
    tmpfs: ["/var/lib/postgresql/data"]
  backend:
    image: finanzas-compras-source-real
    environment:
      PORT: 3000
      DB_HOST: db
      DB_PORT: 5432
      DB_NAME: erp_local
      DB_USER: compras_api_lectura
      DB_PASSWORD: qa-local-lectura
      DB_SCHEMA: compras
      DB_SSL: 'false'
      FUENTE_EMPLEADOS: prueba
      AUTH_MODE: dev
      RECEPCIONES_SYNC_MINUTOS: 0
      API_KEY_FINANZAS: qa-compras-real-local-solo-pruebas
    ports: ["127.0.0.1:__PUERTO_COMPRAS__:3000"]
'@|Set-Content -LiteralPath $taskComprasFile -Encoding utf8
  @'
services:
  db:
    image: postgres:17
    environment:
      POSTGRES_DB: erp_local
      POSTGRES_USER: erp_user
      POSTGRES_PASSWORD: qa-local
    tmpfs: ["/var/lib/postgresql/data"]
  api:
    image: finanzas-compras-rest-build
    command: ["node","dist/main.js"]
    environment:
      DB_HOST: db
      DB_NAME: erp_local
      DB_USER: erp_user
      DB_PASSWORD: qa-local
      DB_SSL: 'false'
      DB_SCHEMA: finanzas
      APP_ENV: test
      API_HOST: 0.0.0.0
      JWT_SECRET: qa-finanzas-compras-real-solo-local
      INTEGRATION_MODE: local-fixtures
      COMPRAS_REST_ENABLED: 'true'
      COMPRAS_REST_OC_PERMITIDAS: '201,202,203'
      COMPRAS_REST_BASE_URL: http://host.docker.internal:__PUERTO_COMPRAS__
      COMPRAS_REAL_PUERTO_FUENTE_QA: __PUERTO_COMPRAS__
      COMPRAS_REST_API_KEY: qa-compras-real-local-solo-pruebas
      COMPRAS_REST_SYNC_ENABLED: 'false'
      OUTBOX_PUBLICADOR_ENABLED: 'false'
    extra_hosts: ["host.docker.internal:host-gateway"]
    ports: ["127.0.0.1:__PUERTO_FINANZAS__:3000"]
  frontend:
    image: finanzas-compras-rest-front
    ports: ["127.0.0.1:__PUERTO_FRONTEND__:80"]
'@|Set-Content -LiteralPath $taskFinanceFile -Encoding utf8
  foreach($file in @($taskFinanceFile,$taskComprasFile)){
    $contenido=[IO.File]::ReadAllText($file).Replace('__PUERTO_FINANZAS__',[string]$PuertoApiFinanzas).Replace('__PUERTO_COMPRAS__',[string]$PuertoApiCompras).Replace('__PUERTO_FRONTEND__',[string]$PuertoFrontend)
    [IO.File]::WriteAllText($file,$contenido)
  }
  Invoke-TaskCompose compras @('up','-d','db')
  Invoke-TaskCompose finanzas @('up','-d','db')
  $taskComprasDb=Invoke-TaskCompose compras @('ps','-q','db')
  $taskFinanceDb=Invoke-TaskCompose finanzas @('ps','-q','db')
  foreach($container in @($taskComprasDb,$taskFinanceDb)){
    $ready=$false
    for($i=0;$i -lt 30;$i++){
      & docker exec $container pg_isready -U erp_user -d erp_local *> $null
      if($LASTEXITCODE -eq 0){$ready=$true;break};Start-Sleep -Seconds 1
    }
    if(!$ready){throw 'No inicio PostgreSQL QA.'}
  }
  Invoke-TaskSql $taskComprasDb 'back/tests/compras-real.dependencias.sql'
  foreach($file in @('01_compras.sql','02_ajustes_estados.sql','03_inventario.sql','04_vistas_logistica.sql')){
    Invoke-TaskSql $taskComprasDb (Join-Path $ComprasPath "database/schema/$file")
  }
  Invoke-TaskSql $taskComprasDb 'back/tests/compras-real.fixture.sql'
  foreach($file in @('01_schema.sql','02_operaciones.sql','04_cuotas.sql','06_modelo_central.sql','08_integracion_compras.sql','09_integracion_ecommerce.sql','10_notificaciones_cobro.sql','11_evento_inbox.sql','12_reembolsos_postventa.sql','13_idempotencia.sql','14_integracion_rrhh.sql','15_seguimientos_crm.sql','16_integracion_compras_rest.sql')){
    Invoke-TaskSql $taskFinanceDb "database/local/sql/$file"
  }
  $taskSnapshot="SELECT md5(concat((SELECT jsonb_agg(o ORDER BY id_oc) FROM compras.compras_oc o)::text,(SELECT jsonb_agg(p ORDER BY id_proveedor) FROM compras.compras_proveedor p)::text,(SELECT jsonb_agg(d ORDER BY id_detalle) FROM compras.compras_detalle d)::text,(SELECT jsonb_agg(s ORDER BY id_solicitud) FROM compras.compras_sc s)::text,(SELECT jsonb_agg(d ORDER BY id_sc_detalle) FROM compras.compras_sc_detalle d)::text,(SELECT jsonb_agg(h ORDER BY id_historial) FROM compras.compras_historial_estado h)::text))"
  $taskAntes=& docker exec $taskComprasDb psql -U erp_user -d erp_local -Atc $taskSnapshot
  if($LASTEXITCODE -ne 0){throw 'No se pudo verificar el fixture de Compras.'}
  Invoke-TaskCompose compras @('up','-d','backend')
  Invoke-TaskCompose finanzas @('up','-d','api','frontend')
  $taskApi=Invoke-TaskCompose finanzas @('ps','-q','api')
  $taskComprasApi=Invoke-TaskCompose compras @('ps','-q','backend')
  Wait-TaskHttp $taskApi 'http://127.0.0.1:3000/api/finanzas/salud'
  Wait-TaskHttp $taskComprasApi 'http://127.0.0.1:3000/api/integracion/finanzas/ordenes'
  $taskFinNetworks=(& docker inspect $taskApi|ConvertFrom-Json).NetworkSettings.Networks.PSObject.Properties.Name
  $taskComprasNetworks=(& docker inspect $taskComprasApi|ConvertFrom-Json).NetworkSettings.Networks.PSObject.Properties.Name
  if(@($taskFinNetworks|Where-Object {$_ -in $taskComprasNetworks}).Count){throw 'La prueba exige redes sin conexion compartida.'}
  Invoke-TaskDocker exec $taskApi mkdir -p /app/tests
  foreach($file in @('auth-helper.cjs','compras-rest.test.cjs','compras-real.integration.cjs')){Invoke-TaskDocker cp "back/tests/$file" "${taskApi}:/app/tests/$file"}
  Invoke-TaskDocker exec $taskApi node --test /app/tests/compras-rest.test.cjs
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 $taskApi node --test /app/tests/compras-real.integration.cjs
  $taskVisual=Join-Path $taskRoot 'back/tests/compras-real.visual.cjs'
  Invoke-TaskDocker run --rm --network $taskFinNetworks --shm-size=256m -e FINANZAS_TEST_ISOLATED=1 --mount "type=bind,source=$taskVisual,target=/qa/compras-real.visual.cjs,readonly" --mount "type=bind,source=$taskArtifacts,target=/artifacts" finanzas-rrhh-visual-test node /qa/compras-real.visual.cjs
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 -e COMPRAS_REAL_FASE=verificar $taskApi node --test /app/tests/compras-real.integration.cjs
  Invoke-TaskDocker restart $taskApi
  Wait-TaskHttp $taskApi 'http://127.0.0.1:3000/api/finanzas/salud'
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 -e COMPRAS_REAL_FASE=verificar $taskApi node --test /app/tests/compras-real.integration.cjs
  Invoke-TaskCompose compras @('stop','backend')
  Invoke-TaskDocker exec -e FINANZAS_TEST_ISOLATED=1 -e COMPRAS_REAL_FASE=fuera-linea $taskApi node --test /app/tests/compras-real.integration.cjs
  Invoke-TaskCompose compras @('start','backend')
  Wait-TaskHttp $taskComprasApi 'http://127.0.0.1:3000/api/integracion/finanzas/ordenes'
  $taskDespues=& docker exec $taskComprasDb psql -U erp_user -d erp_local -Atc $taskSnapshot
  if($LASTEXITCODE -ne 0 -or $taskAntes -ne $taskDespues){throw 'Se alteraron los datos del fixture de Compras.'}
  @{resultado='APROBADO';comprasCommit=$taskCommit;compras='backend real copiado sin modificaciones';datos='ficticios';ocCompletadasOrigen=120;ocSeleccionadas=@(201,202,203);ocPagada=201;ocRechazada=202;ocPendiente=203;movimientos=1;historialCompras='sin cambios';accesoCompras='solo lectura';neon='no utilizado';redFinanzas=$taskFinNetworks;redCompras=$taskComprasNetworks;conexion="host.docker.internal:$PuertoApiCompras";frontendUrl="http://localhost:$PuertoFrontend";apiFinanzas="http://localhost:$PuertoApiFinanzas";apiCompras="http://localhost:$PuertoApiCompras";reinicio='verificado';caidaCompras='bloquea pago';composeFinanzas=$taskFinanceFile;composeCompras=$taskComprasFile;proyectoFinanzas=$taskFinanceProject;proyectoCompras=$taskComprasProject}|ConvertTo-Json -Depth 4|Set-Content -Encoding utf8 -LiteralPath (Join-Path $taskArtifacts 'resultado.json')
  $taskKeep=[bool]$Mantener
  Write-Output "Prueba real aprobada. Evidencia: $taskArtifacts"
  if($taskKeep){Write-Output "Demo conservada: http://localhost:$PuertoFrontend (admin / Admin123!). Solo datos ficticios; no usa Neon."}
}finally{
  $ErrorActionPreference='Continue'
  if(!$taskKeep -and (Test-Path $taskEnv)){
    if(Test-Path $taskFinanceFile){& docker compose --env-file $taskEnv -p $taskFinanceProject -f $taskFinanceFile down 2>$null|Out-Null}
    if(Test-Path $taskComprasFile){& docker compose --env-file $taskEnv -p $taskComprasProject -f $taskComprasFile down 2>$null|Out-Null}
  }
  Stop-Transcript -ErrorAction SilentlyContinue|Out-Null
  $OutputEncoding=$taskOutputEncoding
  Pop-Location
}
