#!/usr/bin/env bash
# Run the share-ladder fault matrix on the gaming PC in its OWN rig folder (rig-ladder\), so it never overwrites another thread's rig\src or
# job.cmd (2026-12-15: two threads syncing into rig\ clobbered each other's build). Waits for the shared rig's job to finish first, because the
# matrix needs the GPU to itself.
# usage: ladder-pc.sh [scenario file under scripts/ (default scen_ladder.txt)] [tag] [secs]
set -eu
K="-i $HOME/.ssh/cipherline_pc -o IdentitiesOnly=yes"; H=dawson@192.168.1.180
HERE=$(cd "$(dirname "$0")" && pwd); HOST=$(cd "$HERE/../.." && pwd)
SC=${1:-scen_ladder.txt}; TAG=${2:-ladder}; SECS=${3:-20}
R='C:\Users\dawson\cl-blender\rig-ladder'; S="ssh $K $H"
$S "if not exist $R mkdir $R" >/dev/null
# 1. sync source + scripts + the test game into the private folder
$S "rmdir /s /q $R\\src 2>nul & mkdir $R\\src" >/dev/null
tar cf - -C "$HOST" --exclude=target --exclude=node_modules --exclude=poc-dist . | $S "tar xf - -C $R\\src"
tar cf - -C "$HERE" game scripts | $S "tar xf - -C $R"
$S "if not exist $R\\runs mkdir $R\\runs" >/dev/null
# 2. point the copied scripts at the private folder (they hardcode ...\rig)
$S "powershell -NoProfile -Command \"Get-ChildItem $R\\scripts -File | %{ (Get-Content \$_.FullName -Raw) -replace 'cl-blender.rig\\b','cl-blender\\rig-ladder' | Set-Content \$_.FullName -NoNewline }\"" >/dev/null
# 3. the job: build into the private target dir, then the matrix
cat > /tmp/ladder-job.cmd <<JOB
@echo off
call "C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat" >nul
set RUSTUP_HOME=C:\\actions-runner\\_work\\_tool\\cipherline-next\\rustup
set CARGO_HOME=C:\\Users\\dawson\\cl-blender\\nshare\\cargo-home
set PATH=C:\\actions-runner\\_work\\_tool\\cipherline-next\\rustup\\toolchains\\stable-x86_64-pc-windows-msvc\\bin;%PATH%
set CARGO_TARGET_DIR=$R\\target
if not exist $R\\game\\game.exe ( cd /d $R\\game & cl /nologo /O2 /EHsc game.cpp d3d11.lib dxgi.lib d3dcompiler.lib user32.lib winmm.lib )
cd /d $R\\src
cargo build --release --example share_rig --no-default-features 2>&1
echo build exit %ERRORLEVEL%
cd /d $R
set CL_SHARE_TEST=1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\\matrix.ps1 -File scripts\\$SC -Tag $TAG -Reps 1 -Secs $SECS -Fps 60
JOB
printf '@echo off\r\ncd /d %s\r\ncall job.cmd > job.log 2>&1\r\necho %%ERRORLEVEL%% > job.done\r\n' "$R" > /tmp/ladder-run.cmd
printf 'CreateObject("WScript.Shell").Run "cmd /c %s\\run.cmd", 0, True\r\n' "$R" > /tmp/ladder-run.vbs
sed -i 's/$/\r/' /tmp/ladder-job.cmd
scp -q $K /tmp/ladder-job.cmd "$H:C:/Users/dawson/cl-blender/rig-ladder/job.cmd"
scp -q $K /tmp/ladder-run.cmd "$H:C:/Users/dawson/cl-blender/rig-ladder/run.cmd"
scp -q $K /tmp/ladder-run.vbs "$H:C:/Users/dawson/cl-blender/rig-ladder/run.vbs"
$S "schtasks /query /tn cl-share-ladder >nul 2>&1 || schtasks /create /tn cl-share-ladder /tr \"wscript.exe $R\\run.vbs\" /sc once /st 23:59 /sd 01/01/2030 /it /rl LIMITED /f" >/dev/null
# 4. wait for the shared rig to be idle (no job.cmd run in progress there), then run ours
for i in $(seq 1 240); do
  if $S "if exist C:\\Users\\dawson\\cl-blender\\rig\\job.done (exit 0) else (exit 1)" >/dev/null 2>&1 && ! $S "tasklist /fi \"imagename eq share_rig.exe\" | findstr share_rig" >/dev/null 2>&1; then break; fi
  sleep 15
done
$S "del $R\\job.done $R\\job.log 2>nul & schtasks /run /tn cl-share-ladder" >/dev/null
end=$((SECONDS+3000))
while [ $SECONDS -lt $end ]; do sleep 5; if $S "if exist $R\\job.done (exit 0) else (exit 1)" >/dev/null 2>&1; then break; fi; done
$S "type $R\\job.log"
