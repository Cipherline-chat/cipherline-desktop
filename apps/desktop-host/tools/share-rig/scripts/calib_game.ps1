param([string]$Name='game-hard', [int]$Cap=80)
$rig='C:\Users\dawson\cl-blender\rig'; $d="$rig\runs\calibgame"; New-Item -ItemType Directory $d -Force | Out-Null
$g=Start-Process "$rig\game\game.exe" -ArgumentList "--secs",60,"--cap",$Cap,"--gpu",90,"--log","$d\game.csv" -WorkingDirectory $d -PassThru
Start-Sleep -Seconds 14
& powershell -NoProfile -ExecutionPolicy Bypass -File "$rig\scripts\calib.ps1" -Name $Name
Stop-Process -Id $g.Id -Force -ErrorAction SilentlyContinue
