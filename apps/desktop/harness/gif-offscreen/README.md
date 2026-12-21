Speed audit #8 bench (dev only). Plain page: 40 tiles (GIF imgs and/or looping videos) in a scroll box, ~3 in view.
Make assets in this folder first:
  ffmpeg -f lavfi -i testsrc2=size=400x300:rate=25:duration=3 -c:v libvpx-vp9 -b:v 600k a.webm
  ffmpeg -f lavfi -i testsrc2=size=320x240:rate=15:duration=3 -vf "split[a][b];[a]palettegen[p];[b][p]paletteuse" a.gif
Run from this folder: PW_CHROMIUM_EXE=<chrome-headless-shell> [KIND=gif|vid] node run.mjs   (modes: base = all play, gate = IntersectionObserver)
Prints process-tree CPU seconds over 10 s (x10 = % of one core). 2026-12-18 dev box: gif 1.62 -> 1.47, video 13.97 -> 3.22, mixed 9.12 -> 2.93.
