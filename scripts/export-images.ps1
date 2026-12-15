<#
.SYNOPSIS
    Build and export all four NexTrial Docker images to nextrial-images.tar for offline exhibition laptops.
#>
[CmdletBinding()]
param(
    [string]$OutputPath = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if (-not $OutputPath) {
    $OutputPath = Join-Path $RepoRoot "nextrial-images.tar"
}

$dockerCmd = Get-Command docker -ErrorAction SilentlyContinue
if (-not $dockerCmd) {
    throw "Docker Desktop CLI ('docker') is not installed or not on PATH on this machine."
}
& docker info 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
    throw "Docker Desktop daemon is not running. Start Docker Desktop before exporting images."
}

$RequiredImages = @(
    "mongo:7.0",
    "nextrial-ml:exhibition",
    "nextrial-api:exhibition",
    "nextrial-web:exhibition"
)

Push-Location $RepoRoot
try {
    Write-Host "[NexTrial] Pulling/verifying mongo:7.0 and building exhibition images..." -ForegroundColor Cyan
    & docker compose pull mongo
    if ($LASTEXITCODE -ne 0) { throw "Failed to pull mongo:7.0" }

    & docker compose build
    if ($LASTEXITCODE -ne 0) { throw "docker compose build failed." }

    Write-Host "[NexTrial] Exporting all 4 Docker images to $OutputPath..." -ForegroundColor Cyan
    & docker save -o $OutputPath $RequiredImages
    if ($LASTEXITCODE -ne 0) { throw "docker save failed." }

    if (-not (Test-Path $OutputPath)) {
        throw "Export archive not found at $OutputPath"
    }
    $item = Get-Item $OutputPath
    if ($item.Length -lt 1048576) {
        throw "Export archive looks unexpectedly small ($($item.Length) bytes)."
    }

    Write-Host "[NexTrial] Verifying archive manifest..." -ForegroundColor Cyan
    $tarEntries = & tar -tf $OutputPath 2>$null
    if ($LASTEXITCODE -ne 0 -or (-not ($tarEntries -match "manifest.json"))) {
        throw "Archive verification failed: manifest.json missing from $OutputPath"
    }

    $sizeMb = [math]::Round($item.Length / 1MB, 1)
    Write-Host "[NexTrial] Export verified: $OutputPath ($sizeMb MB)." -ForegroundColor Green
} finally {
    Pop-Location
}
