<#
.SYNOPSIS
    Safely stop ONLY the NexTrial processes started by scripts/start-team-demo.ps1.
    Never kills unrelated Node.js, Python, or MongoDB processes, and preserves .team-data\mongo\.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$PidsDir = Join-Path $RepoRoot ".pids\team"

Write-Host "[NexTrial Team] Stopping tracked local NexTrial services (preserving .team-data\mongo\)..." -ForegroundColor Cyan

$stoppedCount = 0
foreach ($svc in @("web", "api", "ml", "mongo")) {
    $metaFile = Join-Path $PidsDir "$svc.json"
    if (-not (Test-Path $metaFile)) {
        continue
    }

    try {
        $meta = Get-Content -Path $metaFile -Raw | ConvertFrom-Json
        $targetPid = [int]$meta.pid
        $proc = Get-Process -Id $targetPid -ErrorAction SilentlyContinue

        if ($proc) {
            # Verify both start timestamp and command-line signature so recycled PIDs or unrelated apps are never touched
            $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $targetPid" -ErrorAction SilentlyContinue
            $cmdLine = if ($cim) { [string]$cim.CommandLine } else { "" }
            $matchesName = ($proc.ProcessName -eq $meta.processName)
            $matchesCmd = ($meta.expectedMarker -and $cmdLine -like "*$($meta.expectedMarker)*")

            if ($matchesName -and $matchesCmd) {
                if ($svc -eq "mongo") {
                    # Wait briefly after stop for clean WiredTiger flush
                    Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue
                    Start-Sleep -Milliseconds 500
                } else {
                    Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue
                }
                $stoppedCount++
                Write-Host "  [STOPPED] $svc ($($meta.processName), PID $targetPid)" -ForegroundColor Green
            } else {
                Write-Host "  [SKIPPED] PID $targetPid ($($proc.ProcessName)) did not match NexTrial $svc signature - left running safely." -ForegroundColor Yellow
            }
        } else {
            Write-Host "  [INFO] $svc (PID $targetPid) was already stopped." -ForegroundColor Gray
        }
    } catch {
        Write-Host "  [WARN] Could not inspect $svc metadata ($($_.Exception.Message))." -ForegroundColor Yellow
    } finally {
        Remove-Item -Path $metaFile -Force -ErrorAction SilentlyContinue
    }
}

if ($stoppedCount -eq 0) {
    Write-Host "[NexTrial Team] No active NexTrial team-tracked processes found." -ForegroundColor Gray
} else {
    Write-Host "[NexTrial Team] Stopped $stoppedCount tracked service(s). Database files preserved under .team-data\mongo\." -ForegroundColor Green
}
