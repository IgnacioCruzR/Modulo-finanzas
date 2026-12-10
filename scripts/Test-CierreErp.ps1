param([string]$DirectorioModulos=(Split-Path $PSScriptRoot -Parent | Split-Path -Parent))
$ErrorActionPreference='Stop'
$qaRoot=Split-Path $PSScriptRoot -Parent
$qaId=[guid]::NewGuid().ToString('N').Substring(0,8)
$qaDir=Join-Path $qaRoot "artifacts/us16-$qaId"
$qaNetwork="us16-$qaId"
$qaPg="us16-db-$qaId"
$qaContainers=@()
$qaEncoding=$OutputEncoding
$OutputEncoding=[Text.UTF8Encoding]::new($false)
New-Item -ItemType Directory -Force $qaDir | Out-Null
function Invoke-QaDocker {
  & docker @args
  if($LASTEXITCODE -ne 0){throw "Docker fallo ($($args[0])). Ver evidencia $qaDir"}
}
function Invoke-QaSql([string]$db,[string]$file) {
  $options=if($db -eq 'compras_qa'){@('-e','PGOPTIONS=-csearch_path=compras,public')}else{@()}
  Get-Content -Raw -Encoding UTF8 -LiteralPath $file | & docker exec -i @options $qaPg psql -X -U erp_user -d $db -v ON_ERROR_STOP=1 -q
  if($LASTEXITCODE -ne 0){throw "Fallo SQL de QA: $file"}
}
function Copy-QaCode([string]$repo,[string]$component) {
  $source=Join-Path $DirectorioModulos $repo
  $copy=Join-Path $qaDir $repo
  $files=& git -c safe.directory='*' -C $source ls-files
  if($LASTEXITCODE -ne 0){throw "No se pudo leer $repo"}
  foreach($file in $files){
    if($file -match '(^|/)(\.env[^/]*|node_modules|dist|coverage|artifacts)(/|$)'){continue}
    if($component -and !$file.StartsWith("$component/")){continue}
    $original=Join-Path $source $file
    if(!(Test-Path -LiteralPath $original -PathType Leaf)){continue}
    $target=Join-Path $copy $file
    New-Item -ItemType Directory -Force (Split-Path $target -Parent)|Out-Null
    Copy-Item -LiteralPath $original -Destination $target
  }
  return $copy
}
function Start-QaService([string]$alias,[string]$image,[string[]]$settings,[string[]]$command) {
  $name="us16-$alias-$qaId"
  $envFile=Join-Path $qaDir "$alias.private.env"
  [IO.File]::WriteAllLines($envFile,$settings,[Text.UTF8Encoding]::new($false))
  $arguments=@('run','-d','--name',$name,'--network',$qaNetwork,'--network-alias',$alias,
    '--env-file',$envFile,$image)+$command
  Invoke-QaDocker @arguments | Out-Null
  $script:qaContainers+=,$name
  return $name
}
Push-Location $qaRoot
try {
  $commits=[ordered]@{}
  foreach($repo in @('Modulo-finanzas','compras_SI2','Lesgo-RRHH','CRM-SisT2','LesGo-ECommerce','postventa')){
    $commits[$repo]=(& git -c safe.directory='*' -C (Join-Path $DirectorioModulos $repo) rev-parse HEAD)
  }
  $commits | ConvertTo-Json | Set-Content (Join-Path $qaDir 'commits.json') -Encoding UTF8
  $keys=@{}
  foreach($module in @('compras','resultados','crm','ecommerce','postventa','rrhh','jwt')){$keys[$module]=[guid]::NewGuid().ToString('N')+[guid]::NewGuid().ToString('N')}
  $secret=@('--secret',"id=npm_ca,src=$qaRoot/.npm-ca.local")
  Invoke-QaDocker build @secret -t us16-finanzas ./back *> (Join-Path $qaDir 'build-finanzas.log')
  $rrhhCopy=Copy-QaCode 'Lesgo-RRHH' ''
  Invoke-QaDocker build @secret -f scripts/rrhh/Dockerfile -t us16-rrhh $rrhhCopy *> (Join-Path $qaDir 'build-rrhh.log')
  $comprasCopy=Copy-QaCode 'compras_SI2' 'backend'
  Invoke-QaDocker build @secret -f scripts/compras/Dockerfile -t us16-compras (Join-Path $comprasCopy backend) *> (Join-Path $qaDir 'build-compras.log')
  foreach($repo in @('CRM-SisT2','postventa','LesGo-ECommerce')){
    $copy=Copy-QaCode $repo 'backend'
    $context=Join-Path $copy backend
    $node=if($repo -eq 'postventa'){24}else{22}
    $build=if($repo -eq 'LesGo-ECommerce'){'RUN npm run check'}else{'RUN npm run build'}
    $dockerfile="FROM node:$node-alpine`nWORKDIR /app`nCOPY package*.json ./`nRUN --mount=type=secret,id=npm_ca NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca npm ci --no-audit --no-fund`nCOPY . .`n$build`n"
    [IO.File]::WriteAllText((Join-Path $context 'Dockerfile.us16'),$dockerfile,[Text.UTF8Encoding]::new($false))
    $image='us16-'+$repo.ToLower()
    Invoke-QaDocker build @secret -f (Join-Path $context 'Dockerfile.us16') -t $image $context *> (Join-Path $qaDir "build-$repo.log")
  }
  Invoke-QaDocker network create --internal $qaNetwork | Out-Null
  Invoke-QaDocker run -d --name $qaPg --network $qaNetwork --network-alias db --tmpfs /var/lib/postgresql/data -e POSTGRES_USER=erp_user -e POSTGRES_PASSWORD=qa-local -e POSTGRES_DB=erp_local postgres:17 | Out-Null
  for($i=0;$i -lt 40;$i++){ & docker exec $qaPg pg_isready -U erp_user -d erp_local *> $null; if($LASTEXITCODE -eq 0){break};Start-Sleep -Seconds 1 }
  foreach($file in @('01_schema.sql','02_operaciones.sql','04_cuotas.sql','06_modelo_central.sql','08_integracion_compras.sql','09_integracion_ecommerce.sql','10_notificaciones_cobro.sql','11_evento_inbox.sql','12_reembolsos_postventa.sql','13_idempotencia.sql','14_integracion_rrhh.sql','15_seguimientos_crm.sql','16_integracion_compras_rest.sql','17_outbox_reservas.sql')){Invoke-QaSql erp_local "database/local/sql/$file"}
  $rrhhSource=Join-Path $DirectorioModulos 'Lesgo-RRHH'
  foreach($file in @('01_create_rrhh_schema.sql','03_usuario.sql','05_postulantes_entrevistas.sql','06_roles_modulos.sql','07_liquidacion.sql','08_desvinculaciones.sql','09_liquidacion_evento_financiero.sql')){Invoke-QaSql erp_local (Join-Path $rrhhSource "sql/$file")}
  Invoke-QaSql erp_local 'back/tests/cierre-erp.qa.sql'
  Invoke-QaSql erp_local (Join-Path $DirectorioModulos 'CRM-SisT2/database/init/01_schema.sql')
  Invoke-QaDocker exec $qaPg createdb -U erp_user compras_qa
  Invoke-QaSql compras_qa 'back/tests/compras-real.dependencias.sql'
  foreach($file in @('01_compras.sql','02_ajustes_estados.sql','03_inventario.sql','04_vistas_logistica.sql')){Invoke-QaSql compras_qa (Join-Path $DirectorioModulos "compras_SI2/database/schema/$file")}
  Invoke-QaSql compras_qa 'back/tests/compras-real.fixture.sql'
  Invoke-QaDocker exec $qaPg createdb -U erp_user postventa_qa
  Invoke-QaDocker exec $qaPg psql -U erp_user -d postventa_qa -v ON_ERROR_STOP=1 -c 'CREATE SCHEMA postventa;'
  $rrhh=Start-QaService rrhh us16-rrhh @('PGHOST=db','PGDATABASE=erp_local','PGUSER=erp_user','PGPASSWORD=qa-local','PGSSLMODE=disable','PORT=3000',"JWT_SECRET=$($keys.jwt)","MODULE_API_KEYS={""finanzas"":""$($keys.rrhh)""}") @('node','backend/dist/main.js')
  $compras=Start-QaService compras us16-compras @('DB_HOST=db','DB_NAME=compras_qa','DB_USER=erp_user','DB_PASSWORD=qa-local','DB_SCHEMA=compras','DB_SSL=false','PORT=3000','AUTH_MODE=jwt',"JWT_SECRET=$($keys.jwt)",'FUENTE_EMPLEADOS=rrhh','RECEPCIONES_SYNC_MINUTOS=0',"API_KEY_FINANZAS=$($keys.compras)") @('node','dist/main.js')
  $crm=Start-QaService crm us16-crm-sist2 @('DB_HOST=db','DB_NAME=erp_local','DB_USER=erp_user','DB_PASSWORD=qa-local','DB_SCHEMA=crm','DB_SSL=false','PORT=3000','AUTH_ENABLED=true','RRHH_AUTH_URL=http://rrhh:3000','CLIENTE_MAESTRO_MODE=db','EMPLEADO_MAESTRO_MODE=http','EVENT_DELIVERY_MODE=http','FACTURACION_WEBHOOK_URL=http://api:3000/api/finanzas/integracion/crm/seguimientos',"INTEGRATION_API_KEY=$($keys.crm)","JWT_SECRET=$($keys.jwt)") @('node','dist/main.js')
  $postventa=Start-QaService postventa us16-postventa @('DATABASE_HOST=db','DATABASE_NAME=postventa_qa','DATABASE_USER=erp_user','DATABASE_PASSWORD=qa-local','DATABASE_SCHEMA=postventa','DATABASE_SSL=false','PORT=3000',"FINANCE_CALLBACK_TOKEN=$($keys.postventa)","JWT_SECRET=$($keys.jwt)") @('node','dist/main.js')
  $financeSettings=@('DB_HOST=db','DB_NAME=erp_local','DB_USER=erp_user','DB_PASSWORD=qa-local','DB_SSL=false','DB_SCHEMA=finanzas','APP_ENV=production','API_HOST=0.0.0.0','MOCK_AUTH_ENABLED=false','INTEGRATION_MODE=http','RRHH_API_URL=http://rrhh:3000','RRHH_BASE_URL=http://probe:3100','RRHH_ENABLED=true','RRHH_USERNAME=qa-jefe@example.test','RRHH_PASSWORD=QaOnly123!','RRHH_RESULTADOS_ENABLED=true','RRHH_SYNC_ENABLED=false',"RRHH_MODULE_API_KEY=$($keys.rrhh)","JWT_SECRET=$($keys.jwt)",'COMPRAS_REST_ENABLED=true','COMPRAS_REST_OC_PERMITIDAS=201,202,203','COMPRAS_REST_BASE_URL=http://compras:3000',"COMPRAS_REST_API_KEY=$($keys.compras)","COMPRAS_RESULTADOS_API_KEY=$($keys.resultados)","ERP_API_KEY_CRM=$($keys.crm)","ERP_API_KEY_ECOMMERCE=$($keys.ecommerce)","ERP_API_KEY_POSTVENTA=$($keys.postventa)",'OUTBOX_PUBLICADOR_ENABLED=false','OUTBOX_INTERVALO_MS=500','INTEGRATION_REEMBOLSO_ADAPTER=http-bridge','INTEGRATION_REEMBOLSO_URL=http://postventa:3000/api/postventa/reembolsos','OUTBOX_POSTVENTA_URL=http://postventa:3000/api/postventa/reembolsos/{id_reembolso}/notificacion-finanzas',"OUTBOX_SECRETO=$($keys.postventa)")
  $finance=Start-QaService api us16-finanzas $financeSettings @('node','dist/main.js')
  $test=Join-Path $qaRoot 'back/tests/cierre-erp.real.cjs'
  $settings=@('FINANZAS_TEST_ISOLATED=1','DB_HOST=db','DB_NAME=erp_local','DB_USER=erp_user','DB_PASSWORD=qa-local',"QA_RESULTADOS_KEY=$($keys.resultados)","QA_CRM_KEY=$($keys.crm)","QA_ECOMMERCE_KEY=$($keys.ecommerce)","QA_POSTVENTA_KEY=$($keys.postventa)")
  $probe=Start-QaService probe us16-finanzas $settings @('node','-e','setInterval(()=>{},100000)')
  Invoke-QaDocker cp $test "${probe}:/app/cierre.cjs"
  $transport=Join-Path $qaRoot 'back/tests/cierre-erp.transporte.cjs'
  Invoke-QaDocker cp $transport "${probe}:/app/transporte.cjs"
  Invoke-QaDocker exec -d $probe node /app/transporte.cjs
  Invoke-QaDocker exec $probe node /app/cierre.cjs initial *> (Join-Path $qaDir 'http-inicial.log')
  # Solo se habilita tras la fase inicial: migraciones y destinos ya comprobados.
  Invoke-QaDocker rm -f $finance | Out-Null
  $financeSettings=$financeSettings | ForEach-Object {
    if($_ -eq 'OUTBOX_PUBLICADOR_ENABLED=false'){'OUTBOX_PUBLICADOR_ENABLED=true'}
    elseif($_.StartsWith('OUTBOX_POSTVENTA_URL=')){'OUTBOX_POSTVENTA_URL='}
    else{$_}
  }
  $finance=Start-QaService api us16-finanzas $financeSettings @('node','dist/main.js')
  Invoke-QaDocker exec $probe node /app/cierre.cjs delivery *> (Join-Path $qaDir 'http-entrega.log')
  Invoke-QaDocker stop $rrhh | Out-Null
  Invoke-QaDocker exec $probe node /app/cierre.cjs queue *> (Join-Path $qaDir 'http-cola.log')
  Invoke-QaDocker restart $finance $rrhh | Out-Null
  Invoke-QaDocker exec $probe node /app/cierre.cjs restart *> (Join-Path $qaDir 'http-reinicio.log')
  Invoke-QaDocker cp "${probe}:/app/us16-results.json" (Join-Path $qaDir 'resultados.json')
  Invoke-QaDocker cp "${probe}:/app/transport.json" (Join-Path $qaDir 'transporte.json')
  $report=Get-Content (Join-Path $qaDir 'resultados.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if(@($report.pruebas | Where-Object estado -eq 'FALLIDO').Count){throw 'Hay casos FALLIDOS; revisar resultados.json.'}
  Write-Output "Evidencia US16: $qaDir"
} finally {
  if($probe){ & docker cp "${probe}:/app/us16-results.json" (Join-Path $qaDir 'resultados.json') 2>$null | Out-Null }
  foreach($container in ($qaContainers | Select-Object -Unique)){
    & docker logs $container *> (Join-Path $qaDir "$container.log")
    & docker rm -f $container *> $null
  }
  & docker rm -f $qaPg *> $null
  & docker network rm $qaNetwork *> $null
  $OutputEncoding=$qaEncoding
  Pop-Location
}
