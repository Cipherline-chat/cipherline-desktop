# Scene calibration: how hard is what is on screen to encode? Captures the primary display with ddagrab for -Secs and reports
#  (a) the bitrate h264_nvenc needs at a FIXED quantiser (constqp 26): more bits = harder scene, and
#  (b) the mean per-pixel luma change between consecutive frames (0-255 scale) and the share of pixels that change by > 8.
# Run it while the scene (test game, BeamNG, Superposition) is on screen. -Name labels the result in runs\calib.csv.
param([string]$Name='scene', [int]$Secs=8, [int]$Fps=60, [int]$Qp=26)
$rig='C:\Users\dawson\cl-blender\rig'; $ff="$rig\tools\ffmpeg\bin\ffmpeg.exe"; $d="$rig\runs\calib-$Name"
Remove-Item $d -Recurse -Force -ErrorAction SilentlyContinue; New-Item -ItemType Directory $d | Out-Null
Push-Location $d
$src="ddagrab=output_idx=0:framerate=${Fps}:video_size=2560x1440"
& $ff -v error -y -f lavfi -i $src -t $Secs -vf "hwdownload,format=bgra,format=yuv420p" -c:v h264_nvenc -rc constqp -qp $Qp -preset p5 -bf 0 "$d\qp.mp4" 2>> "$d\ff.log"
$kbps=[math]::Round((Get-Item "$d\qp.mp4").Length*8/1000/$Secs)
# frame difference statistics on the same kind of capture (luma only)
& $ff -v error -y -f lavfi -i $src -t $Secs -vf "hwdownload,format=bgra,format=gray,split[a][b];[b]tpad=start=1[b2];[a][b2]blend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=yavg.txt" -f null - 2>> "$d\ff.log"
$y=(Select-String -Path "yavg.txt" -Pattern 'YAVG=([\d.]+)' | %{[double]$_.Matches[0].Groups[1].Value}) | Select-Object -Skip 2
$mean=[math]::Round(($y | Measure-Object -Average).Average,2)
Pop-Location
$line="{0},{1},{2},{3},{4}" -f $Name,$Qp,$kbps,$mean,$Fps
if(!(Test-Path "$rig\runs\calib.csv")){"scene,qp,fixed_qp_kbps,mean_luma_change,fps" | Out-File "$rig\runs\calib.csv" -Encoding ascii}
$line | Out-File "$rig\runs\calib.csv" -Append -Encoding ascii
"calib $line   (fixed-QP$Qp kbps at ${Fps}fps 1440p, mean abs luma change per pixel)"
