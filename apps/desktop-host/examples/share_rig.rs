//! Share test rig, host half (Windows): runs the REAL native share pipeline (capture + hardware encoder, the same code
//! `nativeShareStart` uses) against a source for N seconds, without Tauri, a call or a page, and records what came out.
//!
//! `share_rig --source <screen:0:0 | window:<title substring>> --out DIR [--fps 90] [--w 2560] [--h 1440] [--kbps 20000]
//!            [--secs 30] [--pause-ms N]`
//! Writes in DIR: `stream.h264` (every access unit, Annex-B, in order), `au.csv` (index,capture_us,done_us,bytes,key),
//! `events.jsonl` (the session's events with a time), `summary.json` (fps per second, stalls, latency, bitrate, fallbacks).
//! The picture is scored afterwards by tools/share-rig/score.py (barcode match against the test game, PSNR/VMAF).
#[cfg(windows)]
fn main() {
    use cl_host::share::{self, CaptureCfg};
    use cl_host::share_encode::{Out, Shared, FLAG_KEY, FLAG_LOW, FLAG_PREVIEW};
    use std::io::Write;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    let a: Vec<String> = std::env::args().collect();
    let get = |k: &str| a.iter().position(|x| x == k).and_then(|i| a.get(i + 1)).cloned();
    let num = |k: &str, d: f64| get(k).and_then(|v| v.parse::<f64>().ok()).unwrap_or(d);
    let out_dir = get("--out").expect("--out DIR");
    std::fs::create_dir_all(&out_dir).unwrap();
    let want = get("--source").unwrap_or_else(|| "screen:0:0".into());
    let source = if let Some(t) = want.strip_prefix("window:").filter(|t| !t.bytes().all(|b| b.is_ascii_digit())) {
        // a title substring: find the window like the picker does
        let list = share::list_sources(false, true, false);
        match list.iter().find(|s| s.name.to_lowercase().contains(&t.to_lowercase())) {
            Some(s) => s.id.clone(),
            None => {
                eprintln!("no window titled like '{t}'; have: {:?}", list.iter().map(|s| &s.name).collect::<Vec<_>>());
                std::process::exit(3);
            }
        }
    } else {
        want.clone()
    };
    // GPU scheduling experiments: device thread priority (-7..7) and the process class (0 idle .. 4 high, 5 realtime = admin only)
    cl_host::share::GPU_THREAD_PRIO.store(num("--gpu-thread", 0.0) as i32, std::sync::atomic::Ordering::SeqCst);
    let class = num("--gpu-class", -1.0) as i32;
    if class >= 0 {
        use windows::Wdk::Graphics::Direct3D::{D3DKMTSetProcessSchedulingPriorityClass, D3DKMT_SCHEDULINGPRIORITYCLASS};
        let h = unsafe { windows::Win32::System::Threading::GetCurrentProcess() };
        let st = unsafe { D3DKMTSetProcessSchedulingPriorityClass(h, D3DKMT_SCHEDULINGPRIORITYCLASS(class)) };
        eprintln!("rig: gpu process class {class} -> status {:#x}", st.0);
    }
    cl_host::share::WGC_POOL.store(num("--wgc-pool", 2.0) as i32, std::sync::atomic::Ordering::SeqCst);
    cl_host::share_encode::ENC_VBV_TENTHS.store(num("--vbv-tenths", 0.0) as u32, std::sync::atomic::Ordering::SeqCst);
    cl_host::share_encode::ENC_QVS.store(num("--qvs", 255.0) as u32, std::sync::atomic::Ordering::SeqCst);
    cl_host::share_encode::ENC_LOWLAT.store(num("--lowlat", 1.0) != 0.0, std::sync::atomic::Ordering::SeqCst);
    cl_host::share_encode::ENC_ABOVE_NORMAL.store(num("--enc-above-normal", 1.0) != 0.0, std::sync::atomic::Ordering::SeqCst);
    {
        use cl_host::nvenc::*;
        use std::sync::atomic::Ordering::SeqCst;
        // --enc mf|nv|auto  --nv-preset 1..7  --nv-tuning 1|2|3  --nv-multipass 0..2  --nv-vbv-ms N  --nv-aq 0|1  --nv-depth N  --nv-refs N  --nv-ir 0|1  --nv-stall-after N
        NV_MODE.store(match get("--enc").as_deref() { Some("mf") => 1, Some("nv") => 2, _ => 0 }, SeqCst);
        NV_PRESET.store(num("--nv-preset", 4.0) as u32, SeqCst);
        NV_TUNING.store(num("--nv-tuning", 2.0) as u32, SeqCst);
        NV_MULTIPASS.store(num("--nv-multipass", 0.0) as u32, SeqCst);
        NV_VBV_MS.store(num("--nv-vbv-ms", 500.0) as u32, SeqCst);
        NV_AQ.store(num("--nv-aq", 0.0) != 0.0, SeqCst);
        NV_DEPTH.store(num("--nv-depth", 2.0) as u32, SeqCst);
        NV_REFS.store(num("--nv-refs", 1.0) as u32, SeqCst);
        NV_INTRA_REFRESH.store(num("--nv-ir", 0.0) != 0.0, SeqCst);
        NV_FORCE_STALL_AFTER.store(num("--nv-stall-after", 0.0) as u32, SeqCst);
    }
    // Ladder tests (share_ladder.rs): --fault "nvenc:stall@3,adapter:amd,hw:off", --adapter-vendor 1002 (run on the AMD card), --force-warp 1
    cl_host::share::FORCE_VENDOR.store(get("--adapter-vendor").and_then(|v| u32::from_str_radix(v.trim_start_matches("0x"), 16).ok()).unwrap_or(0), std::sync::atomic::Ordering::SeqCst);
    cl_host::share_encode::set_faults(&get("--fault").unwrap_or_default());
    cl_host::share::WGC_CURSOR.store(num("--cursor", 1.0) != 0.0, std::sync::atomic::Ordering::SeqCst);
    cl_host::share::NATIVE_ABLATE.store(num("--ablate", 0.0) as u32, std::sync::atomic::Ordering::SeqCst);
    cl_host::share::DIRECT_OFF.store(num("--direct-off", 0.0) != 0.0, std::sync::atomic::Ordering::SeqCst);
    let want_m = match get("--method").as_deref() { Some("wgc") => 1, Some("dxgi") => 2, Some("gdi") => 3, _ => 0 };
    while cl_host::share::FORCED_METHOD.load(std::sync::atomic::Ordering::SeqCst) != want_m {
        cl_host::share::cycle_forced_method();
    }
    let fps = num("--fps", 90.0);
    let cfg = CaptureCfg { max_w: num("--w", 2560.0) as u32, max_h: num("--h", 1440.0) as u32, fps };
    let bps = (num("--kbps", 20000.0) * 1000.0) as u32;
    let secs = num("--secs", 30.0);

    struct Rec {
        au: std::io::BufWriter<std::fs::File>,
        csv: std::io::BufWriter<std::fs::File>,
        ev: std::io::BufWriter<std::fs::File>,
        n: u64,
        /// (done_us, bytes, key) per AU, for the summary
        rows: Vec<(u64, u64, u64, bool)>,
        fatal: Option<String>,
        events: Vec<serde_json::Value>,
    }
    let f = |n: &str| std::io::BufWriter::new(std::fs::File::create(format!("{out_dir}/{n}")).unwrap());
    let rec = Arc::new(Mutex::new(Rec { au: f("stream.h264"), csv: f("au.csv"), ev: f("events.jsonl"), n: 0, rows: vec![], fatal: None, events: vec![] }));
    let t0 = Instant::now();
    let sink: cl_host::share_encode::Sink = {
        let rec = rec.clone();
        Box::new(move |o: Out<'_>| {
            let mut r = rec.lock().unwrap();
            match o {
                Out::Record { flags, capture_us, done_us, data } => {
                    if flags & (FLAG_LOW | FLAG_PREVIEW) != 0 {
                        return;
                    }
                    let key = flags & FLAG_KEY != 0;
                    let _ = r.au.write_all(data);
                    let n = r.n;
                    let _ = writeln!(r.csv, "{n},{capture_us},{done_us},{},{}", data.len(), key as u8);
                    r.rows.push((capture_us, done_us, data.len() as u64, key));
                    r.n += 1;
                }
                Out::Event(mut v) => {
                    v["t"] = serde_json::json!(t0.elapsed().as_secs_f64());
                    let _ = writeln!(r.ev, "{v}");
                    if matches!(v["event"].as_str(), Some("fatal") | Some("ended")) {
                        r.fatal = Some(v.to_string());
                    }
                    r.events.push(v);
                }
            }
        })
    };
    let shared = Arc::new(Shared::new(fps.round() as u32, bps, sink));
    let sh2 = shared.clone();
    let cap = share::start_native(&source, cfg, shared.clone(), Box::new(move || sh2.source_ended("source_closed"))).expect("start_native");
    eprintln!("rig: capturing {source} {}x{} for {secs}s", cap.src_size.0, cap.src_size.1);
    let started = Instant::now();
    while started.elapsed().as_secs_f64() < secs && !shared.dead.load(std::sync::atomic::Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(100));
    }
    let ended_early = shared.dead.load(std::sync::atomic::Ordering::SeqCst);
    drop(cap);
    shared.close();
    std::thread::sleep(Duration::from_millis(300));

    let mut r = rec.lock().unwrap();
    let _ = r.au.flush();
    let _ = r.csv.flush();
    let _ = r.ev.flush();
    // ── summary ──
    let rows = r.rows.clone();
    let dur = secs.max(1.0);
    let mut per_sec = vec![0u32; dur.ceil() as usize + 1];
    for (_, d, _, _) in &rows {
        let s = (*d as f64 / 1e6) as usize;
        if s < per_sec.len() {
            per_sec[s] += 1;
        }
    }
    // the first second is startup; judge whole seconds after it
    let judged: Vec<u32> = per_sec.iter().skip(1).take(dur as usize - 1).copied().collect();
    let ok_secs = judged.iter().filter(|&&n| n as f64 >= fps * 0.95).count();
    let mut gaps: Vec<f64> = rows.windows(2).map(|w| (w[1].1.saturating_sub(w[0].1)) as f64 / 1000.0).collect();
    let max_gap = gaps.iter().cloned().fold(0.0, f64::max);
    let stalls_100 = gaps.iter().filter(|g| **g > 100.0).count();
    let stalls_50 = gaps.iter().filter(|g| **g > 50.0).count();
    gaps.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let mut lat: Vec<f64> = rows.iter().map(|(c, d, _, _)| d.saturating_sub(*c) as f64 / 1000.0).collect();
    lat.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let pct = |v: &Vec<f64>, p: f64| if v.is_empty() { 0.0 } else { v[((v.len() as f64 * p).ceil() as usize).clamp(1, v.len()) - 1] };
    let bytes: u64 = rows.iter().map(|r| r.2).sum();
    let keys = rows.iter().filter(|r| r.3).count();
    // The owner's number: the most bits in ANY 1 s window of the stream as it left the encoder (by done time).
    let peak_kbps_1s = {
        let (mut lo, mut sum, mut best) = (0usize, 0u64, 0u64);
        for hi in 0..rows.len() {
            sum += rows[hi].2 * 8;
            while rows[hi].1 - rows[lo].1 >= 1_000_000 { sum -= rows[lo].2 * 8; lo += 1; }
            best = best.max(sum);
        }
        best as f64 / 1000.0
    };
    let stats: Vec<&serde_json::Value> = r.events.iter().filter(|e| e["event"] == "stats").collect();
    let enc_p95_max = stats.iter().filter_map(|e| e["encMsP95"].as_f64()).fold(0.0, f64::max);
    let enc_p95_med = {
        let mut v: Vec<f64> = stats.iter().filter_map(|e| e["encMsP95"].as_f64()).collect();
        v.sort_by(|a, b| a.partial_cmp(b).unwrap());
        pct(&v, 0.5)
    };
    let fmt = r.events.iter().find(|e| e["event"] == "format").cloned();
    let summary = serde_json::json!({
        "source": source, "target_fps": fps, "kbps_target": bps / 1000, "secs": secs,
        "aus": rows.len(), "avg_fps": rows.len() as f64 / dur,
        "per_second_fps": per_sec, "seconds_ok_95pct": ok_secs, "seconds_judged": judged.len(),
        "pct_seconds_at_target": if judged.is_empty() { 0.0 } else { ok_secs as f64 * 100.0 / judged.len() as f64 },
        "max_gap_ms": max_gap, "stalls_over_50ms": stalls_50, "stalls_over_100ms": stalls_100,
        "latency_ms_p50": pct(&lat, 0.5), "latency_ms_p95": pct(&lat, 0.95),
        "kbps_actual": bytes as f64 * 8.0 / 1000.0 / dur, "keyframes": keys,
        "peak_kbps_1s": peak_kbps_1s, "limiter_drops": shared.limiter_drops(),
        "enc_ms_p95_median": enc_p95_med, "enc_ms_p95_max": enc_p95_max,
        "dropped_total": shared.stats.lock().unwrap().dropped_total(),
        "fallback_or_end": r.fatal, "ended_early": ended_early, "format": fmt,
        // the ladder: every move it made, with the sender notice; the first AU's time (the never-started share shows as null)
        "ladder_events": r.events.iter().filter(|e| e["event"] == "ladder").cloned().collect::<Vec<_>>(),
        "restarts": r.events.iter().filter(|e| e["event"] == "encoder_restart").cloned().collect::<Vec<_>>(),
        "first_au_s": rows.first().map(|x| x.1 as f64 / 1e6),
        "last_au_s": rows.last().map(|x| x.1 as f64 / 1e6),
        "encoder": shared.encoder.lock().unwrap().clone(),
        "capture_timing": share::capture_timing(100_000),
    });
    std::fs::write(format!("{out_dir}/summary.json"), serde_json::to_string_pretty(&summary).unwrap()).unwrap();
    println!("{}", serde_json::to_string_pretty(&summary).unwrap());
}
#[cfg(not(windows))]
fn main() {}
