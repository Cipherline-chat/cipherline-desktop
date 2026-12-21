<#
 Cipherline Next screen-share fallback test (for testers on AMD, Intel, NVIDIA, no-GPU, laptop and VM PCs).

 What it does: runs the REAL share encoder pipeline (the same code Cipherline Next uses) against your main screen for a few seconds at a time,
 first untouched, then with each encoder failure injected one at a time, and checks that a failing encoder never leaves you with a silent,
 dead share: either video keeps flowing on the next encoder, or the share ends and says so within a few seconds.
 It sends nothing anywhere. It writes a report folder you can zip and send back.

 How to run (about 4 minutes; leave the mouse alone and keep a window or two moving on the main screen, e.g. a video):
   1. Unzip the kit anywhere. Right-click the folder -> Open in Terminal (a normal terminal, not as administrator).
   2. powershell -ExecutionPolicy Bypass -File .\Run-ShareLadderTest.ps1
   3. Send the file  ShareLadderReport-<computer>-<date>.zip  that appears next to this script.
 Optional: -Secs 12 (seconds per scenario), -Source screen:0:0 (another display = screen:1:0), -RigExe path\to\share_rig.exe
#>
param([int]$Secs = 12, [string]$Source = 'screen:0:0', [string]$RigExe = '', [int]$Fps = 60, [int]$Kbps = 8000)
$ErrorActionPreference = 'Continue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $RigExe) { $RigExe = Join-Path $here 'share_rig.exe' }
if (-not (Test-Path $RigExe)) { Write-Host "share_rig.exe not found next to this script ($RigExe)" -ForegroundColor Red; exit 2 }
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$name = "ShareLadderReport-$($env:COMPUTERNAME)-$stamp"
$out = Join-Path $here $name
New-Item -ItemType Directory $out | Out-Null
$env:CL_SHARE_TEST = '1'

# ── what this PC is ──
$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object { [ordered]@{ name = $_.Name; driver = $_.DriverVersion; driverDate = "$($_.DriverDate)"; vramMB = [math]::Round($_.AdapterRAM / 1MB); pnp = $_.PNPDeviceID } })
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$os = Get-CimInstance Win32_OperatingSystem
$sys = Get-CimInstance Win32_ComputerSystem
$machine = [ordered]@{
    computer = $env:COMPUTERNAME; model = "$($sys.Manufacturer) $($sys.Model)"; os = "$($os.Caption) $($os.BuildNumber)"; cpu = $cpu.Name; cores = $cpu.NumberOfLogicalProcessors
    ramGB = [math]::Round($sys.TotalPhysicalMemory / 1GB); gpus = $gpus; remoteSession = [bool]$env:SESSIONNAME -and ($env:SESSIONNAME -like 'RDP*'); date = (Get-Date).ToString('o')
}
Write-Host "PC: $($machine.model), $($machine.cpu), GPUs: $(($gpus | ForEach-Object { $_.name }) -join ' + ')"

function Run-Scenario([string]$id, [string]$fault, [string]$expect, [int]$faultAtS) {
    $dir = Join-Path $out $id
    $a = @('--source', $Source, '--out', $dir, '--fps', $Fps, '--secs', $Secs, '--kbps', $Kbps)
    if ($fault) { $a += @('--fault', $fault) }
    Write-Host ("  {0,-22} {1}" -f $id, $fault)
    $p = Start-Process -FilePath $RigExe -ArgumentList $a -NoNewWindow -Wait -PassThru -RedirectStandardOutput "$out\$id.stdout.txt" -RedirectStandardError "$out\$id.stderr.txt"
    $sum = $null
    if (Test-Path "$dir\summary.json") { $sum = Get-Content "$dir\summary.json" -Raw | ConvertFrom-Json }
    $r = [ordered]@{ id = $id; fault = $fault; expect = $expect; exitCode = $p.ExitCode; pass = $false; why = '' }
    if (-not $sum) { $r.why = 'the share test did not produce a summary (it crashed or could not capture)'; return $r }
    $notices = @($sum.ladder_events | Where-Object { $_.notice })
    $r.rungs = @($sum.ladder_events | ForEach-Object { $_.report.rung } | Select-Object -Unique)
    $r.aus = $sum.aus; $r.avgFps = [math]::Round($sum.avg_fps, 1); $r.firstAuS = $sum.first_au_s; $r.lastAuS = $sum.last_au_s
    $r.endedEarly = [bool]$sum.ended_early; $r.notices = @($notices | ForEach-Object { $_.notice })
    $r.encoder = $sum.encoder; $r.maxGapMs = $sum.max_gap_ms
    $r.ladder = ($sum.ladder_events | Select-Object -Last 1).report
    $flowAfter = ($sum.last_au_s -ne $null) -and ($sum.last_au_s -ge ($Secs - 2))
    $started = ($sum.first_au_s -ne $null) -and ($sum.first_au_s -le 5)
    switch ($expect) {
        'video' {   # a healthy start, or recovery on the same / the next encoder: video must be flowing at the end
            if (-not $started) { $r.why = 'SILENT: no video within 5 s and no message' }
            elseif (-not $flowAfter) { $r.why = 'video stopped and the share did not recover' }
            else { $r.pass = $true; $r.why = 'video flowing to the end' }
        }
        'video_or_notice' {   # recovered, or ended with a clear message promptly
            if ($flowAfter) { $r.pass = $true; $r.why = 'recovered: video flowing to the end' }
            elseif ($sum.ended_early -and $notices.Count -gt 0) { $r.pass = $true; $r.why = "ended with a message ($($r.notices -join ','))" }
            elseif ($sum.ended_early) { $r.why = 'ended but the sender would get no explanation' }
            else { $r.why = 'SILENT: the share neither recovered nor ended' }
        }
        'notice' {   # no encoder is possible: must decline at once, with a message, never start silently
            if ($sum.ended_early -and $notices.Count -gt 0 -and ($sum.last_au_s -eq $null -or $sum.last_au_s -le 6)) { $r.pass = $true; $r.why = "declined with a message ($($r.notices -join ','))" }
            elseif (-not $sum.ended_early -and $flowAfter) { $r.why = 'unexpected: video kept flowing' }
            else { $r.why = 'SILENT or no message' }
        }
    }
    return $r
}

# ── 1. untouched run: tells us which encoder this PC uses ──
Write-Host 'Running scenarios...'
$results = @()
$base = Run-Scenario 'base' '' 'video_or_notice' 0
$results += $base
$first = $null
if ($base.ladder -and $base.ladder.order) { $first = $base.ladder.order[0] }
# ── 2. fail the real encoder every way it can fail ──
if ($first -and $first -in @('nvenc', 'amf', 'qsv', 'mf')) {
    $results += Run-Scenario "first-rung-open-fails" "$($first):open_fail!" 'video_or_notice' 0
    $results += Run-Scenario "first-rung-stalls-once" "$($first):stall@3" 'video_or_notice' 3
    $results += Run-Scenario "first-rung-stalls-always" "$($first):stall@3!" 'video_or_notice' 3
    $results += Run-Scenario "first-rung-never-starts" "$($first):zero_frames@0!" 'video_or_notice' 0
    $results += Run-Scenario "first-rung-device-lost" "$($first):device_lost@3" 'video_or_notice' 3
    $results += Run-Scenario "display-change" "$($first):display_change@3" 'video_or_notice' 3
}
$results += Run-Scenario 'no-hardware-encoder' 'hw:off' 'notice' 0
$results += Run-Scenario 'no-gpu-at-all' 'adapter:software' 'notice' 0

$pass = @($results | Where-Object { $_.pass }).Count
$summary = [ordered]@{ machine = $machine; secsPerScenario = $Secs; source = $Source; rigFirstRung = $first; passed = $pass; total = $results.Count; results = $results }
$summary | ConvertTo-Json -Depth 12 | Set-Content (Join-Path $out 'report.json') -Encoding UTF8
$lines = @("Cipherline Next share ladder test", "PC: $($machine.model) | $($machine.cpu) | $($machine.cores) threads | $($machine.os)", "GPUs: $(($gpus | ForEach-Object { "$($_.name) (driver $($_.driver))" }) -join ' + ')", "First encoder tried: $first", "Result: $pass of $($results.Count) scenarios passed", '')
foreach ($r in $results) { $lines += ("{0,-4} {1,-26} {2}" -f ($(if ($r.pass) { 'PASS' } else { 'FAIL' })), $r.id, $r.why) }
$lines | Set-Content (Join-Path $out 'report.txt') -Encoding UTF8
$lines | ForEach-Object { Write-Host $_ }
Get-ChildItem $out -Recurse -Filter 'stream.h264' | Remove-Item -Force   # the video bytes stay on this PC; the report does not need them
Compress-Archive -Path $out -DestinationPath "$out.zip" -Force
Write-Host ''
Write-Host "Done. Please send: $out.zip" -ForegroundColor Green
exit $(if ($pass -eq $results.Count) { 0 } else { 1 })
