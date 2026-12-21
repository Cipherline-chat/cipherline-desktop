#!/usr/bin/env bash
# Fails if cl-near's `dangerous-loopback` (loopback counts as on-link: a process on the same machine could pass the proximity
# proof) is enabled through any NON-dev edge, for BOTH products that link the near engine:
#   1. the Tauri host (what a release build of cipherline-next uses);
#   2. the Electron near-helper (apps/desktop-host/near-helper; its dev-only `testkit` feature is the only edge).
# Each check has a NEGATIVE CONTROL so a passing run proves the check can see the feature at all:
#   - the helper with `--features testkit` MUST show the feature in `cargo tree`;
#   - a RELEASE build of the helper with `--features testkit` MUST fail to compile (`NEAR_FENCE_SLOW=1` runs this one; it
#     compiles the engine in release, a minute or two).
set -euo pipefail
cd "$(dirname "$0")/.."
bad=0

# The Tauri host crate (check 1) exists only on the Cipherline Next branch. The LAN-transfer Electron branch carries just the engine and the
# helper, and a `cargo tree` with no manifest would print an error that contains no feature name and so PASS: skip it explicitly instead.
if [ -f Cargo.toml ]; then
  out="$(cargo tree --offline --no-default-features -e normal,build,features -i cl-near 2>&1)"
  if grep -q 'dangerous-loopback' <<<"$out"; then echo "FAIL: dangerous-loopback reachable from a normal host build"; echo "$out"; bad=1; else echo "ok: host: dangerous-loopback is dev-only"; fi
else
  echo "skip: no Tauri host crate in this tree (helper check only)"
fi

cd near-helper
out="$(cargo tree --offline -e normal,build,features -i cl-near 2>&1)"
if grep -q 'dangerous-loopback' <<<"$out"; then echo "FAIL: dangerous-loopback reachable from a normal helper build"; echo "$out"; bad=1; else echo "ok: helper: dangerous-loopback is not in the default feature set"; fi

ctl="$(cargo tree --offline --features testkit -e normal,build,features -i cl-near 2>&1)"
if grep -q 'dangerous-loopback' <<<"$ctl"; then echo "ok: negative control: helper --features testkit DOES reach dangerous-loopback (so the check above can fail)"; else echo "FAIL: negative control did not see the feature; the helper check is blind"; echo "$ctl"; bad=1; fi

if [ "${NEAR_FENCE_SLOW:-0}" = "1" ]; then
  if cargo check --offline --release --features testkit >/dev/null 2>&1; then echo "FAIL: a RELEASE helper build with testkit compiled; the compile-time fence is broken"; bad=1; else echo "ok: a release helper build with testkit is refused at compile time"; fi
  if cargo check --offline --release >/dev/null 2>&1; then echo "ok: the plain release helper builds"; else echo "FAIL: the plain release helper does not build"; bad=1; fi
fi
exit $bad
