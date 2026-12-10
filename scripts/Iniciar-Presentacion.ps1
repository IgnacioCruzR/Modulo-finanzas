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
        $compose += @('-f', 'compose.desarrollo.yaml')
    } else {
        if (!$ArchivoEnv) { $ArchivoEnv = '.env.integracion' }
        if (!$Proyecto) { $Proyecto = 'lesgo-finanzas-integracion' }
        if ($Proyecto -eq 'lesgo-presentacion') {
            throw 'El proyecto lesgo-presentacion está reservado para el volumen de desarrollo.'
        }
    }
    $compose += @('--env-file', $ArchivoEnv, '-p', $Proyecto)

    if (-not (Test-Path -LiteralPath $ArchivoEnv -PathType Leaf)) {
        if ($Detener) { throw "Falta $ArchivoEnv para identificar la configuración del entorno." }
        if ($Entorno -eq 'Desarrollo') {
            @("FINANZAS_DB_PASSWORD=$(New-PresentationSecret)", 'FINANZAS_PORT=5178') |
                Set-Content -LiteralPath $ArchivoEnv -Encoding ASCII
        } else {
            $claves = @('FINANZAS_DB_PASSWORD', 'JWT_SECRET', 'ERP_API_KEY_COMPRAS',
                'ERP_API_KEY_ECOMMERCE', 'ERP_API_KEY_POSTVENTA', 'ERP_API_KEY_CRM', 'COMPRAS_RESULTADOS_API_KEY')
            $config = foreach ($linea in (Get-Content -LiteralPath '.env.integracion.example' -Encoding UTF8)) {
                if ($linea.EndsWith('=') -and $linea.TrimEnd('=') -in $claves) {
                    "$linea$(New-PresentationSecret)"
                } else {
                    $linea
                }
            }
            $rutaEnv = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ArchivoEnv)
            [System.IO.File]::WriteAllLines($rutaEnv, [string[]]$config, [System.Text.UTF8Encoding]::new($false))
        }
    }

    if ($Detener) {
        & docker compose @compose down
        if ($LASTEXITCODE -ne 0) { throw 'Docker Compose no pudo detener el entorno local.' }
        return
    }

    [string[]]$buildOptions = if ($SinCompilar) { '--no-build', '--pull', 'never' } else { '--build' }
    & docker compose @compose up -d @buildOptions --wait
    if ($LASTEXITCODE -ne 0) { throw 'Docker Compose no pudo levantar el entorno local.' }
    & docker compose @compose port frontend 80
    if ($LASTEXITCODE -ne 0) { throw 'Docker Compose no pudo consultar el puerto del frontend.' }
} finally {
    Pop-Location
}
