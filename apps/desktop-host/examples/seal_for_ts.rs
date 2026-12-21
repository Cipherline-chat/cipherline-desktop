//! Prints Rust-sealed bound records as JSON for `kv-oracle.ts open`.
use base64::Engine;
use cl_host::kv_crypto::{KeyStatus, KvCrypto, PlainRecord};
fn main() {
    let mut kv = KvCrypto::new(Some([0x5a; 32]), KeyStatus::Ok).with_write_bound(true);
    let ins = [("cipherline_token", None, "tok"), ("kv_settings", Some("user-1234"), "{\"a\":1}"), ("u", Some("u-2"), "🌊 é")];
    let recs: Vec<_> = ins.iter().map(|(k, o, v)| PlainRecord { k: (*k).into(), o: o.map(Into::into), v: (*v).into() }).collect();
    let sealed = kv.seal(&recs);
    let out: Vec<_> = sealed.iter().zip(&recs).map(|(s, r)| serde_json::json!({
        "k": s.k, "o": r.o, "v": r.v, "b": base64::engine::general_purpose::STANDARD.encode(s.b.as_ref().unwrap())
    })).collect();
    println!("{}", serde_json::to_string(&out).unwrap());
}
