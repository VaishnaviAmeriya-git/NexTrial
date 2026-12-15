<#
.SYNOPSIS
    Stop NexTrial services cleanly while preserving .demo-data/ persistence.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$PidsDir = Join-Path $RepoRoot ".pids"

Write-Host "[NexTrial] Stopping services (preserving .demo-data/)..." -ForegroundColor Cyan

$dockerCmd = Get-Command docker -ErrorAction SilentlyContinue
if ($dockerCmd) {
    & docker info 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) {
        Push-Location $RepoRoot
        try {
            $running = & docker compose ps -q 2>$null
            if ($running) {
                & docker compose stop
                Write-Host "[NexTrial] Stopped Docker Compose containers (volumes & .demo-data preserved)." -ForegroundColor Green
            }
        } finally {
            Pop-Location
        }
    }
}

foreach ($svc in @("web", "api", "ml", "mongo")) {
    $pidFile = Join-Path $PidsDir "$svc.pid"
    if (Test-Path $pidFile) {
        $savedPid = (Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
        if ($savedPid -match "^\d+$") {
            $proc = Get-Process -Id ([int]$savedPid) -ErrorAction SilentlyContinue
            if ($proc) {
                Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
                Write-Host "[NexTrial] Stopped native $svc process (PID $($proc.Id))." -ForegroundColor Green
            }
        }
        Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
    }
}

Remove-Item (Join-Path $PidsDir "mode.txt") -Force -ErrorAction SilentlyContinue
Write-Host "[NexTrial] Shutdown complete. Database persisted under .demo-data/mongo." -ForegroundColor Green
