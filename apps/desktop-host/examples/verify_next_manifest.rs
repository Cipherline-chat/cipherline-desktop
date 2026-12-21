//! Checks a manifest + .sig written by tools/next-manifest.mjs against a given key:
//!   cargo run --no-default-features --example verify_next_manifest -- <dir> <base64 pubkey>
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let key: &'static str = Box::leak(a[2].clone().into_boxed_str());
    let feed = cl_host::update::Feed { keys: Box::leak(vec![key].into_boxed_slice()), ..cl_host::update::FEED };
    let m = std::fs::read(format!("{}/staging.yml", a[1])).unwrap();
    let s = std::fs::read_to_string(format!("{}/staging.yml.sig", a[1])).unwrap();
    let ok = cl_host::update::verify_manifest(&feed, &m, &s);
    let parsed = cl_host::update::parse_manifest(&String::from_utf8_lossy(&m));
    println!("verified={ok} parsed={parsed:?}");
    std::process::exit(if ok && parsed.is_some() { 0 } else { 1 });
}
