Vendored snapshot of `core/cl-crypto` from the private `Cipherline-chat/cipherline-native` repo
at commit **3ffa1d44**, so the Windows host builds without access to that repo.
Only Cargo.toml's `*.workspace = true` fields were rewritten. Do not edit here — change it upstream and re-run
`tools/sync-core.sh`.

Local change not yet upstream (make it there BEFORE the next sync, or the sync drops it and `src/e2ee.rs` stops compiling):
`envelope::Decrypted::bound_conversation_id`, read from the sealed wrapper's optional `cv` (C-06), and
`envelope::encrypt_for_devices_bound`, which seals `cv` on send (desktop parity, 2026-12-10).
