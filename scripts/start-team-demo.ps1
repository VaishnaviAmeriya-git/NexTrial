<#
.SYNOPSIS
    Start NexTrial locally on a teammate's Windows laptop (no Docker Desktop or cloud required).
    Uses independent local MongoDB storage under .team-data\mongo, starts ML -> API -> Vite frontend,
    seeds synthetic demo data only if DB is empty, and tracks ONLY PIDs launched by this script.
.PARAMETER NoBrowser
    Do not automatically open the browser after startup.
#>
[CmdletBinding()]
param(
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ServerDir = Join-Path $RepoRoot "server"
$ClientDir = Join-Path $RepoRoot "client"
$MlDir = Join-Path $RepoRoot "ml-service"
$VenvPython = Join-Path $MlDir "venv\Scripts\python.exe"
$TeamDataDir = Join-Path $RepoRoot ".team-data\mongo"
$LogsDir = Join-Path $RepoRoot "logs\team"
$PidsDir = Join-Path $RepoRoot ".pids\team"
$EnvFile = Join-Path $RepoRoot ".env"

if (-not (Test-Path $EnvFile)) {
    throw "Local .env missing. Run .\scripts\setup-team-windows.ps1 first."
}
if (-not (Test-Path (Join-Path $ServerDir "node_modules")) -or -not (Test-Path (Join-Path $ClientDir "node_modules"))) {
    throw "Dependencies missing. Run .\scripts\setup-team-windows.ps1 first."
}

New-Item -ItemType Directory -Force -Path $TeamDataDir, $LogsDir, $PidsDir | Out-Null
$RunTag = Get-Date -Format "yyyyMMdd-HHmmss"
$StartupLog = Join-Path $LogsDir "team-start-$RunTag.log"

function Write-TeamLog {
    param([string]$Message, [string]$Color = "White")
    $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $Message"
    Add-Content -Path $StartupLog -Value $line
    Write-Host $line -ForegroundColor $Color
}

# Load .env into current process only (force local DB + loopback ML so no cloud DB is ever used by team local runs)
Get-Content -Path $EnvFile | ForEach-Object {
    $line = $_.Trim()
    if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
        $parts = $line.Split("=", 2)
        $key = $parts[0].Trim()
        $val = $parts[1].Trim()
        if ($key) { [Environment]::SetEnvironmentVariable($key, $val, "Process") }
    }
}

$WebPort = if ($env:WEB_PORT) { [int]$env:WEB_PORT } else { 3000 }
$ApiPort = if ($env:API_PORT) { [int]$env:API_PORT } else { 5000 }
$MlPort = 8000
$MongoPort = 27017

[Environment]::SetEnvironmentVariable("MONGO_PORT", "$MongoPort", "Process")
[Environment]::SetEnvironmentVariable("MONGO_DATA_DIR", $TeamDataDir, "Process")
[Environment]::SetEnvironmentVariable("MONGO_URI", "mongodb://127.0.0.1:$MongoPort/nextrial", "Process")
[Environment]::SetEnvironmentVariable("ML_SERVICE_URL", "http://127.0.0.1:$MlPort", "Process")
[Environment]::SetEnvironmentVariable("NODE_ENV", "development", "Process")
[Environment]::SetEnvironmentVariable("HOST", "127.0.0.1", "Process")
[Environment]::SetEnvironmentVariable("PORT", "$ApiPort", "Process")
[Environment]::SetEnvironmentVariable("COOKIE_SECURE", "false", "Process")
[Environment]::SetEnvironmentVariable("COOKIE_SAMESITE", "lax", "Process")
[Environment]::SetEnvironmentVariable("CORS_ORIGINS", "http://localhost:$WebPort,http://127.0.0.1:$WebPort", "Process")
[Environment]::SetEnvironmentVariable("CLIENT_URL", "http://localhost:$WebPort", "Process")
[Environment]::SetEnvironmentVariable("VITE_API_URL", "/api/v1", "Process")
[Environment]::SetEnvironmentVariable("VITE_DEMO_MODE", "true", "Process")
[Environment]::SetEnvironmentVariable("VITE_PROXY_TARGET", "http://127.0.0.1:$ApiPort", "Process")
[Environment]::SetEnvironmentVariable("OMP_NUM_THREADS", "1", "Process")
[Environment]::SetEnvironmentVariable("OPENBLAS_NUM_THREADS", "1", "Process")

function Assert-PortAvailable {
    param([int]$Port, [string]$ServiceLabel)
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($conn) {
        $proc = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
        $pname = if ($proc) { $proc.ProcessName } else { "Unknown" }
        throw ("Port $Port (needed by $ServiceLabel) is already in use by '$pname' (PID $($conn.OwningProcess)).`n" +
               "To resolve: run .\scripts\stop-team-demo.ps1 if it is an earlier NexTrial team run, `n" +
               "run .\scripts\stop-demo.ps1 if exhibition mode is running, or stop PID $($conn.OwningProcess) via Task Manager / Stop-Process -Id $($conn.OwningProcess).")
    }
}

function Save-TrackedProcess {
    param([string]$ServiceName, [System.Diagnostics.Process]$ProcessObj, [string]$ExpectedMarker)
    $record = @{
        service        = $ServiceName
        pid            = $ProcessObj.Id
        processName    = $ProcessObj.ProcessName
        startTimeUtc   = $ProcessObj.StartTime.ToUniversalTime().ToString("o")
        expectedMarker = $ExpectedMarker
        repoRoot       = $RepoRoot
    } | ConvertTo-Json -Compress
    Set-Content -Path (Join-Path $PidsDir "$ServiceName.json") -Value $record -Encoding UTF8
}

function Wait-TcpReady {
    param([string]$TargetHost, [int]$Port, [string]$Label, [int]$TimeoutSeconds = 45)
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            $iar = $client.BeginConnect($TargetHost, $Port, $null, $null)
            if ($iar.AsyncWaitHandle.WaitOne(500, $false) -and $client.Connected) {
                $client.EndConnect($iar)
                Write-TeamLog "$Label listening on ${TargetHost}:${Port}." "Green"
                return
            }
        } catch {} finally {
            $client.Close()
        }
        Start-Sleep -Milliseconds 600
    }
    throw "$Label did not start on ${TargetHost}:${Port} within $TimeoutSeconds seconds. Check logs\team\."
}

function Wait-Http200 {
    param([string]$Url, [string]$Label, [int]$TimeoutSeconds = 60)
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 3 -ErrorAction Stop
            if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 300) {
                Write-TeamLog "$Label healthy ($Url -> HTTP $($resp.StatusCode))." "Green"
                return
            }
        } catch {}
        Start-Sleep -Seconds 1
    }
    throw "$Label failed health check at $Url within $TimeoutSeconds seconds. Check logs\team\."
}

# Check for stale tracked NexTrial PIDs first without touching unrelated processes
if ((Get-ChildItem -Path $PidsDir -Filter "*.json" -ErrorAction SilentlyContinue).Count -gt 0) {
    Write-TeamLog "Cleaning up tracked PIDs from a prior team session..." "Yellow"
    & (Join-Path $PSScriptRoot "stop-team-demo.ps1") | Out-Null
}

# Detect port conflicts before starting anything
Assert-PortAvailable -Port $MongoPort -ServiceLabel "Local MongoDB"
Assert-PortAvailable -Port $MlPort -ServiceLabel "FastAPI ML Service"
Assert-PortAvailable -Port $ApiPort -ServiceLabel "Express Backend API"
Assert-PortAvailable -Port $WebPort -ServiceLabel "Vite Frontend UI"

$nodeExe = (Get-Command node -ErrorAction Stop).Source
$pythonExe = if (Test-Path $VenvPython) { $VenvPython } else { (Get-Command python -ErrorAction Stop).Source }
$viteBin = Join-Path $ClientDir "node_modules\vite\bin\vite.js"
if (-not (Test-Path $viteBin)) {
    throw "Vite binary missing at $viteBin. Run .\scripts\setup-team-windows.ps1."
}

# 1. Start independent Local MongoDB (prefer installed mongod.exe if available, otherwise built-in dev-db.js WiredTiger)
$mongodCmd = Get-Command mongod -ErrorAction SilentlyContinue
if (-not $mongodCmd) {
    $mongoProgramFiles = Get-ChildItem "C:\Program Files\MongoDB\Server\*\bin\mongod.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
    if ($mongoProgramFiles) { $mongodCmd = $mongoProgramFiles }
}

$mongoOut = Join-Path $LogsDir "team-mongo.out.log"
$mongoErr = Join-Path $LogsDir "team-mongo.err.log"
if ($mongodCmd) {
    $mongodExePath = if ($mongodCmd.Source) { $mongodCmd.Source } else { $mongodCmd.FullName }
    Write-TeamLog "Starting system MongoDB Community Server (.team-data\mongo)..." "Cyan"
    $mongoProc = Start-Process -FilePath $mongodExePath -ArgumentList "--dbpath `"$TeamDataDir`" --port $MongoPort --bind_ip 127.0.0.1" -WorkingDirectory $RepoRoot -RedirectStandardOutput $mongoOut -RedirectStandardError $mongoErr -PassThru -WindowStyle Hidden
    Save-TrackedProcess -ServiceName "mongo" -ProcessObj $mongoProc -ExpectedMarker ".team-data"
} else {
    Write-TeamLog "Starting embedded local MongoDB (server\src\dev-db.js -> .team-data\mongo)..." "Cyan"
    $mongoProc = Start-Process -FilePath $nodeExe -ArgumentList "`"$ServerDir\src\dev-db.js`"" -WorkingDirectory $ServerDir -RedirectStandardOutput $mongoOut -RedirectStandardError $mongoErr -PassThru -WindowStyle Hidden
    Save-TrackedProcess -ServiceName "mongo" -ProcessObj $mongoProc -ExpectedMarker "dev-db.js"
}
Wait-TcpReady -TargetHost "127.0.0.1" -Port $MongoPort -Label "Local MongoDB" -TimeoutSeconds 45

# 2. Start FastAPI ML Service
Write-TeamLog "Starting FastAPI ML Inference Service ($pythonExe)..." "Cyan"
[Environment]::SetEnvironmentVariable("PYTHONPATH", $MlDir, "Process")
$mlOut = Join-Path $LogsDir "team-ml.out.log"
$mlErr = Join-Path $LogsDir "team-ml.err.log"
$mlProc = Start-Process -FilePath $pythonExe -ArgumentList "-m uvicorn src.api:app --host 127.0.0.1 --port $MlPort" -WorkingDirectory $MlDir -RedirectStandardOutput $mlOut -RedirectStandardError $mlErr -PassThru -WindowStyle Hidden
Save-TrackedProcess -ServiceName "ml" -ProcessObj $mlProc -ExpectedMarker "src.api:app"
Wait-Http200 -Url "http://127.0.0.1:$MlPort/health" -Label "FastAPI ML Service" -TimeoutSeconds 60

# 3. Start Express Backend API
Write-TeamLog "Starting Express Backend API..." "Cyan"
$apiOut = Join-Path $LogsDir "team-api.out.log"
$apiErr = Join-Path $LogsDir "team-api.err.log"
$apiProc = Start-Process -FilePath $nodeExe -ArgumentList "`"$ServerDir\src\server.js`"" -WorkingDirectory $ServerDir -RedirectStandardOutput $apiOut -RedirectStandardError $apiErr -PassThru -WindowStyle Hidden
Save-TrackedProcess -ServiceName "api" -ProcessObj $apiProc -ExpectedMarker "server.js"
Wait-Http200 -Url "http://127.0.0.1:$ApiPort/api/v1/health" -Label "Express Backend API" -TimeoutSeconds 45

# 4. Seed synthetic cohort ONLY if database is empty (never overwrites existing data)
Write-TeamLog "Checking database seed status (--if-empty)..." "Cyan"
Push-Location $ServerDir
try {
    & node seed/seed.js --if-empty
    if ($LASTEXITCODE -ne 0) { throw "Initial seed check failed." }
} finally {
    Pop-Location
}

# 5. Start Vite Frontend UI (with /api proxy to Express)
Write-TeamLog "Starting Vite Frontend UI on http://localhost:$WebPort..." "Cyan"
$webOut = Join-Path $LogsDir "team-web.out.log"
$webErr = Join-Path $LogsDir "team-web.err.log"
$webProc = Start-Process -FilePath $nodeExe -ArgumentList "`"$viteBin`" --host 127.0.0.1 --port $WebPort --strictPort" -WorkingDirectory $ClientDir -RedirectStandardOutput $webOut -RedirectStandardError $webErr -PassThru -WindowStyle Hidden
Save-TrackedProcess -ServiceName "web" -ProcessObj $webProc -ExpectedMarker "vite.js"
Wait-Http200 -Url "http://127.0.0.1:$WebPort/" -Label "Vite Frontend UI" -TimeoutSeconds 30

Write-Host ""
Write-TeamLog "============================================================" "Green"
Write-TeamLog " NexTrial Team Local Stack is RUNNING" "Green"
Write-TeamLog "============================================================" "Green"
Write-Host ("  Application URL : http://localhost:{0}" -f $WebPort) -ForegroundColor Cyan
Write-Host ("  Local Database  : {0} (independent per laptop)" -f $TeamDataDir) -ForegroundColor Gray
Write-Host ("  Logs Folder     : {0}" -f $LogsDir) -ForegroundColor Gray
Write-Host ""
Write-Host "  Seeded Test Accounts (All 8 Roles, Demo Mode Shortcuts Enabled):" -ForegroundColor White
Write-Host "    - Admin                 : admin@nextrial.org         / Admin@NexTrial2026!" -ForegroundColor Gray
Write-Host "    - Principal Investigator: pi@nextrial.org            / PrincipalInv@NexTrial2026!" -ForegroundColor Gray
Write-Host "    - Coordinator           : coordinator@nextrial.org   / Coordinator@NexTrial2026!" -ForegroundColor Gray
Write-Host "    - Investigator          : investigator@nextrial.org  / Investigator@NexTrial2026!" -ForegroundColor Gray
Write-Host "    - Recruiter             : recruiter@nextrial.org     / Recruiter@NexTrial2026!" -ForegroundColor Gray
Write-Host "    - IEC Member            : iec@nextrial.org           / IECMember@NexTrial2026!" -ForegroundColor Gray
Write-Host "    - PV Officer            : pvofficer@nextrial.org     / PVOfficer@NexTrial2026!" -ForegroundColor Gray
Write-Host "    - DSMB Chair            : dsmb@nextrial.org          / DSMBReviewer@NexTrial2026!" -ForegroundColor Gray
Write-Host ""
Write-Host "  To stop cleanly without losing data: .\scripts\stop-team-demo.ps1" -ForegroundColor DarkCyan

if (-not $NoBrowser) {
    Start-Process ("http://localhost:{0}" -f $WebPort) | Out-Null
}
