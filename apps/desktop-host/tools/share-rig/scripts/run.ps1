# One rig scenario: game + GPU sampler + share_rig + score. Run inside the owner's session (schtasks cl-share-rig).
# .\run.ps1 -Name base1 [-Source window:ShareRigGame] [-Secs 30] [-Fps 90] [-Kbps 20000] [-Cap 80] [-Gpu 90] [-NoGame] [-RigArgs "..."]
param([string]$Name='run', [string]$Source='window:ShareRigGame', [int]$Secs=30, [int]$Fps=90, [int]$Kbps=20000, [int]$Cap=80, [int]$Gpu=90, [switch]$NoGame, [string]$RigArgs='', [string]$Exe='share_rig')
$ErrorActionPreference='Continue'
$rig='C:\Users\dawson\cl-blender\rig'; $dir="$rig\runs\$Name"
Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue; New-Item -ItemType Directory $dir | Out-Null
$game=$null
if(-not $NoGame){
  Remove-Item "$dir\game.ready" -ErrorAction SilentlyContinue
  $game=Start-Process "$rig\game\game.exe" -ArgumentList "--secs",($Secs+25),"--cap",$Cap,"--gpu",$Gpu,"--log","$dir\game.csv" -WorkingDirectory $dir -PassThru
  for($i=0;$i -lt 40 -and !(Test-Path "$dir\game.ready");$i++){Start-Sleep -Milliseconds 250}
  Start-Sleep -Seconds 10   # let the GPU auto-tune settle
}
$smi=Start-Process nvidia-smi -ArgumentList "--query-gpu=utilization.gpu,utilization.encoder,memory.used --format=csv,noheader -lms 500" -RedirectStandardOutput "$dir\smi.csv" -WindowStyle Hidden -PassThru
$a=@("--source",$Source,"--out",$dir,"--fps",$Fps,"--secs",$Secs,"--kbps",$Kbps)+($RigArgs -split ' ' | ?{$_})
$t0=Get-Date
& "$rig\target\release\examples\$Exe.exe" @a 2>&1 | Out-File "$dir\rig.log"
Stop-Process -Id $smi.Id -Force -ErrorAction SilentlyContinue
if($game){ Stop-Process -Id $game.Id -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 500 }
if($game){ Copy-Item "$dir\game.csv" "$dir\game.csv.bak" -ErrorAction SilentlyContinue }
& python "$rig\scripts\score.py" $dir 2>&1 | Out-File "$dir\score.log"
$s=Get-Content "$dir\summary.json" -Raw | ConvertFrom-Json
$c=Get-Content "$dir\score.json" -Raw | ConvertFrom-Json
"{0}: avg_fps {1:N1} ok_secs {2}% maxgap {3:N0}ms stalls100 {4} p95lat {5:N0}ms kbps {6:N0} keys {7} fallback {8} | vmaf {9} psnr {10} covered {11}% game_fps {12} gpu {13}%" -f $Name,$s.avg_fps,[int]$s.pct_seconds_at_target,$s.max_gap_ms,$s.stalls_over_100ms,$s.latency_ms_p95,$s.kbps_actual,$s.keyframes,$s.fallback_or_end,$c.vmaf_mean,$c.psnr_y_mean,$c.game_frames_covered_pct,$c.game_fps_mean,$c.game_gpu_util_mean
