# Unattended BeamNG run: load a level, hold throttle (and a little steering), measure the scene (calib.ps1), then quit the game.
param([string]$Level='west_coast_usa', [string]$Name='beamng', [int]$LoadWait=110, [string]$Exe='share_rig')
$rig='C:\Users\dawson\cl-blender\rig'
Get-Process BeamNG.drive.x64 -ErrorAction SilentlyContinue | Stop-Process -Force
$null=Start-Process "D:\SteamLibrary\steamapps\common\BeamNG.drive\Bin64\BeamNG.drive.x64.exe" -ArgumentList "-level",$Level,"-nosteam" -WorkingDirectory "D:\SteamLibrary\steamapps\common\BeamNG.drive"
Start-Sleep -Seconds $LoadWait
& "$rig\tools\ffmpeg\bin\ffmpeg.exe" -v error -y -f lavfi -i "ddagrab=output_idx=0" -frames:v 1 -vf "hwdownload,format=bgra" "$rig\runs\$Name-shot.png"
Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int c); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra); [DllImport("user32.dll")] public static extern IntPtr FindWindow(string c, string t);'
$wt=[W.U]::FindWindow('CASCADIA_HOSTING_WINDOW_CLASS',$null); if($wt -ne [IntPtr]::Zero){ [W.U]::ShowWindow($wt,6) | Out-Null }; Start-Sleep -Seconds 1
$bw=(Get-Process BeamNG.drive.x64 | ?{$_.MainWindowHandle -ne 0} | select -First 1).MainWindowHandle
[W.U]::keybd_event(0x12,0,0,[UIntPtr]::Zero); [W.U]::keybd_event(0x12,0,2,[UIntPtr]::Zero)   # an Alt tap lets SetForegroundWindow through
[W.U]::SetForegroundWindow($bw) | Out-Null; Start-Sleep -Seconds 2
$env:BEAMNG_START='1'
$k=Start-Process powershell -WindowStyle Hidden -ArgumentList "-NoProfile","-File","$rig\scripts\keyhold.ps1","-Scan","0x11","-Secs","90" -PassThru
Start-Sleep -Seconds 6
foreach($r in 1,2){ & powershell -NoProfile -ExecutionPolicy Bypass -File "$rig\scripts\run.ps1" -Name "beamng-share-r$r" -Source "screen:0:0" -Secs 30 -Kbps 40000 -NoGame -Exe $Exe | Out-Null
  $j=Get-Content "$rig\runs\beamng-share-r$r\summary.json" -Raw | ConvertFrom-Json
  "beamng-share-r${r}: avg_fps {0:N1} maxgap {1:N0}ms stalls100 {2} kbps {3:N0} keys {4} fallback {5}" -f $j.avg_fps,$j.max_gap_ms,$j.stalls_over_100ms,$j.kbps_actual,$j.keyframes,$j.fallback_or_end }
& "$rig\tools\ffmpeg\bin\ffmpeg.exe" -v error -y -f lavfi -i "ddagrab=output_idx=0" -frames:v 1 -vf "hwdownload,format=bgra" "$rig\runs\$Name-shot2.png"
Wait-Process -Id $k.Id -ErrorAction SilentlyContinue
if($env:KEEP_BEAMNG -ne '1'){ Get-Process BeamNG.drive.x64 -ErrorAction SilentlyContinue | Stop-Process -Force }
