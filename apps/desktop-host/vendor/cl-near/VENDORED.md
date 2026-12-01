Vendored snapshot of `core/cl-near` (proximity sign-in core) from the private `Cipherline-chat/cipherline-native`
repo at commit **3ffa1d44**, so the Windows host builds without access to that repo. It depends on
`../cl-crypto`, which is the sibling vendored crate. Edits: Cargo.toml's `*.workspace = true` fields, one
appended constant (`LOOPBACK_ENABLED`, see `tools/sync-core.sh`). No other local edits: the portable address-family helper (`is_v6` in src/lan.rs, replacing socket2's unix-only `Socket::domain()`) is upstream since 3ffa1d44, so the old Windows patch is gone. Do not edit here; change it upstream and re-run
`tools/sync-core.sh`. `test-vectors/near-v1.json` and `test-vectors/ts-transfer-container.json` are committed (the gitleaks generic-api-key rule was measured over every string of both: 0 hits); `verify.py` stays ignored (a local cross-check).

**LOCAL DELTA, NOT UPSTREAM YET (2026-11-28, claude/mod-closeout-verify): `src/conn.rs` and `src/transfer.rs` (`finish`).** New `Conn::close_draining()` keeps the reader
draining (<= 1.5 s, until the peer closes) after the writer has flushed and sent FIN; `finish()` uses it ONLY after it sent an `abort` frame (a pause or cancel), every
other close is unchanged (a first version that drained on every close broke three Linux pause tests by adding up to 1.5 s to each close). The reader holds only a WEAK
handle to the writer's queue, so the writer can still end while the reader drains. Reason: found on
windows-latest, `near-engine` `engine_tests::a_resume_inside_the_cap_still_finishes` failed 4 runs in 5 (alone, so not load): a paused receiver closed its socket
while the sender was still pushing data, the stack sent a RST, Windows then discards what the sender had received but not read (the `abort{paused}` frame), the
sender read `io: connection closed` instead of `PeerPaused` and gave up after `transfer_giveup`. That is a real Windows bug in the pause path, not a test artefact.
Port this to `core/cl-near` upstream (the phone core has the same `close()`), then re-run `tools/sync-core.sh`; the next full sync supersedes this note.

**Plus one upstream fix applied on top of 3ffa1d44** (2026-11-25, native `2ffd18aa` on `agent/near-pause-race`): the transfer's
progress beacon and the sender's beacon-aware wait for the completion acknowledgement (`src/conn.rs`, `src/frame.rs`,
`src/transfer.rs`, `src/transfer_tests.rs`, byte-identical to that commit; those four files were identical to native staging before it).
Applied as the exact upstream diff instead of a whole-crate re-sync so no unrelated cl-near changes ride along; the next full
`sync-core` supersedes this note. Then native `f072b228` (same branch): `src/transfer_tests.rs` runs the slow-storage receiver on its own
runtime (a blocking stall on the shared test runtime starved the sender: test-only race) and `src/transfer.rs` drops an unused import;
both files byte-identical to that commit.
