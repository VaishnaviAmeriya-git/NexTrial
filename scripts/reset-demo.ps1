<#
.SYNOPSIS
    Reset NexTrial database to deterministic demo data from demo_cohort_v1.csv with live ML predictions.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$PidsDir = Join-Path $RepoRoot ".pids"
$EnvFile = Join-Path $RepoRoot ".env"

if (Test-Path $EnvFile) {
    Get-Content -Path $EnvFile | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
            $parts = $line.Split("=", 2)
            $key = $parts[0].Trim()
            $val = $parts[1].Trim()
            if ($key) { [Environment]::SetEnvironmentVariable($key, $val, "Process") }
        }
    }
}

$WebPort = if ($env:WEB_PORT) { [int]$env:WEB_PORT } else { 3000 }
$mode = if (Test-Path (Join-Path $PidsDir "mode.txt")) { (Get-Content (Join-Path $PidsDir "mode.txt") -Raw).Trim() } else { "" }

Write-Host "[NexTrial] Resetting demo database with live ML predictions..." -ForegroundColor Cyan

if ($mode -eq "docker") {
    Push-Location $RepoRoot
    try {
        & docker compose exec -T api node seed/seed.js
        if ($LASTEXITCODE -ne 0) {
            throw "Docker reset seed failed with exit code $LASTEXITCODE"
        }
    } finally {
        Pop-Location
    }
} else {
    [Environment]::SetEnvironmentVariable("MONGO_URI", "mongodb://127.0.0.1:27017/nextrial", "Process")
    [Environment]::SetEnvironmentVariable("ML_SERVICE_URL", "http://127.0.0.1:8000", "Process")
    Push-Location (Join-Path $RepoRoot "server")
    try {
        & node seed/seed.js
        if ($LASTEXITCODE -ne 0) {
            throw "Native reset seed failed with exit code $LASTEXITCODE"
        }
    } finally {
        Pop-Location
    }
}

Write-Host "[NexTrial] Verifying all 5 exhibition demo accounts after reset..." -ForegroundColor Cyan
$accounts = @(
    @{ Role = "Admin"; Email = "admin@nextrial.org"; Password = "Admin@NexTrial2026!" },
    @{ Role = "PI"; Email = "pi@nextrial.org"; Password = "PrincipalInv@NexTrial2026!" },
    @{ Role = "Coordinator"; Email = "coordinator@nextrial.org"; Password = "Coordinator@NexTrial2026!" },
    @{ Role = "Investigator"; Email = "investigator@nextrial.org"; Password = "Investigator@NexTrial2026!" },
    @{ Role = "Recruiter"; Email = "recruiter@nextrial.org"; Password = "Recruiter@NexTrial2026!" }
)

foreach ($acc in $accounts) {
    $body = @{ email = $acc.Email; password = $acc.Password } | ConvertTo-Json
    $resp = Invoke-RestMethod -Uri ("http://localhost:{0}/api/v1/auth/login" -f $WebPort) -Method Post -ContentType "application/json" -Body $body -TimeoutSec 10
    if (-not $resp.data.token) {
        throw "Verification login failed for $($acc.Email)"
    }
    Write-Host ("  [OK] {0} ({1})" -f $acc.Role, $acc.Email) -ForegroundColor Green
}

Write-Host "[NexTrial] Demo reset completed successfully." -ForegroundColor Green
