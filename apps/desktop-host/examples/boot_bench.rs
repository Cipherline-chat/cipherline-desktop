//! What the host does BEFORE the window exists, on a realistic heavy profile (no WebView2 needed):
//! read + parse + decrypt the vault, load both replay ledgers, collect entry IVs; then the launch-time history
//! re-open cost of the channel ledger's "already seen?" check.
//!
//!   cargo run --release --no-default-features --example boot_bench
//!
//! Sizes follow docs/plans/speed-audit-2026-12-18.md: the DM ledger at its 50k cap, the channel ledger at its 30k
//! cap (4.35 MB together), plus ~300 ordinary entries (keys, prefs, per-channel key maps).
use cl_host::channels::{ChannelReplay, CHANNEL_REPLAY_KEY, CHANNEL_REPLAY_MAX};
use cl_host::e2ee::{ReplaySet, REPLAY_CACHE_MAX, REPLAY_PERSIST_KEY};
use cl_host::vault::Vault;
use std::time::Instant;

fn ms(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1000.0
}

fn main() {
    let dir = std::env::temp_dir().join(format!("cl-boot-bench-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("secure-store.json");
    let key = [7u8; 32];
    {
        let mut v = Vault::open(Some(path.clone()), Some(key)).unwrap();
        let dm: Vec<String> = (0..REPLAY_CACHE_MAX).map(|i| format!("{:032x}:{:016x}", i * 7919, i)).collect();
        v.set(REPLAY_PERSIST_KEY, &serde_json::to_string(&dm).unwrap()).unwrap();
        let ch: Vec<(String, String)> = (0..CHANNEL_REPLAY_MAX).map(|i| (format!("{:022x}", i * 104729), format!("msg-{:024x}|{:044x}", i, i * 31))).collect();
        v.set(CHANNEL_REPLAY_KEY, &serde_json::to_string(&ch).unwrap()).unwrap();
        for i in 0..300 {
            v.set(&format!("entry_{i}"), &"x".repeat(200 + (i % 7) * 400)).unwrap();
        }
    }
    let size = std::fs::metadata(&path).unwrap().len();
    println!("vault file: {:.2} MB", size as f64 / 1e6);

    for round in 0..3 {
        let t = Instant::now();
        let bytes = std::fs::read(&path).unwrap();
        let read = ms(t);
        drop(bytes);
        let t = Instant::now();
        let v = Vault::open(Some(path.clone()), Some(key)).unwrap();
        let open = ms(t);
        let t = Instant::now();
        let r = ReplaySet::load(&v);
        let dm = ms(t);
        let t = Instant::now();
        let c = ChannelReplay::load(&v);
        let ch = ms(t);
        let t = Instant::now();
        let ivs = v.entry_ivs().len();
        let iv = ms(t);
        println!("round {round}: read {read:.1} ms | Vault::open (parse+decrypt) {open:.1} ms | DM ledger {dm:.1} ms | channel ledger {ch:.1} ms | entry_ivs({ivs}) {iv:.2} ms | total {:.1} ms", open + dm + ch + iv);
        drop((r, c));
    }

    // Launch: the renderer re-opens visible history. Each already-seen channel message asks "is this key in the
    // persisted order?" (channels.rs decrypt).
    let v = Vault::open(Some(path.clone()), Some(key)).unwrap();
    let c = ChannelReplay::load(&v);
    let probes: Vec<String> = (0..2_000).map(|i| format!("{:022x}", (CHANNEL_REPLAY_MAX - 1 - i) * 104729)).collect();
    let t = Instant::now();
    let hits = probes.iter().filter(|k| c.has_seen(k)).count();
    println!("2,000 already-seen channel messages (ledger lookup only): {:.1} ms ({hits} hits)", ms(t));
    let _ = std::fs::remove_dir_all(&dir);
}
