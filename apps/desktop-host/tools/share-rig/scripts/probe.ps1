# Game + WGC probe: .\probe.ps1 -Tag x -Variants "2,2,0,0","4,2,0,0"   (each = pool,div,copy,gpuprio)
param([string]$Tag="p", [string]$Variants, [int]$Secs=20)
$rig='C:\Users\dawson\cl-blender\rig'; $out="$rig\runs\probe-$Tag.txt"; Remove-Item $out -ErrorAction SilentlyContinue
foreach($v in ($Variants -split "\|")){
  $p=$v.Split(',')
  $game=Start-Process "$rig\game\game.exe" -ArgumentList "--secs",($Secs+30),"--cap",80,"--gpu",90,"--log","$rig\runs\probe-game.csv" -WorkingDirectory "$rig\runs" -PassThru
  Start-Sleep -Seconds 14
  $r = & "$rig\target\release\examples\wgc_probe.exe" --source window:ShareRigGame --secs $Secs --pool $p[0] --div $p[1] --copy $p[2] --gpu-prio $p[3] 2>&1 | Select-Object -Last 1
  Stop-Process -Id $game.Id -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2
  "$v => $r" | Tee-Object -FilePath $out -Append
}
