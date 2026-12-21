#!/usr/bin/env bash
# Run a cmd file on the gaming PC inside the owner's interactive session (needed for windows, WGC and GPU work).
# usage: pcjob.sh <local job.cmd> [timeout_s]   -> prints job.log; exit = job exit code. One-time: schtasks /create /tn cl-share-rig ...
set -u
K=${PC_KEY:-$HOME/.ssh/cipherline_pc}; H=${PC_HOST:-dawson@192.168.1.180}; R='C:\Users\dawson\cl-blender\rig'
S="ssh -i $K -o IdentitiesOnly=yes $H"
scp -q -i "$K" -o IdentitiesOnly=yes "$1" "$H:C:/Users/dawson/cl-blender/rig/job.cmd"
$S "del $R\\job.done $R\\job.log 2>nul & schtasks /run /tn cl-share-rig" >/dev/null
end=$((SECONDS+${2:-600}))
while [ $SECONDS -lt $end ]; do
  sleep 3
  if $S "if exist $R\\job.done (exit 0) else (exit 1)" >/dev/null 2>&1; then break; fi
done
$S "type $R\\job.log"
rc=$($S "type $R\\job.done" | tr -d '\r\n ')
exit "${rc:-99}"
