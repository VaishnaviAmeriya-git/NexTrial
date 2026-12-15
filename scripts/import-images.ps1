<#
.SYNOPSIS
    Load NexTrial Docker images offline from nextrial-images.tar (zero internet pulls).
#>
[CmdletBinding()]
param(
    [string]$InputPath = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if (-not $InputPath) {
    $InputPath = Join-Path $RepoRoot "nextrial-images.tar"
}

$dockerCmd = Get-Command docker -ErrorAction SilentlyContinue
if (-not $dockerCmd) {
    throw "Docker Desktop CLI ('docker') is not installed or not on PATH on this machine."
}
& docker info 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
    throw "Docker Desktop daemon is not running. Start Docker Desktop before importing images."
}

if (-not (Test-Path $InputPath)) {
    throw "Image archive not found at $InputPath. Copy nextrial-images.tar to the repository root first."
}

Write-Host "[NexTrial] Loading Docker images offline from $InputPath..." -ForegroundColor Cyan
& docker load -i $InputPath
if ($LASTEXITCODE -ne 0) {
    throw "docker load failed."
}

$RequiredImages = @(
    "mongo:7.0",
    "nextrial-ml:exhibition",
    "nextrial-api:exhibition",
    "nextrial-web:exhibition"
)

$present = & docker images --format "{{.Repository}}:{{.Tag}}"
$missing = @()
foreach ($img in $RequiredImages) {
    if ($present -notcontains $img) {
        $missing += $img
    } else {
        Write-Host "  [OK] $img" -ForegroundColor Green
    }
}

if ($missing.Count -gt 0) {
    throw "Missing required images after load: $($missing -join ', ')"
}

Write-Host "[NexTrial] All 4 offline exhibition Docker images verified. Run .\scripts\start-demo.ps1 next." -ForegroundColor Green
