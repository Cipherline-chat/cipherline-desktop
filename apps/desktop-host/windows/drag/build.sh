#!/bin/sh
# Rebuild cldrag.dll (needs gcc-mingw-w64-i686). No C runtime, no timestamp: same source, same bytes.
cd "$(dirname "$0")" && i686-w64-mingw32-gcc -Os -s -shared -nostdlib -Wl,--no-insert-timestamp -Wl,--kill-at \
  -Wl,-e,_DllMain@12 -o cldrag.dll cldrag.c -luser32 -lkernel32
