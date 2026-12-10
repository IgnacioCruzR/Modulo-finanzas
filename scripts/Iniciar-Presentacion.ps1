param(
    [ValidateSet('Integracion', 'Desarrollo')]
    [string]$Entorno = 'Integracion',
    [switch]$Detener,
    [switch]$SinCompilar,
    [string]$ArchivoEnv,
    [ValidatePattern('^[a-z0-9][a-z0-9_-]*$')]
    [string]$Proyecto
)

$ErrorActionPreference = 'Stop'

function New-PresentationSecret {
    $bytes = New-Object byte[] 32
    $random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $random.GetBytes($bytes) } finally { $random.Dispose() }
    return [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
}

Push-Location (Join-Path $PSScriptRoot '..')
try {
    & docker info --format '{{.ServerVersion}}' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Inicia Docker Desktop antes de ejecutar este comando.' }

    $compose = @('-f', 'compose.yaml')
    if ($Entorno -eq 'Desarrollo') {
        if (!$ArchivoEnv) { $ArchivoEnv = '.env.presentacion' }
        if (!$Proyecto) { $Proyecto = 'lesgo-presentacion' }
        if ($Proyecto -eq 'lesgo-finanzas-integracion') {
            throw 'El proyecto lesgo-finanzas-integracion está reservado para el volumen integrado.'
        }
    } else {
        if (!$ArchivoEnv) {
            $ArchivoEnv = if (Test-Path -LiteralPath '.env.integracion' -PathType Leaf) { '.env.integracion' } else { '.env' }
        }
        if (!$Proyecto) { $Proyecto = 'lesgo-finanzas-integracion' }
        if ($Proyecto -eq 'lesgo-presentacion') {
            throw 'El proyecto lesgo-presentacion está reservado para el volumen de desarrollo.'
        }
    }
    $compose += @('--env-file', $ArchivoEnv, '-p', $Proyecto)

    $rutaEnv = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ArchivoEnv)
    $existe = Test-Path -LiteralPath $rutaEnv -PathType Leaf
    if (-not $existe) {
        if ($Detener) { throw "Falta $ArchivoEnv para identificar la configuración del entorno." }
        if ($Entorno -eq 'Integracion') {
            $claves = @('FINANZAS_DB_PASSWORD', 'ERP_API_KEY_COMPRAS',
                'ERP_API_KEY_ECOMMERCE', 'ERP_API_KEY_POSTVENTA', 'ERP_API_KEY_CRM', 'COMPRAS_RESULTADOS_API_KEY')
            $config = foreach ($linea in (Get-Content -LiteralPath '.env.integracion.example' -Encoding UTF8)) {
                if ($linea.EndsWith('=') -and $linea.TrimEnd('=') -in $claves) {
                    "$linea$(New-PresentationSecret)"
                } else {
                    $linea
                }
            }
            [System.IO.File]::WriteAllLines($rutaEnv, [string[]]$config, [System.Text.UTF8Encoding]::new($false))
        }
    }

    if ($Detener) {
        & docker compose @compose down
        if ($LASTEXITCODE -ne 0) { throw 'Docker Compose no pudo detener el entorno local.' }
        return
    }

    $lineas = if (Test-Path -LiteralPath $rutaEnv -PathType Leaf) { [System.IO.File]::ReadAllLines($rutaEnv) }
    $cambios = [ordered]@{}
    if (-not ($lineas -match '^\s*(?:FINANZAS_DB_PASSWORD|PRESENTACION_DB_PASSWORD)\s*=\s*[^\s#]')) {
        $cambios.FINANZAS_DB_PASSWORD = New-PresentationSecret
    }
    if ($Entorno -eq 'Desarrollo') {
        $ajustes = [ordered]@{
            APP_ENV = 'local'
            INTEGRATION_MODE = 'local-fixtures'
            FINANZAS_SEED_DEMO = 'true'
            FINANZAS_PORT = '5178'
            RRHH_API_URL = ''
            RRHH_PORTAL_URL = ''
            ECOMMERCE_AUTORIZADOR_ID = '1'
        }
        foreach ($nombre in $ajustes.Keys) {
            if (-not ($lineas -match "^\s*$nombre\s*=")) { $cambios[$nombre] = $ajustes[$nombre] }
        }
        if (-not ($lineas -match '^\s*JWT_SECRET\s*=\s*[^\s#]')) {
            $cambios.JWT_SECRET = New-PresentationSecret
        }
    }
    if ($cambios.Count) {
        $nuevas = foreach ($nombre in $cambios.Keys) { "$nombre=$($cambios[$nombre])" }
        $patron = '^\s*(?:' + ($cambios.Keys -join '|') + ')\s*='
        $contenido = @($lineas | Where-Object { $_ -notmatch $patron }) + @($nuevas)
        [System.IO.File]::WriteAllLines($rutaEnv, [string[]]$contenido, [System.Text.UTF8Encoding]::new($false))
    }

    [string[]]$buildOptions = if ($SinCompilar) { '--no-build', '--pull', 'never' } else { '--build' }
    & docker compose @compose up -d @buildOptions --wait
    if ($LASTEXITCODE -ne 0) { throw 'Docker Compose no pudo levantar el entorno local.' }
    & docker compose @compose port frontend 80
    if ($LASTEXITCODE -ne 0) { throw 'Docker Compose no pudo consultar el puerto del frontend.' }
} finally {
    Pop-Location
}
