Vendored snapshot of `core/cl-crypto` from the private `Cipherline-chat/cipherline-native` repo
at commit **3ffa1d44**, so the Windows host builds without access to that repo.
Only Cargo.toml's `*.workspace = true` fields were rewritten. Do not edit here — change it upstream and re-run
`tools/sync-core.sh`.

Both local changes below are now on cipherline-native `claude/crypto-cv-ledger` (2026-12-12); re-sync from there once merged.

Local change (was not upstream) (make it there BEFORE the next sync, or the sync drops it and `src/e2ee.rs` stops compiling):
`envelope::Decrypted::bound_conversation_id`, read from the sealed wrapper's optional `cv` (C-06), and
`envelope::encrypt_for_devices_bound`, which seals `cv` on send (desktop parity, 2026-12-10).

`channel::ledger` v2 (`claim_ct`, `ciphertext_digest`, `channel_replay_key_ct`) and `OpenedChannelMessage::ciphertext_digest` (desktop `fd13d6a55` parity): same branch.

Added on top of 3ffa1d44 (2026-12-11, bot protocol T9), copied byte for byte from cipherline-native branch
`claude/bot-protocol-rust` (7ba5d872), NOT a full re-sync (main has moved on and a full sync would bring unrelated
crypto changes into Next): `src/bot/` (bot protocol v1, proven there against all 13 frozen vector files), `pub mod bot;`
in `src/lib.rs`, and `pub(crate)` on `js_json::write_number` / `write_string`. A later full sync from a native main that
has merged that branch keeps all three.

Added locally (2026-12-11, bot voice V4), NOT yet upstream: `src/bot/voice.rs` (spec section 20: derive/seal/open of the
voice send key, with tests against the frozen `voice.json`), `mod voice; pub use voice::*;` in `src/bot/mod.rs`, and
`kind_string` accepting `"voice_key"`. Make the same change upstream BEFORE the next sync or `app_crypto.rs` stops compiling.
