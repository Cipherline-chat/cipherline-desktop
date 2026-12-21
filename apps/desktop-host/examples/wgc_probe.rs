//! WGC delivery probe (Windows, share rig): `wgc_probe --source window:ShareRigGame [--secs 20] [--pool 2] [--div 2] [--copy 0|1] [--gpu-prio 0]`
//! Prints one JSON line: what Windows Graphics Capture delivers for a source with no processing in the callback, by game frame number.
#[cfg(windows)]
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let get = |k: &str| a.iter().position(|x| x == k).and_then(|i| a.get(i + 1)).cloned();
    let num = |k: &str, d: f64| get(k).and_then(|v| v.parse::<f64>().ok()).unwrap_or(d);
    let want = get("--source").unwrap_or_else(|| "window:ShareRigGame".into());
    let source = match want.strip_prefix("window:").filter(|t| !t.bytes().all(|b| b.is_ascii_digit())) {
        Some(t) => cl_host::share::list_sources(false, true, false).iter().find(|s| s.name.to_lowercase().contains(&t.to_lowercase())).map(|s| s.id.clone()).expect("window not found"),
        None => want.clone(),
    };
    cl_host::share::WGC_CURSOR.store(num("--cursor", 0.0) != 0.0, std::sync::atomic::Ordering::SeqCst);
    match cl_host::share::wgc_probe(&source, num("--secs", 20.0), num("--pool", 2.0) as i32, num("--div", 2.0), num("--copy", 0.0) != 0.0, num("--gpu-prio", 0.0) as i32) {
        Ok(v) => println!("{v}"),
        Err(e) => {
            eprintln!("probe failed: {e}");
            std::process::exit(2);
        }
    }
}
#[cfg(not(windows))]
fn main() {}
