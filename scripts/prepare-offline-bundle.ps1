<#
.SYNOPSIS
    Prepare a secondary Native Windows offline installation bundle under offline-bundle/.
    Includes Python wheels (pip download), prebuilt client/dist, ML artifacts, and offline installer.
#>
[CmdletBinding()]
param(
    [switch]$SkipPipDownload
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$BundleDir = Join-Path $RepoRoot "offline-bundle"
$WheelsDir = Join-Path $BundleDir "wheels"
$ClientDistBundle = Join-Path $BundleDir "client-dist"
$ArtifactsBundle = Join-Path $BundleDir "ml-artifacts"

New-Item -ItemType Directory -Force -Path $BundleDir, $WheelsDir, $ClientDistBundle, $ArtifactsBundle | Out-Null

Write-Host "[NexTrial] Preparing native Windows offline bundle at $BundleDir..." -ForegroundColor Cyan

# 1. Production frontend build
Push-Location (Join-Path $RepoRoot "client")
try {
    $env:VITE_API_URL = "/api/v1"
    Write-Host "[1/4] Building production client/dist..." -ForegroundColor Cyan
    & npm run build
    if ($LASTEXITCODE -ne 0) { throw "Frontend production build failed." }
    Copy-Item -Path (Join-Path $RepoRoot "client\dist\*") -Destination $ClientDistBundle -Recurse -Force
} finally {
    Pop-Location
}

# 2. Copy ML model artifacts & demo cohort CSV
Write-Host "[2/4] Packaging verified ML model artifacts & demo cohort..." -ForegroundColor Cyan
Copy-Item -Path (Join-Path $RepoRoot "ml-service\artifacts\*") -Destination $ArtifactsBundle -Recurse -Force
Copy-Item -Path (Join-Path $RepoRoot "ml-service\data\demo_cohort_v1.csv") -Destination (Join-Path $BundleDir "demo_cohort_v1.csv") -Force

# 3. Download Python dependency wheels for offline installation on Windows
if (-not $SkipPipDownload) {
    Write-Host "[3/4] Downloading Python wheels to offline-bundle\wheels..." -ForegroundColor Cyan
    $reqPath = Join-Path $RepoRoot "ml-service\requirements.txt"
    & python -m pip download -r $reqPath -d $WheelsDir
    if ($LASTEXITCODE -ne 0) { throw "pip download failed." }
} else {
    Write-Host "[3/4] Skipping pip download (-SkipPipDownload specified)." -ForegroundColor Yellow
}

# 4. Write offline installer helper for fresh Windows laptops
Write-Host "[4/4] Writing offline-bundle\install-native-offline.ps1..." -ForegroundColor Cyan
$installerContent = @'
<#
.SYNOPSIS
    Install NexTrial Python dependencies completely offline from offline-bundle\wheels on a target Windows laptop.
#>
$ErrorActionPreference = "Stop"
$BundleDir = $PSScriptRoot
$RepoRoot = (Resolve-Path (Join-Path $BundleDir "..")).Path
$WheelsDir = Join-Path $BundleDir "wheels"
$ReqFile = Join-Path $RepoRoot "ml-service\requirements.txt"
$VenvDir = Join-Path $RepoRoot "ml-service\.venv"

if (-not (Test-Path $WheelsDir)) {
    throw "Wheels directory missing at $WheelsDir"
}

if (-not (Test-Path $VenvDir)) {
    Write-Host "[Offline Install] Creating Python venv at $VenvDir..." -ForegroundColor Cyan
    & python -m venv $VenvDir
}

$venvPy = Join-Path $VenvDir "Scripts\python.exe"
Write-Host "[Offline Install] Installing Python packages with --no-index from $WheelsDir..." -ForegroundColor Cyan
& $venvPy -m pip install --no-index --find-links $WheelsDir -r $ReqFile
if ($LASTEXITCODE -ne 0) { throw "Offline pip install failed." }

$distTarget = Join-Path $RepoRoot "client\dist"
if (-not (Test-Path (Join-Path $distTarget "index.html"))) {
    New-Item -ItemType Directory -Force -Path $distTarget | Out-Null
    Copy-Item -Path (Join-Path $BundleDir "client-dist\*") -Destination $distTarget -Recurse -Force
}

Write-Host "[Offline Install] Complete. Ensure server/node_modules is present, then run .\scripts\start-demo.ps1 -Native" -ForegroundColor Green
'@
Set-Content -Path (Join-Path $BundleDir "install-native-offline.ps1") -Value $installerContent -Encoding UTF8

$wheelCount = (Get-ChildItem -Path $WheelsDir -Filter "*.whl" -ErrorAction SilentlyContinue).Count
Write-Host "[NexTrial] Offline bundle ready ($wheelCount Python wheels + production frontend + ML artifacts)." -ForegroundColor Green
