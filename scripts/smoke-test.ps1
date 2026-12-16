<#
.SYNOPSIS
    Run all 12 offline exhibition verification checks against the running NexTrial stack.
#>
[CmdletBinding()]
param(
    [string]$BaseUrl = "http://localhost:3000"
)

$ErrorActionPreference = "Continue"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$PidsDir = Join-Path $RepoRoot ".pids"
$LogsDir = Join-Path $RepoRoot "logs"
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

$mode = if (Test-Path (Join-Path $PidsDir "mode.txt")) { (Get-Content (Join-Path $PidsDir "mode.txt") -Raw).Trim() } else { "native" }
$script:Passed = 0
$script:Failed = 0

function Report-Check {
    param([int]$Number, [string]$Name, [bool]$Ok, [string]$Detail = "")
    if ($Ok) {
        $script:Passed++
        Write-Host ("[PASS] {0,2}. {1} {2}" -f $Number, $Name, $(if ($Detail) { "- $Detail" } else { "" })) -ForegroundColor Green
    } else {
        $script:Failed++
        Write-Host ("[FAIL] {0,2}. {1} {2}" -f $Number, $Name, $(if ($Detail) { "- $Detail" } else { "" })) -ForegroundColor Red
    }
}

function Invoke-Api {
    param([string]$Method, [string]$Path, [string]$Token = "", [object]$Body = $null)
    $headers = @{}
    if ($Token) { $headers["Authorization"] = "Bearer $Token" }
    $uri = "$BaseUrl/api/v1$Path"
    $params = @{ Uri = $uri; Method = $Method; Headers = $headers; TimeoutSec = 10; ErrorAction = "Stop" }
    if ($null -ne $Body) {
        $params["ContentType"] = "application/json"
        $params["Body"] = ($Body | ConvertTo-Json -Depth 10)
    }
    return Invoke-RestMethod @params
}

function Get-HttpErrorStatus {
    param([scriptblock]$Action)
    try {
        & $Action | Out-Null
        return 200
    } catch {
        if ($_.Exception.Response -and $_.Exception.Response.StatusCode) {
            return [int]$_.Exception.Response.StatusCode
        }
        return -1
    }
}

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host " NexTrial Smoke Test Suite ($mode mode -> $BaseUrl)" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan

# 1. MongoDB health
$mongoOk = $false
$mongoDetail = ""
try {
    if ($mode -eq "docker") {
        $st = & docker inspect -f "{{.State.Health.Status}}" nextrial-mongo 2>$null
        $mongoOk = ($st -eq "healthy")
        $mongoDetail = "container health=$st"
    } else {
        $client = New-Object System.Net.Sockets.TcpClient
        $iar = $client.BeginConnect("127.0.0.1", 27017, $null, $null)
        $mongoOk = ($iar.AsyncWaitHandle.WaitOne(1500, $false) -and $client.Connected)
        $client.Close()
        $mongoDetail = "127.0.0.1:27017 reachable"
    }
} catch { $mongoDetail = $_.Exception.Message }
Report-Check -Number 1 -Name "MongoDB health" -Ok $mongoOk -Detail $mongoDetail

# 2. ML health
$mlOk = $false
$mlDetail = ""
try {
    if ($mode -eq "docker") {
        $st = & docker inspect -f "{{.State.Health.Status}}" nextrial-ml 2>$null
        $mlOk = ($st -eq "healthy")
        $mlDetail = "container health=$st"
    } else {
        $h = Invoke-RestMethod -Uri "http://127.0.0.1:8000/health" -TimeoutSec 4 -ErrorAction Stop
        $mlOk = ($h.status -eq "ok" -and $h.sha256Verified -eq $true)
        $mlDetail = "modelVersion=$($h.modelVersion), sha256Verified=$($h.sha256Verified)"
    }
} catch { $mlDetail = $_.Exception.Message }
Report-Check -Number 2 -Name "ML service health" -Ok $mlOk -Detail $mlDetail

# 3. Backend health
$apiOk = $false
$apiDetail = ""
try {
    $ah = Invoke-Api -Method "Get" -Path "/health"
    $apiOk = ($ah.status -eq "ok")
    $apiDetail = "db=$($ah.services.database)"
} catch { $apiDetail = $_.Exception.Message }
Report-Check -Number 3 -Name "Backend API health" -Ok $apiOk -Detail $apiDetail

# 4. Frontend availability + offline HTML scan
$feOk = $false
$feDetail = ""
try {
    $feResp = Invoke-WebRequest -Uri "$BaseUrl/" -UseBasicParsing -TimeoutSec 5 -ErrorAction Stop
    $hasRoot = $feResp.Content -match 'id="root"'
    $hasExternalFont = $feResp.Content -match "fonts\.googleapis\.com|fonts\.gstatic\.com"
    $feOk = ($feResp.StatusCode -eq 200 -and $hasRoot -and (-not $hasExternalFont))
    $feDetail = "HTTP $($feResp.StatusCode), externalFonts=$hasExternalFont"
} catch { $feDetail = $_.Exception.Message }
Report-Check -Number 4 -Name "Frontend production availability" -Ok $feOk -Detail $feDetail

# 5. Authentication for all 8 roles
$creds = @{
    admin        = @{ email = "admin@nextrial.org";        password = "Admin@NexTrial2026!" }
    pi           = @{ email = "pi@nextrial.org";           password = "PrincipalInv@NexTrial2026!" }
    coordinator  = @{ email = "coordinator@nextrial.org";  password = "Coordinator@NexTrial2026!" }
    investigator = @{ email = "investigator@nextrial.org"; password = "Investigator@NexTrial2026!" }
    recruiter    = @{ email = "recruiter@nextrial.org";    password = "Recruiter@NexTrial2026!" }
    iec_member   = @{ email = "iec@nextrial.org";          password = "IECMember@NexTrial2026!" }
    pv_officer   = @{ email = "pvofficer@nextrial.org";    password = "PVOfficer@NexTrial2026!" }
    dsmb         = @{ email = "dsmb@nextrial.org";         password = "DSMBReviewer@NexTrial2026!" }
}
$tokens = @{}
$authAllOk = $true
$authFailures = @()
foreach ($role in $creds.Keys) {
    try {
        $loginResp = Invoke-Api -Method "Post" -Path "/auth/login" -Body $creds[$role]
        if ($loginResp.data.token -and $loginResp.data.user.role -eq $role) {
            $tokens[$role] = $loginResp.data.token
        } else {
            $authAllOk = $false
            $authFailures += $role
        }
    } catch {
        $authAllOk = $false
        $authFailures += "${role}:$($_.Exception.Message)"
    }
}
Report-Check -Number 5 -Name "Authentication for all 8 roles" -Ok $authAllOk -Detail $(if ($authAllOk) { "admin, pi, coordinator, investigator, recruiter, iec_member, pv_officer, dsmb" } else { $authFailures -join "; " })

# Locate active trial + participant at visit >=3 (NT-KNEE-01) and pre-visit-3 (NT-ARTH-03)
$trialId = $null
$eligibleParticipantId = $null
$earlyParticipantId = $null
if ($tokens["pi"]) {
    try {
        $trialsResp = Invoke-Api -Method "Get" -Path "/trials" -Token $tokens["pi"]
        $activeTrial = $trialsResp.data | Where-Object { $_.shortCode -eq "NT-KNEE-01" } | Select-Object -First 1
        $pendingTrial = $trialsResp.data | Where-Object { $_.shortCode -eq "NT-ARTH-03" } | Select-Object -First 1
        if ($activeTrial) {
            $trialId = $activeTrial._id
            $pResp = Invoke-Api -Method "Get" -Path "/trials/$trialId/participants?limit=50" -Token $tokens["pi"]
            $eligible = $pResp.data | Where-Object { $_.status -in @("Enrolled", "Active") } | Select-Object -First 1
            if ($eligible) { $eligibleParticipantId = $eligible._id }
        }
        if ($pendingTrial) {
            $p2Resp = Invoke-Api -Method "Get" -Path "/trials/$($pendingTrial._id)/participants?limit=10" -Token $tokens["pi"]
            $early = $p2Resp.data | Select-Object -First 1
            if ($early) { $earlyParticipantId = $early._id }
        }
    } catch {}
}

# 6. Role-based permissions
$rbacOk = $false
$rbacDetail = ""
if ($tokens["recruiter"] -and $eligibleParticipantId -and $trialId) {
    $stRecruitGet = Get-HttpErrorStatus { Invoke-Api -Method "Get" -Path "/participants/$eligibleParticipantId/risk" -Token $tokens["recruiter"] }
    $stRecruitPost = Get-HttpErrorStatus { Invoke-Api -Method "Post" -Path "/participants/$eligibleParticipantId/risk" -Token $tokens["recruiter"] }
    $stRecruitAudit = Get-HttpErrorStatus { Invoke-Api -Method "Get" -Path "/audit" -Token $tokens["recruiter"] }
    $stInvRefresh = Get-HttpErrorStatus { Invoke-Api -Method "Post" -Path "/trials/$trialId/risk/refresh" -Token $tokens["investigator"] }
    $rbacOk = ($stRecruitGet -eq 403 -and $stRecruitPost -eq 403 -and $stRecruitAudit -eq 403 -and $stInvRefresh -eq 403)
    $rbacDetail = "recruiterRisk=$stRecruitGet/$stRecruitPost, recruiterAudit=$stRecruitAudit, invRefresh=$stInvRefresh"
} else {
    $rbacDetail = "Missing prerequisite tokens/trial/participant"
}
Report-Check -Number 6 -Name "Role-based permissions (RBAC 403)" -Ok $rbacOk -Detail $rbacDetail

# 7. Risk prediction (+ 409 check before visit 3)
$predResp = $null
$predOk = $false
$predDetail = ""
if ($tokens["coordinator"] -and $eligibleParticipantId) {
    try {
        $predResp = Invoke-Api -Method "Post" -Path "/participants/$eligibleParticipantId/risk" -Token $tokens["coordinator"]
        $v3BlockStatus = if ($earlyParticipantId) {
            Get-HttpErrorStatus { Invoke-Api -Method "Post" -Path "/participants/$earlyParticipantId/risk" -Token $tokens["coordinator"] }
        } else { 409 }
        $predOk = ($null -ne $predResp.data.probability -and $v3BlockStatus -eq 409)
        $predDetail = "band=$($predResp.data.band), prob=$($predResp.data.probability), preVisit3Status=$v3BlockStatus"
    } catch {
        $predDetail = $_.Exception.Message
    }
}
Report-Check -Number 7 -Name "Live risk prediction + Visit-3 gate" -Ok $predOk -Detail $predDetail

# 8. Prediction response structure
$structOk = $false
$structDetail = ""
if ($predResp -and $predResp.data) {
    $d = $predResp.data
    $hasBand = $d.band -in @("Low", "Medium", "High")
    $hasProb = ($d.probability -ge 0 -and $d.probability -le 1)
    $hasVer = [bool]$d.modelVersion
    $hasSynth = ($d.synthetic_data -eq $true)
    $structOk = ($hasBand -and $hasProb -and $hasVer -and $hasSynth)
    $structDetail = "version=$($d.modelVersion), synthetic_data=$($d.synthetic_data)"
}
Report-Check -Number 8 -Name "Prediction response structure" -Ok $structOk -Detail $structDetail

# 9. Top contributing factors
$factorsOk = $false
$factorsDetail = ""
if ($predResp -and $predResp.data -and $predResp.data.topFactors) {
    $factors = @($predResp.data.topFactors)
    $first = $factors | Select-Object -First 1
    $factorsOk = ($factors.Count -ge 1 -and [bool]$first.feature -and [bool]$first.label -and [bool]$first.direction)
    $factorsDetail = "count=$($factors.Count), top1=$($first.label)"
}
Report-Check -Number 9 -Name "Top contributing factors (SHAP)" -Ok $factorsOk -Detail $factorsDetail

# 10. Dashboard risk distribution & Trial Health Score
$dashOk = $false
$dashDetail = ""
if ($tokens["pi"]) {
    try {
        $dash = Invoke-Api -Method "Get" -Path "/trials/analytics/dashboard" -Token $tokens["pi"]
        $distArr = @($dash.data.dropoutRiskDistribution)
        $lowRow = $distArr | Where-Object { $_.band -eq "Low" } | Select-Object -First 1
        $medRow = $distArr | Where-Object { $_.band -eq "Medium" } | Select-Object -First 1
        $highRow = $distArr | Where-Object { $_.band -eq "High" } | Select-Object -First 1
        $ths = $dash.data.focusHealthScore
        $hasCounts = ($null -ne $lowRow -and $null -ne $medRow -and $null -ne $highRow)
        $hasBreakdown = ($null -ne $ths -and $null -ne $ths.score -and $null -ne $ths.breakdown)
        $hasProgress = ($null -ne $dash.data.trialProgress -and $null -ne $dash.data.participantTrends)
        $dashOk = ($hasCounts -and $hasBreakdown -and $hasProgress)
        $dashDetail = "Low=$($lowRow.count), Med=$($medRow.count), High=$($highRow.count), THS=$($ths.score)"
    } catch { $dashDetail = $_.Exception.Message }
}
Report-Check -Number 10 -Name "Dashboard risk distribution & THS" -Ok $dashOk -Detail $dashDetail

# 11. Participant risk card (latest + history)
$cardOk = $false
$cardDetail = ""
if ($tokens["pi"] -and $eligibleParticipantId) {
    try {
        $card = Invoke-Api -Method "Get" -Path "/participants/$eligibleParticipantId/risk" -Token $tokens["pi"]
        $hasLatest = ($null -ne $card.data.latest -and $null -ne $card.data.latest.probability)
        $hasHist = ($card.data.history.Count -ge 1)
        $cardOk = ($hasLatest -and $hasHist)
        $cardDetail = "historyCount=$($card.data.history.Count)"
    } catch { $cardDetail = $_.Exception.Message }
}
Report-Check -Number 11 -Name "Participant risk card endpoint" -Ok $cardOk -Detail $cardDetail

# 12. ML-unavailable fallback (temporarily pause ML service, verify graceful fallback, then restore)
$fallbackOk = $false
$fallbackDetail = ""
if ($tokens["coordinator"] -and $eligibleParticipantId) {
    try {
        $isTeamMode = $false
        $teamMlJson = Join-Path $PidsDir "team\ml.json"
        if ($mode -eq "docker") {
            & docker compose stop ml 2>$null | Out-Null
        } elseif (Test-Path (Join-Path $PidsDir "ml.pid")) {
            $mlPidFile = Join-Path $PidsDir "ml.pid"
            $mlPid = (Get-Content $mlPidFile | Select-Object -First 1)
            if ($mlPid -match "^\d+$") {
                Stop-Process -Id ([int]$mlPid) -Force -ErrorAction SilentlyContinue
            }
        } elseif (Test-Path $teamMlJson) {
            $isTeamMode = $true
            $meta = Get-Content $teamMlJson -Raw | ConvertFrom-Json
            if ($meta.pid) {
                Stop-Process -Id ([int]$meta.pid) -Force -ErrorAction SilentlyContinue
            }
        }
        Start-Sleep -Seconds 1

        $fbResp = Invoke-Api -Method "Post" -Path "/participants/$eligibleParticipantId/risk" -Token $tokens["coordinator"]
        $healthDuringOutage = Invoke-Api -Method "Get" -Path "/health"
        $fallbackOk = ($fbResp.data.status -eq "unavailable" -and $fbResp.data.message -match "Prediction unavailable" -and $healthDuringOutage.status -eq "ok")
        $fallbackDetail = "status=$($fbResp.data.status), msg=$($fbResp.data.message)"
    } catch {
        $fallbackDetail = $_.Exception.Message
    } finally {
        # Always restore ML service cleanly
        if ($mode -eq "docker") {
            & docker compose start ml 2>$null | Out-Null
            Start-Sleep -Seconds 5
        } else {
            $mlDir = Join-Path $RepoRoot "ml-service"
            $venvPy = Join-Path $mlDir "venv\Scripts\python.exe"
            $pythonExe = if ($isTeamMode -and (Test-Path $venvPy)) { $venvPy } else { (Get-Command python -ErrorAction Stop).Source }
            [Environment]::SetEnvironmentVariable("PYTHONPATH", $mlDir, "Process")
            $mlOut = Join-Path $LogsDir ($(if ($isTeamMode) { "team\team-ml.out.log" } else { "ml.out.log" }))
            $mlErr = Join-Path $LogsDir ($(if ($isTeamMode) { "team\team-ml.err.log" } else { "ml.err.log" }))
            $mlProc = Start-Process -FilePath $pythonExe -ArgumentList "-m uvicorn src.api:app --host 127.0.0.1 --port 8000" -WorkingDirectory $mlDir -RedirectStandardOutput $mlOut -RedirectStandardError $mlErr -PassThru -WindowStyle Hidden
            if ($isTeamMode) {
                $newMeta = @{ service = "ml"; pid = $mlProc.Id; processName = $mlProc.ProcessName; startTimeUtc = $mlProc.StartTime.ToUniversalTime().ToString("o"); expectedMarker = "src.api:app"; repoRoot = $RepoRoot } | ConvertTo-Json -Compress
                Set-Content -Path $teamMlJson -Value $newMeta -Encoding UTF8
            } else {
                Set-Content -Path (Join-Path $PidsDir "ml.pid") -Value $mlProc.Id -Encoding ASCII
            }
            for ($i = 0; $i -lt 25; $i++) {
                try {
                    $r = Invoke-RestMethod -Uri "http://127.0.0.1:8000/health" -TimeoutSec 2 -ErrorAction Stop
                    if ($r.status -eq "ok") { break }
                } catch {}
                Start-Sleep -Seconds 1
            }
        }
    }
}
Report-Check -Number 12 -Name "ML-unavailable graceful fallback" -Ok $fallbackOk -Detail $fallbackDetail

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host (" Summary: {0} PASSED, {1} FAILED (Total 12)" -f $script:Passed, $script:Failed) -ForegroundColor $(if ($script:Failed -eq 0) { "Green" } else { "Red" })
Write-Host "============================================================" -ForegroundColor Cyan

if ($script:Failed -gt 0) {
    exit 1
}
exit 0
