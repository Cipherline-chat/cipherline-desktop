//! secure-store.json compatibility with the real `electron/record-binding.ts`.
use cl_host::vault::{decrypt_entry, EncryptedEntry};

#[test]
fn rust_opens_every_ts_sealed_entry_bound_and_legacy() {
    let j: serde_json::Value = serde_json::from_str(include_str!("vectors/vault-ts.json")).unwrap();
    let master = [0x33u8; 32];
    let vault = j["vault"].as_object().unwrap();
    assert_eq!(vault.len(), 5);
    for (name, e) in vault {
        let e: EncryptedEntry = serde_json::from_value(e.clone()).unwrap();
        let got = decrypt_entry(&master, name, &e).unwrap_or_else(|| panic!("{name} did not open"));
        assert_eq!(got.as_str(), j["expect"][name].as_str().unwrap());
        if e.a == Some(1) {
            assert!(decrypt_entry(&master, "other-name", &e).is_none(), "bound entry {name} opened under another name");
        }
    }
}
