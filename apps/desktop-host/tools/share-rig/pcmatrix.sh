#!/usr/bin/env bash
# usage: pcmatrix.sh <scen file name in scripts\> <tag> <reps> [secs]   (syncs nothing; run pcsync.sh first)
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
J=$(mktemp)
printf 'powershell -NoProfile -ExecutionPolicy Bypass -File C:\\Users\\dawson\\cl-blender\\rig\\scripts\\matrix.ps1 -File C:\\Users\\dawson\\cl-blender\\rig\\scripts\\%s -Tag %s -Reps %s -Secs %s\r\n' "$1" "$2" "$3" "${4:-30}" > "$J"
exec bash "$HERE/pcjob.sh" "$J" $(( ${3} * 90 * $(wc -l < "$HERE/scripts/$1") + 120 ))
