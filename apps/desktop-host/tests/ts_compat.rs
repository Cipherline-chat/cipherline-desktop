//! Byte compatibility with the real `electron/kv-crypto.ts`.
//! Vectors: `tests/vectors/kv-ts.json`, produced by `tests/oracle/kv-oracle.ts gen`.
use base64::Engine;
use cl_host::kv_crypto::{CipherRecord, KeyStatus, KvCrypto};

#[test]
fn rust_opens_every_ts_sealed_record() {
    let j: serde_json::Value = serde_json::from_str(include_str!("vectors/kv-ts.json")).unwrap();
    let hex = j["master"].as_str().unwrap();
    let mut master = [0u8; 32];
    for i in 0..32 {
        master[i] = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap();
    }
    let recs = j["records"].as_array().unwrap();
    assert_eq!(recs.len(), 6);
    let mut kv = KvCrypto::new(Some(master), KeyStatus::Ok).with_write_bound(true);
    for r in recs {
        let b = base64::engine::general_purpose::STANDARD.decode(r["b"].as_str().unwrap()).unwrap();
        let rec = CipherRecord { k: r["k"].as_str().unwrap().into(), o: r["o"].as_str().map(Into::into), b };
        let out = kv.open(&[rec]).pop().unwrap();
        assert_eq!(out.v.as_deref(), r["v"].as_str(), "record {}", r["k"]);
        // write_bound on: an unbound (TAG_WRAPPED) record is flagged for re-seal, a bound one is not.
        assert_eq!(out.m, !r["bound"].as_bool().unwrap());
    }
}
