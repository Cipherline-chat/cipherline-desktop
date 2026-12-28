//! Probe (Windows): does the share's capture include the mouse pointer while a program has hidden it?
//!
//! `share_cursor_probe <wgc|dxgi|gdi> <x> <y> <secs>` captures `screen:0:0` with the given method, forced first,
//! and prints the brightest luma found in a 60x60 box around (x, y) in the latest frames, plus how many frames
//! arrived. Run it over a black full-screen window (tools/ cursor test window) that parks the pointer at (x, y):
//! a bright box means a pointer was drawn into the share, a dark box means it was not.
#[cfg(windows)]
fn main() {
    use cl_host::share::{self, CaptureCfg};
    use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
    use std::sync::Arc;
    let a: Vec<String> = std::env::args().collect();
    if a.len() < 5 {
        eprintln!("usage: share_cursor_probe <wgc|dxgi|gdi> <x> <y> <secs>");
        std::process::exit(2);
    }
    let want = match a[1].as_str() { "wgc" => 1, "dxgi" => 2, "gdi" => 3, _ => 0 };
    while share::FORCED_METHOD.load(Ordering::SeqCst) != want {
        share::cycle_forced_method();
    }
    let (x, y): (u32, u32) = (a[2].parse().unwrap(), a[3].parse().unwrap());
    let secs: u64 = a[4].parse().unwrap();
    let frames = Arc::new(AtomicU64::new(0));
    let peak = Arc::new(AtomicU32::new(0));
    let (f2, p2) = (frames.clone(), peak.clone());
    let started = std::time::Instant::now();
    let cap = share::start_video(
        "screen:0:0",
        CaptureCfg { max_w: 3840, max_h: 2160, fps: 30.0 },
        Box::new(move |f| {
            f2.fetch_add(1, Ordering::SeqCst);
            // Only the last second of the run counts: the pointer has had time to settle.
            if started.elapsed().as_secs() + 2 < secs { return; }
            let bgrx = f.format == share::FMT_BGRX;
            let bpp = if bgrx { 4 } else { 1 };
            let pitch = if f.pitch == 0 { f.width as usize * bpp } else { f.pitch };
            let mut best = 0u32;
            for yy in y.saturating_sub(30)..(y + 30).min(f.height) {
                for xx in x.saturating_sub(30)..(x + 30).min(f.width) {
                    // NV12: the Y plane comes first, one byte per pixel. BGRX: the brightest of B, G, R.
                    let at = yy as usize * pitch + xx as usize * bpp;
                    let v = if bgrx { f.data.get(at..at + 3).map(|p| p.iter().copied().max().unwrap_or(0)) } else { f.data.get(at).copied() };
                    if let Some(v) = v { best = best.max(v as u32); }
                }
            }
            p2.fetch_max(best, Ordering::SeqCst);
        }),
        Box::new(|why| eprintln!("capture ended: {}", why.code())),
    )
    .expect("start_video");
    std::thread::sleep(std::time::Duration::from_secs(secs));
    drop(cap);
    println!("method={} frames={} peak_luma={} (16 = black, >60 = something drawn)", a[1], frames.load(Ordering::SeqCst), peak.load(Ordering::SeqCst));
}
#[cfg(not(windows))]
fn main() {}
