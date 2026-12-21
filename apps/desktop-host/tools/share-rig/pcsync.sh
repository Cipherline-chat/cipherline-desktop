#!/usr/bin/env bash
# Copy the host source + the rig scripts to the gaming PC (rig\src, rig\game) and build the rig example there.
set -eu
K="-i $HOME/.ssh/cipherline_pc -o IdentitiesOnly=yes"; H=dawson@192.168.1.180; HERE=$(cd "$(dirname "$0")" && pwd); HOST=$(cd "$HERE/../.." && pwd)
tar cf - -C "$HOST" --exclude=target --exclude=node_modules --exclude=poc-dist . | ssh $K $H "rmdir /s /q C:\Users\dawson\cl-blender\rig\src 2>nul & mkdir C:\Users\dawson\cl-blender\rig\src && tar xf - -C C:\Users\dawson\cl-blender\rig\src"
tar cf - -C "$HERE" game scripts 2>/dev/null | ssh $K $H "tar xf - -C C:\Users\dawson\cl-blender\rig"
