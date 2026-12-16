<#
.SYNOPSIS
    First-time and repeatable local Windows setup for NexTrial team members.
    Zero cloud dependencies, zero paid services, zero Docker requirement.
    Does not overwrite existing .env or delete existing MongoDB data (.team-data/ or .demo-data/).
#>
[CmdletBinding()]
param(
    [switch]$ForceReinstallDeps
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ServerDir = Join-Path $RepoRoot "server"
$ClientDir = Join-Path $RepoRoot "client"
$MlDir = Join-Path $RepoRoot "ml-service"
$VenvDir = Join-Path $MlDir "venv"
$TeamDataDir = Join-Path $RepoRoot ".team-data\mongo"
$LogsDir = Join-Path $RepoRoot "logs\team"
$PidsDir = Join-Path $RepoRoot ".pids\team"
$EnvFile = Join-Path $RepoRoot ".env"
$EnvExample = Join-Path $RepoRoot ".env.example"

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host " NexTrial - Team Windows Local Setup (Independent Instance)" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan

# ------------------------------------------------------------------
# 1. Check Windows OS version & workspace write permissions
# ------------------------------------------------------------------
$osVer = [System.Environment]::OSVersion.Version
if ($osVer.Major -lt 10) {
    throw "Windows 10 or Windows 11 is required (detected Windows $($osVer.Major).$($osVer.Minor))."
}
Write-Host "[OK] Operating System : Windows $($osVer.Major).$($osVer.Minor) (Build $($osVer.Build))" -ForegroundColor Green

try {
    $permProbe = Join-Path $RepoRoot ".setup_write_check.tmp"
    Set-Content -Path $permProbe -Value "ok" -Encoding ASCII
    Remove-Item -Path $permProbe -Force
} catch {
    throw "No write permission inside '$RepoRoot'. Move the folder to a user-writable path (e.g. Desktop or Projects)."
}
Write-Host "[OK] Permissions      : User write access verified ($RepoRoot)" -ForegroundColor Green

# ------------------------------------------------------------------
# 2. Detect & validate required prerequisites (without silent installs)
# ------------------------------------------------------------------
$missingPrereqs = @()

function Parse-SemVer {
    param([string]$Text)
    if ($Text -match "(\d+)\.(\d+)(?:\.(\d+))?") {
        return [version]::new([int]$Matches[1], [int]$Matches[2], $(if ($Matches[3]) { [int]$Matches[3] } else { 0 }))
    }
    return $null
}

# Git check
$gitCmd = Get-Command git -ErrorAction SilentlyContinue
if ($gitCmd) {
    $gitVerRaw = (& git --version 2>$null) -join ""
    $gitVer = Parse-SemVer $gitVerRaw
    Write-Host "[OK] Git              : $gitVerRaw" -ForegroundColor Green
} else {
    Write-Host "[MISSING] Git not found." -ForegroundColor Red
    $missingPrereqs += "Git for Windows (>= 2.30): Download from https://git-scm.com/download/win (or run: winget install Git.Git)"
}

# Node.js >= 20 check
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCmd) {
    $nodeVerRaw = (& node --version 2>$null).Trim()
    $nodeVer = Parse-SemVer $nodeVerRaw
    if ($nodeVer -and $nodeVer.Major -ge 20) {
        Write-Host "[OK] Node.js          : $nodeVerRaw (>= v20 required)" -ForegroundColor Green
    } else {
        Write-Host "[INCOMPATIBLE] Node.js $nodeVerRaw found, but Node.js v20+ LTS is required." -ForegroundColor Red
        $missingPrereqs += "Node.js v20+ LTS: Download from https://nodejs.org/ (v20.x or v22.x/v24.x LTS)"
    }
} else {
    Write-Host "[MISSING] Node.js not found." -ForegroundColor Red
    $missingPrereqs += "Node.js v20+ LTS: Download from https://nodejs.org/ (or run: winget install OpenJS.NodeJS.LTS)"
}

# npm check
$npmCmd = Get-Command npm -ErrorAction SilentlyContinue
if ($npmCmd) {
    $npmVerRaw = (& npm --version 2>$null).Trim()
    Write-Host "[OK] npm              : v$npmVerRaw" -ForegroundColor Green
} else {
    Write-Host "[MISSING] npm not found." -ForegroundColor Red
    $missingPrereqs += "npm (bundled with Node.js v20+ LTS): Install Node.js from https://nodejs.org/"
}

# Python >= 3.11 check
$pyCmd = Get-Command python -ErrorAction SilentlyContinue
$pythonExe = $null
if ($pyCmd) {
    $pyVerRaw = (& python --version 2>&1) -join ""
    $pyVer = Parse-SemVer $pyVerRaw
    if ($pyVer -and ($pyVer.Major -gt 3 -or ($pyVer.Major -eq 3 -and $pyVer.Minor -ge 11))) {
        $pythonExe = $pyCmd.Source
        Write-Host "[OK] Python           : $pyVerRaw (>= 3.11 required)" -ForegroundColor Green
    } else {
        Write-Host "[INCOMPATIBLE] $pyVerRaw found, but Python 3.11+ is required." -ForegroundColor Red
        $missingPrereqs += "Python 3.11 or 3.12+ (64-bit, check 'Add python.exe to PATH'): https://www.python.org/downloads/windows/"
    }
} else {
    Write-Host "[MISSING] Python not found." -ForegroundColor Red
    $missingPrereqs += "Python 3.11+ (64-bit, check 'Add python.exe to PATH'): https://www.python.org/downloads/windows/"
}

if ($missingPrereqs.Count -gt 0) {
    Write-Host ""
    Write-Host "Please install the missing/incompatible prerequisites above, reopen PowerShell, and rerun this script:" -ForegroundColor Yellow
    foreach ($item in $missingPrereqs) {
        Write-Host "  - $item" -ForegroundColor White
    }
    exit 1
}

# MongoDB Community Server check (recommended) + embedded WiredTiger fallback notice
$mongodCmd = Get-Command mongod -ErrorAction SilentlyContinue
$mongoServiceExe = Get-ChildItem "C:\Program Files\MongoDB\Server\*\bin\mongod.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
if ($mongodCmd) {
    Write-Host "[OK] MongoDB Server   : Found on PATH ($($mongodCmd.Source))" -ForegroundColor Green
} elseif ($mongoServiceExe) {
    Write-Host "[OK] MongoDB Server   : Found at $($mongoServiceExe.FullName)" -ForegroundColor Green
} else {
    Write-Host "[INFO] System MongoDB Community Server (mongod.exe) was not detected in Program Files or PATH." -ForegroundColor Yellow
    Write-Host "       - Recommended (zero-cost): Download MongoDB Community Server 7.0 MSI from:" -ForegroundColor Gray
    Write-Host "         https://www.mongodb.com/try/download/community" -ForegroundColor Gray
    Write-Host "       - Built-in alternative: NexTrial includes mongodb-memory-server with persistent" -ForegroundColor Gray
    Write-Host "         WiredTiger storage (.team-data\mongo\), which works automatically without a separate install." -ForegroundColor Gray
}

# ------------------------------------------------------------------
# 3. Create isolated local storage & log directories (never deletes existing data)
# ------------------------------------------------------------------
New-Item -ItemType Directory -Force -Path $TeamDataDir, $LogsDir, $PidsDir | Out-Null
Write-Host "[OK] Local Storage    : Independent team DB folder ready at $TeamDataDir" -ForegroundColor Green

# ------------------------------------------------------------------
# 4. Create Python virtual environment & install ML dependencies
# ------------------------------------------------------------------
$venvPython = Join-Path $VenvDir "Scripts\python.exe"
if (-not (Test-Path $venvPython)) {
    Write-Host "[Setup] Creating Python virtual environment at ml-service\venv..." -ForegroundColor Cyan
    & $pythonExe -m venv $VenvDir
    if ($LASTEXITCODE -ne 0) { throw "Failed to create Python virtual environment at $VenvDir" }
} else {
    Write-Host "[OK] Python venv      : Existing ml-service\venv preserved." -ForegroundColor Green
}

$wheelCache = Join-Path $RepoRoot "offline-bundle\wheels"
$reqFile = Join-Path $MlDir "requirements.txt"

$prevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
$mlCheck = & $venvPython -c "import fastapi, uvicorn, sklearn, pandas, shap, joblib; print('OK')" 2>$null
$mlCheckExit = $LASTEXITCODE
$ErrorActionPreference = $prevEap

if ($ForceReinstallDeps -or $mlCheckExit -ne 0 -or $mlCheck -ne "OK") {
    Write-Host "[Setup] Installing ML Python dependencies into ml-service\venv..." -ForegroundColor Cyan
    if (Test-Path $wheelCache) {
        & $venvPython -m pip install --find-links $wheelCache -r $reqFile
    } else {
        & $venvPython -m pip install -r $reqFile
    }
    if ($LASTEXITCODE -ne 0) {
        throw "pip install failed for ml-service\requirements.txt. Ensure internet connectivity or cached wheels."
    }
} else {
    Write-Host "[OK] ML Dependencies  : Core Python packages already installed in ml-service\venv." -ForegroundColor Green
}

# ------------------------------------------------------------------
# 5. Install Backend & Frontend npm dependencies (if missing or forced)
# ------------------------------------------------------------------
Push-Location $ServerDir
try {
    if ($ForceReinstallDeps -or -not (Test-Path (Join-Path $ServerDir "node_modules\.package-lock.json"))) {
        Write-Host "[Setup] Installing backend npm dependencies (server/)..." -ForegroundColor Cyan
        if (Test-Path (Join-Path $ServerDir "package-lock.json")) { & npm ci } else { & npm install }
        if ($LASTEXITCODE -ne 0) { throw "Backend npm install failed." }
    } else {
        Write-Host "[OK] Backend npm deps : Existing server\node_modules preserved." -ForegroundColor Green
    }
} finally {
    Pop-Location
}

Push-Location $ClientDir
try {
    if ($ForceReinstallDeps -or -not (Test-Path (Join-Path $ClientDir "node_modules\.package-lock.json"))) {
        Write-Host "[Setup] Installing frontend npm dependencies (client/)..." -ForegroundColor Cyan
        if (Test-Path (Join-Path $ClientDir "package-lock.json")) { & npm ci } else { & npm install }
        if ($LASTEXITCODE -ne 0) { throw "Frontend npm install failed." }
    } else {
        Write-Host "[OK] Frontend npm deps: Existing client\node_modules preserved." -ForegroundColor Green
    }
} finally {
    Pop-Location
}

# ------------------------------------------------------------------
# 6. Configure local .env safely (NEVER overwrite existing .env, NEVER touch cloud/Atlas)
# ------------------------------------------------------------------
function New-RandomHex {
    param([int]$Bytes = 32)
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $buf = New-Object byte[] $Bytes
    $rng.GetBytes($buf)
    return ([System.BitConverter]::ToString($buf) -replace "-", "").ToLowerInvariant()
}

if (-not (Test-Path $EnvFile)) {
    if (-not (Test-Path $EnvExample)) {
        throw ".env.example template missing at $EnvExample"
    }
    $content = Get-Content -Path $EnvExample -Raw
    $jwt = New-RandomHex -Bytes 32
    $refresh = New-RandomHex -Bytes 48
    $mlKey = New-RandomHex -Bytes 24
    $content = $content -replace "replace_with_random_32_plus_char_jwt_secret", $jwt
    $content = $content -replace "replace_with_random_64_plus_char_refresh_secret", $refresh
    $content = $content -replace "replace_with_random_internal_ml_api_key", $mlKey
    # Force strictly local DB/ML/Vite settings for team laptops
    $content = $content -replace "MONGO_URI=.*", "MONGO_URI=mongodb://127.0.0.1:27017/nextrial"
    $content = $content -replace "MONGO_DATA_DIR=.*", "MONGO_DATA_DIR=.team-data/mongo"
    $content = $content -replace "ML_SERVICE_URL=.*", "ML_SERVICE_URL=http://127.0.0.1:8000"
    $content = $content -replace "VITE_API_URL=.*", "VITE_API_URL=/api/v1"
    $content = $content -replace "VITE_DEMO_MODE=.*", "VITE_DEMO_MODE=true"
    $content = $content -replace "ADMIN_PASSWORD=.*", "ADMIN_PASSWORD="
    Set-Content -Path $EnvFile -Value $content -Encoding UTF8
    Write-Host "[OK] Environment (.env): Created locally from .env.example with random JWT/ML keys (local MongoDB only)." -ForegroundColor Green
} else {
    Write-Host "[OK] Environment (.env): Existing .env file preserved (never overwritten)." -ForegroundColor Green
}

# ------------------------------------------------------------------
# 7. Verify ML model artifact & SHA-256 integrity
# ------------------------------------------------------------------
$modelPath = Join-Path $MlDir "artifacts\model.pkl"
$shaPath = Join-Path $MlDir "artifacts\model.sha256"
if (-not (Test-Path $modelPath) -or -not (Test-Path $shaPath)) {
    throw "Missing ML model artifacts in $MlDir\artifacts. Ensure Git repository is intact."
}
$expectedHash = ((Get-Content $shaPath -Raw).Split(" ", [System.StringSplitOptions]::RemoveEmptyEntries)[0]).Trim().ToLowerInvariant()
$actualHash = (Get-FileHash -Path $modelPath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualHash -ne $expectedHash) {
    throw "ML model SHA-256 verification failed! Expected $expectedHash, got $actualHash"
}
Write-Host "[OK] ML Model SHA-256 : Verified v1.0-rf artifact integrity ($($actualHash.Substring(0,12))...)" -ForegroundColor Green

Write-Host ""
Write-Host "============================================================" -ForegroundColor Green
Write-Host " NexTrial Team Local Setup Complete!" -ForegroundColor Green
Write-Host "============================================================" -ForegroundColor Green
Write-Host "Write-Host "  Next step - launch NexTrial locally:" -ForegroundColor White
Write-Host "    .\scripts\start-team-demo.ps1" -ForegroundColor Cyan
Write-Host ""
Write-Host "  Stop NexTrial safely (preserves .team-data\mongo\):" -ForegroundColor White
Write-Host "    .\scripts\stop-team-demo.ps1" -ForegroundColor Cyan
Write-Host ""
