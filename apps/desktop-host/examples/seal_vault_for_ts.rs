//! Prints Rust-sealed vault entries for `vault-oracle.ts open`.
fn main() {
    let vals = [("identity_priv", "ab".repeat(32)), ("otp_pub_7", "AAAA+/==".into()), ("__eph_replay__", r#"["x","y"]"#.into()), ("é 🌊", "v".into())];
    let m: serde_json::Map<String, serde_json::Value> = vals.iter().map(|(k, v)| (k.to_string(), serde_json::to_value(cl_host::vault::encrypt_entry(&[0x33; 32], k, v)).unwrap())).collect();
    println!("{}", serde_json::Value::Object(m));
}
