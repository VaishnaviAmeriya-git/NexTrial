<#
.SYNOPSIS
    Start NexTrial CTMS offline exhibition environment (Docker preferred, native Windows fallback).
.PARAMETER Lan
    Bind web server to 0.0.0.0 and configure LAN CORS for multi-laptop classroom access.
.PARAMETER Native
    Force native Windows production mode (Node + Python + local MongoDB) instead of Docker Compose.
.PARAMETER NoBrowser
    Do not automatically launch the web browser after startup.
#>
[CmdletBinding()]
param(
    [switch]$Lan,
    [switch]$Native,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$LogsDir = Join-Path $RepoRoot "logs"
$PidsDir = Join-Path $RepoRoot ".pids"
$DemoDataDir = Join-Path $RepoRoot ".demo-data\mongo"
$EnvFile = Join-Path $RepoRoot ".env"
$EnvExample = Join-Path $RepoRoot ".env.example"

New-Item -ItemType Directory -Force -Path $LogsDir, $PidsDir, $DemoDataDir | Out-Null
$StartLog = Join-Path $LogsDir ("start-demo-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".log")

function Write-Log {
    param([string]$Message, [string]$Color = "White")
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    $line = "[$ts] $Message"
    Add-Content -Path $StartLog -Value $line
    Write-Host $line -ForegroundColor $Color
}

function New-RandomHex {
    param([int]$Bytes = 32)
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $buf = New-Object byte[] $Bytes
    $rng.GetBytes($buf)
    return ([System.BitConverter]::ToString($buf) -replace "-", "").ToLowerInvariant()
}

function Ensure-EnvFile {
    if (-not (Test-Path $EnvFile)) {
        if (-not (Test-Path $EnvExample)) {
            throw ".env.example missing at $EnvExample"
        }
        $content = Get-Content -Path $EnvExample -Raw
        $jwt = New-RandomHex -Bytes 32
        $refresh = New-RandomHex -Bytes 48
        $mlKey = New-RandomHex -Bytes 24
        $content = $content -replace "replace_with_random_32_plus_char_jwt_secret", $jwt
        $content = $content -replace "replace_with_random_64_plus_char_refresh_secret", $refresh
        $content = $content -replace "replace_with_random_internal_ml_api_key", $mlKey
        Set-Content -Path $EnvFile -Value $content -Encoding UTF8
        Write-Log "Created .env from .env.example with freshly generated local random secrets." "Yellow"
    }

    # Load .env into current process environment
    Get-Content -Path $EnvFile | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
            $parts = $line.Split("=", 2)
            $key = $parts[0].Trim()
            $val = $parts[1].Trim()
            if ($key) {
                [Environment]::SetEnvironmentVariable($key, $val, "Process")
            }
        }
    }
}

function Get-LanIPv4 {
    try {
        $ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
            Where-Object {
                $_.IPAddress -ne "127.0.0.1" -and
                $_.IPAddress -notlike "169.254.*" -and
                $_.AddressState -eq "Preferred" -and
                $_.InterfaceAlias -notmatch "Loopback|vEthernet \(WSL\)|VirtualBox|VMware"
            } |
            Sort-Object InterfaceMetric
        if ($ips) {
            return $ips[0].IPAddress
        }
    } catch {}
    return $null
}

function Test-PortInUse {
    param([int]$Port)
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($conn) {
        $proc = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
        $pname = if ($proc) { $proc.ProcessName } else { "PID $($conn.OwningProcess)" }
        return @{ InUse = $true; ProcessId = $conn.OwningProcess; ProcessName = $pname }
    }
    return @{ InUse = $false }
}

function Stop-TrackedPidIfRunning {
    param([string]$Name)
    $pidFile = Join-Path $PidsDir "$Name.pid"
    if (Test-Path $pidFile) {
        $savedPid = (Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
        if ($savedPid -match "^\d+$") {
            $proc = Get-Process -Id ([int]$savedPid) -ErrorAction SilentlyContinue
            if ($proc) {
                Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
                Start-Sleep -Milliseconds 500
            }
        }
        Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
    }
}

function Wait-HttpHealthy {
    param([string]$Url, [string]$Label, [int]$TimeoutSeconds = 60)
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 3 -ErrorAction Stop
            if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 300) {
                Write-Log "$Label healthy ($Url -> HTTP $($resp.StatusCode))." "Green"
                return
            }
        } catch {}
        Start-Sleep -Seconds 1
    }
    throw "$Label did not become healthy within $TimeoutSeconds seconds at $Url"
}

function Wait-TcpPort {
    param([string]$TargetHost, [int]$Port, [string]$Label, [int]$TimeoutSeconds = 45)
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            $iar = $client.BeginConnect($TargetHost, $Port, $null, $null)
            if ($iar.AsyncWaitHandle.WaitOne(500, $false) -and $client.Connected) {
                $client.EndConnect($iar)
                $client.Close()
                Write-Log "$Label listening on ${TargetHost}:${Port}." "Green"
                return
            }
        } catch {} finally {
            $client.Close()
        }
        Start-Sleep -Milliseconds 700
    }
    throw "$Label failed to open port ${TargetHost}:${Port} within $TimeoutSeconds seconds."
}

Ensure-EnvFile

$WebPort = if ($env:WEB_PORT) { [int]$env:WEB_PORT } else { 3000 }
$ApiPort = if ($env:API_PORT) { [int]$env:API_PORT } else { 5000 }
$LanIp = if ($Lan) { Get-LanIPv4 } else { $null }
$BindHost = if ($Lan) { "0.0.0.0" } else { "127.0.0.1" }

$CorsList = @("http://localhost:$WebPort", "http://127.0.0.1:$WebPort")
if ($Lan -and $LanIp) {
    $CorsList += "http://${LanIp}:${WebPort}"
}

[Environment]::SetEnvironmentVariable("BIND_HOST", $BindHost, "Process")
[Environment]::SetEnvironmentVariable("LAN_MODE", $(if ($Lan) { "true" } else { "false" }), "Process")
[Environment]::SetEnvironmentVariable("COOKIE_SECURE", "false", "Process")
[Environment]::SetEnvironmentVariable("CORS_ORIGINS", ($CorsList -join ","), "Process")
[Environment]::SetEnvironmentVariable("CLIENT_URL", $(if ($Lan -and $LanIp) { "http://${LanIp}:${WebPort}" } else { "http://localhost:$WebPort" }), "Process")

# Detect Docker availability unless -Native was requested
$UseDocker = $false
if (-not $Native) {
    $dockerCmd = Get-Command docker -ErrorAction SilentlyContinue
    if ($dockerCmd) {
        & docker info 2>$null | Out-Null
        if ($LASTEXITCODE -eq 0) {
            $UseDocker = $true
        } else {
            Write-Log "Docker CLI found, but Docker Desktop daemon is not running. Falling back to Native Windows mode." "Yellow"
        }
    } else {
        Write-Log "Docker Desktop not installed on this machine. Starting Native Windows offline production mode." "Yellow"
    }
}

if ($UseDocker) {
    Write-Log "Starting NexTrial in Docker Compose mode (BIND_HOST=$BindHost, WEB_PORT=$WebPort)..." "Cyan"
    $portCheck = Test-PortInUse -Port $WebPort
    $existingWeb = & docker ps --filter "name=nextrial-web" --filter "status=running" --format "{{.Names}}" 2>$null
    if ($portCheck.InUse -and -not $existingWeb) {
        throw "Port $WebPort is already in use by $($portCheck.ProcessName) (PID $($portCheck.ProcessId)). Stop it before starting."
    }

    Push-Location $RepoRoot
    try {
        $loadedImages = & docker images --format "{{.Repository}}:{{.Tag}}" 2>$null
        $hasWeb = $loadedImages -contains "nextrial-web:exhibition"
        $hasApi = $loadedImages -contains "nextrial-api:exhibition"
        $hasMl = $loadedImages -contains "nextrial-ml:exhibition"

        if ($hasWeb -and $hasApi -and $hasMl) {
            Write-Log "Offline exhibition Docker images detected locally; launching without rebuild/pull..." "Green"
            & docker compose up -d --no-build --pull never
        } else {
            Write-Log "Building Docker Compose stack locally..." "Cyan"
            & docker compose up -d --build
        }
        if ($LASTEXITCODE -ne 0) {
            throw "docker compose up failed with exit code $LASTEXITCODE"
        }

        Wait-HttpHealthy -Url "http://127.0.0.1:$WebPort/api/v1/health" -Label "API + Web Proxy" -TimeoutSeconds 90
        Wait-HttpHealthy -Url "http://127.0.0.1:$WebPort/" -Label "Frontend Web UI" -TimeoutSeconds 45

        Write-Log "Checking demo database state (--if-empty)..." "Cyan"
        & docker compose exec -T api node seed/seed.js --if-empty
        if ($LASTEXITCODE -ne 0) {
            throw "Seed check inside api container failed."
        }
        Set-Content -Path (Join-Path $PidsDir "mode.txt") -Value "docker" -Encoding ASCII
    } finally {
        Pop-Location
    }
} else {
    Write-Log "Starting NexTrial in Native Windows offline production mode..." "Cyan"

    # Clean up any previously tracked NexTrial PIDs first
    foreach ($svc in @("web", "api", "ml", "mongo")) {
        Stop-TrackedPidIfRunning -Name $svc
    }

    foreach ($p in @(27017, 8000, $ApiPort, $WebPort)) {
        $chk = Test-PortInUse -Port $p
        if ($chk.InUse) {
            throw "Port $p is already in use by $($chk.ProcessName) (PID $($chk.ProcessId)). Run .\scripts\stop-demo.ps1 or free port $p."
        }
    }

    # Ensure production frontend build exists
    $DistIndex = Join-Path $RepoRoot "client\dist\index.html"
    if (-not (Test-Path $DistIndex)) {
        Write-Log "Building production frontend bundle (client\dist)..." "Cyan"
        Push-Location (Join-Path $RepoRoot "client")
        try {
            $env:VITE_API_URL = "/api/v1"
            & npm run build
            if ($LASTEXITCODE -ne 0) { throw "Frontend production build failed." }
        } finally {
            Pop-Location
        }
    }

    # Verify ML model artifact & python availability
    $pythonExe = (Get-Command python -ErrorAction Stop).Source
    $nodeExe = (Get-Command node -ErrorAction Stop).Source

    # 1. Start Local MongoDB (persisted to .demo-data\mongo)
    [Environment]::SetEnvironmentVariable("MONGO_DATA_DIR", $DemoDataDir, "Process")
    [Environment]::SetEnvironmentVariable("MONGO_PORT", "27017", "Process")
    [Environment]::SetEnvironmentVariable("MONGO_URI", "mongodb://127.0.0.1:27017/nextrial", "Process")
    [Environment]::SetEnvironmentVariable("ML_SERVICE_URL", "http://127.0.0.1:8000", "Process")

    $mongoOut = Join-Path $LogsDir "mongo.out.log"
    $mongoErr = Join-Path $LogsDir "mongo.err.log"
    $mongoProc = Start-Process -FilePath $nodeExe -ArgumentList "`"$RepoRoot\server\src\dev-db.js`"" -WorkingDirectory (Join-Path $RepoRoot "server") -RedirectStandardOutput $mongoOut -RedirectStandardError $mongoErr -PassThru -WindowStyle Hidden
    Set-Content -Path (Join-Path $PidsDir "mongo.pid") -Value $mongoProc.Id -Encoding ASCII
    Wait-TcpPort -TargetHost "127.0.0.1" -Port 27017 -Label "MongoDB (.demo-data\mongo)" -TimeoutSeconds 45

    # 2. Start FastAPI ML Service (internal loopback 127.0.0.1:8000)
    $mlDir = Join-Path $RepoRoot "ml-service"
    [Environment]::SetEnvironmentVariable("PYTHONPATH", $mlDir, "Process")
    $mlOut = Join-Path $LogsDir "ml.out.log"
    $mlErr = Join-Path $LogsDir "ml.err.log"
    $mlProc = Start-Process -FilePath $pythonExe -ArgumentList "-m uvicorn src.api:app --host 127.0.0.1 --port 8000" -WorkingDirectory $mlDir -RedirectStandardOutput $mlOut -RedirectStandardError $mlErr -PassThru -WindowStyle Hidden
    Set-Content -Path (Join-Path $PidsDir "ml.pid") -Value $mlProc.Id -Encoding ASCII
    Wait-HttpHealthy -Url "http://127.0.0.1:8000/health" -Label "ML Inference Service" -TimeoutSeconds 60

    # 3. Start Express Backend API (production env)
    [Environment]::SetEnvironmentVariable("NODE_ENV", "production", "Process")
    [Environment]::SetEnvironmentVariable("HOST", "127.0.0.1", "Process")
    [Environment]::SetEnvironmentVariable("PORT", "$ApiPort", "Process")
    $apiOut = Join-Path $LogsDir "api.out.log"
    $apiErr = Join-Path $LogsDir "api.err.log"
    $apiProc = Start-Process -FilePath $nodeExe -ArgumentList "`"$RepoRoot\server\src\server.js`"" -WorkingDirectory (Join-Path $RepoRoot "server") -RedirectStandardOutput $apiOut -RedirectStandardError $apiErr -PassThru -WindowStyle Hidden
    Set-Content -Path (Join-Path $PidsDir "api.pid") -Value $apiProc.Id -Encoding ASCII
    Wait-HttpHealthy -Url "http://127.0.0.1:$ApiPort/api/v1/health" -Label "Express Backend API" -TimeoutSeconds 45

    # 4. Seed demo DB only if empty
    Write-Log "Checking demo database state (--if-empty)..." "Cyan"
    Push-Location (Join-Path $RepoRoot "server")
    try {
        & node seed/seed.js --if-empty
        if ($LASTEXITCODE -ne 0) {
            throw "Initial seed check failed."
        }
    } finally {
        Pop-Location
    }

    # 5. Start Production Web Frontend Server + Reverse Proxy on WEB_PORT (default 3000)
    [Environment]::SetEnvironmentVariable("API_PROXY_HOST", "127.0.0.1", "Process")
    [Environment]::SetEnvironmentVariable("API_PORT", "$ApiPort", "Process")
    [Environment]::SetEnvironmentVariable("WEB_PORT", "$WebPort", "Process")
    $webOut = Join-Path $LogsDir "web.out.log"
    $webErr = Join-Path $LogsDir "web.err.log"
    $webProc = Start-Process -FilePath $nodeExe -ArgumentList "`"$RepoRoot\scripts\web-server.js`"" -WorkingDirectory $RepoRoot -RedirectStandardOutput $webOut -RedirectStandardError $webErr -PassThru -WindowStyle Hidden
    Set-Content -Path (Join-Path $PidsDir "web.pid") -Value $webProc.Id -Encoding ASCII
    Wait-HttpHealthy -Url "http://127.0.0.1:$WebPort/" -Label "NexTrial Production Web" -TimeoutSeconds 20

    Set-Content -Path (Join-Path $PidsDir "mode.txt") -Value "native" -Encoding ASCII
}

Write-Host ""
Write-Log "============================================================" "Green"
Write-Log " NexTrial Offline Exhibition System is RUNNING" "Green"
Write-Log "============================================================" "Green"
Write-Host ("  Local URL : http://localhost:{0}" -f $WebPort) -ForegroundColor Cyan
if ($Lan) {
    if ($LanIp) {
        Write-Host ("  LAN URL   : http://{0}:{1}" -f $LanIp, $WebPort) -ForegroundColor Yellow
        Write-Host ""
        Write-Host "  If another laptop cannot connect over LAN, run this in Admin PowerShell:" -ForegroundColor DarkYellow
        Write-Host ("  New-NetFirewallRule -DisplayName `"NexTrial Web`" -Direction Inbound -LocalPort {0} -Protocol TCP -Action Allow" -f $WebPort) -ForegroundColor Gray
    } else {
        Write-Host ("  LAN Mode  : Bound to 0.0.0.0:{0} (no active non-loopback IPv4 adapter detected)" -f $WebPort) -ForegroundColor Yellow
    }
}
Write-Host ""
Write-Host "  Demo Role Credentials (Synthetic Data Only):" -ForegroundColor White
Write-Host "    1. Admin                 : admin@nextrial.org         / Admin@NexTrial2026!" -ForegroundColor Gray
Write-Host "    2. Principal Investigator: pi@nextrial.org            / PrincipalInv@NexTrial2026!" -ForegroundColor Gray
Write-Host "    3. Research Coordinator  : coordinator@nextrial.org   / Coordinator@NexTrial2026!" -ForegroundColor Gray
Write-Host "    4. Investigator          : investigator@nextrial.org  / Investigator@NexTrial2026!" -ForegroundColor Gray
Write-Host "    5. Patient Recruiter     : recruiter@nextrial.org     / Recruiter@NexTrial2026!" -ForegroundColor Gray
Write-Host ""
Write-Log "Startup log written to $StartLog" "DarkGray"

if (-not $NoBrowser) {
    Start-Process ("http://localhost:{0}" -f $WebPort) | Out-Null
}
