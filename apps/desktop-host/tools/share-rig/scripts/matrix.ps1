# Runs a list of scenarios and writes runs\<tag>-summary.txt (one line per run). Each scenario = name|source|kbps|extra rig args
# .\matrix.ps1 -Tag base -Reps 2 -Secs 30 -Scenarios 'screen|screen:0:0|20000|','window|window:ShareRigGame|20000|'
param([string]$File='', [string]$Tag='m', [int]$Reps=1, [int]$Secs=30, [string[]]$Scenarios, [int]$Fps=90, [int]$Gpu=90, [string]$Exe='share_rig')
if($File){$Scenarios=Get-Content $File | ?{$_}}
$rig='C:\Users\dawson\cl-blender\rig'; $lines=@()
foreach($r in 1..$Reps){ foreach($sc in $Scenarios){
  $p=$sc.Split('|'); $n="$Tag-$($p[0])-r$r"
  $l = & powershell -NoProfile -ExecutionPolicy Bypass -File "$rig\scripts\run.ps1" -Name $n -Source $p[1] -Kbps ([int]$p[2]) -Secs $Secs -Fps $Fps -Gpu $Gpu -RigArgs ("--x " + $p[3]) -Exe $Exe | Select-Object -Last 1
  $lines += $l; $l
  Start-Sleep -Seconds 3
}}
$lines | Out-File "$rig\runs\$Tag-summary.txt"
