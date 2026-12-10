param([switch]$SinCompilar)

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

    if (-not (Test-Path -LiteralPath '.env.presentacion')) {
        "PRESENTACION_DB_PASSWORD=$(New-PresentationSecret)" |
            Set-Content -LiteralPath '.env.presentacion' -Encoding ASCII
    }

    [string[]]$buildOptions = if ($SinCompilar) { '--no-build', '--pull', 'never' } else { '--build' }
    & docker compose --env-file .env.presentacion up -d @buildOptions --wait
    if ($LASTEXITCODE -ne 0) { throw 'Docker Compose no pudo levantar el entorno de presentacion.' }
} finally {
    Pop-Location
}
