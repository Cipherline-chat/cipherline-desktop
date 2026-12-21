"""Score one rig run (stdlib only; runs on the gaming PC next to ffmpeg).
usage: python score.py RUNDIR [--w 2560 --h 1440 --samples 40]
RUNDIR has stream.h264 + summary.json (share_rig) and game.csv (the game). Writes RUNDIR/score.json.
Steps: decode stream -> read the 32-cell barcode of every decoded frame (frame number N) -> unique frames per second the
viewer would see -> render the reference for sampled N with `game.exe --ref` -> PSNR + VMAF on the matched pairs."""
import json, subprocess, sys, os, re
RIG = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FF = os.path.join(RIG, "tools", "ffmpeg", "bin", "ffmpeg.exe")
GAME = os.path.join(RIG, "game", "game.exe")
a = sys.argv
run = os.path.abspath(a[1])
def opt(k, d): return type(d)(a[a.index(k) + 1]) if k in a else d
W, H, SAMPLES = opt("--w", 2560), opt("--h", 1440), opt("--samples", 40)
out = {}
st = os.path.join(run, "stream.h264")
if not os.path.exists(st) or os.path.getsize(st) == 0:
    json.dump({"error": "no stream"}, open(os.path.join(run, "score.json"), "w")); sys.exit(0)
# 1. barcodes: crop the strip, average each of 32 cells to one pixel
p = subprocess.run([FF, "-v", "error", "-i", st, "-vf", f"scale={W}:{H},crop={W}:64:0:0,scale=32:1:flags=area,format=gray", "-f", "rawvideo", "-"], capture_output=True)
raw = p.stdout; nfr = len(raw) // 32
ns = []
for i in range(nfr):
    c = raw[i * 32:(i + 1) * 32]
    ns.append(sum((1 if c[k] > 128 else 0) << (31 - k) for k in range(32)))
out["decoded_frames"] = nfr
# a frame number must be plausible: increasing overall; drop wild values (compression damage)
good = [n for n in ns if 0 < n < 10_000_000]
out["barcode_ok_frames"] = len(good)
uniq = sorted(set(good))
out["unique_game_frames"] = len(uniq)
if len(good) > 1:
    span = max(good) - min(good) + 1
    out["game_frames_covered_pct"] = round(100.0 * len(uniq) / span, 1)  # share of the game's frames that reached the viewer
    out["repeats"] = len(good) - len(uniq)
# 2. sample frames evenly, skipping the first second
idx = [i for i, n in enumerate(ns) if 0 < n < 10_000_000]
idx = idx[len(idx) // 15:]
if len(idx) > SAMPLES:
    step = len(idx) / SAMPLES
    idx = [idx[int(k * step)] for k in range(SAMPLES)]
pairs = [(i, ns[i]) for i in idx]
if pairs:
    lst = os.path.join(run, "ref_frames.txt")
    open(lst, "w").write("\n".join(str(n) for _, n in pairs))
    ref = os.path.join(run, "ref.bgra")
    subprocess.run([GAME, "--ref", lst, ref, "--w", str(W), "--h", str(H)], check=True)
    sel = "+".join(f"eq(n\\,{i})" for i, _ in pairs)
    dist = os.path.join(run, "dist.bgra")
    subprocess.run([FF, "-v", "error", "-y", "-i", st, "-vf", f"select='{sel}',scale={W}:{H},format=bgra", "-fps_mode", "passthrough", "-f", "rawvideo", dist], check=True)
    vm = os.path.join(run, "vmaf.json")
    fl = (f"[0:v]fps=1,scale={W}:{H}:flags=bicubic,format=yuv420p[d];[1:v]fps=1,format=yuv420p[r];"
          f"[d][r]libvmaf=log_fmt=json:log_path=vmaf.json:n_threads=8:feature=name=psnr")
    inp = ["-f", "rawvideo", "-pix_fmt", "bgra", "-s", f"{W}x{H}", "-framerate", "1"]
    r = subprocess.run([FF, "-v", "error", "-y", *inp, "-i", dist, *inp, "-i", ref, "-lavfi", fl, "-f", "null", "-"], capture_output=True, text=True, cwd=run)
    if os.path.exists(vm):
        j = json.load(open(vm))["pooled_metrics"]
        out["vmaf_mean"] = round(j["vmaf"]["mean"], 2); out["vmaf_min"] = round(j["vmaf"]["min"], 2)
        out["psnr_y_mean"] = round(j.get("psnr_y", {}).get("mean", 0), 2)
        out["scored_frames"] = len(pairs)
    else:
        out["vmaf_error"] = (r.stderr or "")[-300:]
    for f in (ref, dist):
        try: os.remove(f)
        except OSError: pass
# 3. the game's own numbers
g = os.path.join(run, "game.csv")
if os.path.exists(g):
    rows = [l.strip().split(",") for l in open(g).read().splitlines()[1:] if l.strip()]
    if rows:
        out["game_fps_mean"] = round(sum(float(r[1]) for r in rows) / len(rows), 1)
        out["game_gpu_util_mean"] = round(sum(float(r[3]) for r in rows[3:]) / max(1, len(rows) - 3), 1)
json.dump(out, open(os.path.join(run, "score.json"), "w"), indent=1)
print(json.dumps(out, indent=1))
