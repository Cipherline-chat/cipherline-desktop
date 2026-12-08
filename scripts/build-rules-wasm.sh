#!/usr/bin/env bash
# Build crates/cl-rules/wasm (the cl-rules engine) for wasm32-unknown-unknown and print its size and sha256.
# Same pattern as scripts/build-audio-wasm.sh: plain C ABI, no wasm-bindgen, no imports.
# The .wasm is installed into the desktop app by apps/desktop/scripts/gen-cl-rules-wasm.mjs (see docs/plans/mod-phase3-engine.md).
# This script is also part of the public desktop repo, whose CI and release build the engine with it.
#
# REPRODUCIBLE ON PURPOSE: the same source gives the same bytes in any checkout, under any user, because
#   - the compiler is pinned (crates/cl-rules/rust-toolchain.toml; installed here when missing),
#   - dependencies are pinned (Cargo.lock, --locked),
#   - machine paths that panic messages would embed (checkout, cargo home, target dir, rust-src) are remapped,
#   - flags are set here and nowhere else: RUSTFLAGS and cargo-config rustflags are deliberately ignored.
# A change to any of that changes the bytes: rebuild and re-record.
#
# Env: CARGO_TARGET_DIR (default: crates/cl-rules/target), CARGO_HOME, JOBS (default 8).
set -euo pipefail
# pwd -P: cargo and rustc must see the same (symlink-free) spelling that is remapped below
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
CRATE="$ROOT/crates/cl-rules"

CARGO_HOME_DIR="${CARGO_HOME:-$HOME/.cargo}"
mkdir -p "$CARGO_HOME_DIR"
CARGO_HOME_DIR="$(cd "$CARGO_HOME_DIR" && pwd -P)"
# not on PATH for services (the self-hosted release runner)
command -v rustup >/dev/null 2>&1 || PATH="$CARGO_HOME_DIR/bin:$PATH"
command -v rustup >/dev/null 2>&1 || { echo "ERROR: rustup is required (https://rustup.rs): the engine is built with the toolchain pinned in crates/cl-rules/rust-toolchain.toml" >&2; exit 1; }

TOOLCHAIN="$(sed -n 's/^channel[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$CRATE/rust-toolchain.toml")"
[ -n "$TOOLCHAIN" ] || { echo "ERROR: no channel in crates/cl-rules/rust-toolchain.toml" >&2; exit 1; }
export RUSTUP_TOOLCHAIN="$TOOLCHAIN"
if ! { LIBDIR="$(rustc --print target-libdir --target wasm32-unknown-unknown 2>/dev/null)" && [ -d "$LIBDIR" ]; }; then
  rustup toolchain install "$TOOLCHAIN" --profile minimal --no-self-update --target wasm32-unknown-unknown
fi

export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$CRATE/target}"
mkdir -p "$CARGO_TARGET_DIR"
CARGO_TARGET_DIR="$(cd "$CARGO_TARGET_DIR" && pwd -P)"
export CARGO_HOME="$CARGO_HOME_DIR"
SYSROOT="$(rustc --print sysroot)"
RUSTC_COMMIT="$(rustc -vV | sed -n 's/^commit-hash: //p')"
# SIMD is not needed (no float DSP) and would exclude older WebViews; opt-level s keeps the binary small.
# The last matching remap wins, so the target dir (often inside the checkout) comes after the checkout.
FLAGS=(
  "-Copt-level=s"
  "--remap-path-prefix=$ROOT=/cipherline"
  "--remap-path-prefix=$CARGO_HOME_DIR=/cargo"
  "--remap-path-prefix=$CARGO_TARGET_DIR=/target"
  "--remap-path-prefix=$SYSROOT/lib/rustlib/src/rust=/rustc/$RUSTC_COMMIT"
)
# \x1f-separated, so a path with a space in it stays one argument
CARGO_ENCODED_RUSTFLAGS="$(IFS=$'\x1f'; printf '%s' "${FLAGS[*]}")"
export CARGO_ENCODED_RUSTFLAGS
unset RUSTFLAGS

cargo build --release --locked -j "${JOBS:-8}" \
  --manifest-path "$CRATE/Cargo.toml" -p cl-rules-wasm --target wasm32-unknown-unknown
WASM="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/cl_rules_wasm.wasm"
BYTES="$(wc -c < "$WASM" | tr -d ' ')"
echo "built: $WASM"
echo "size:  $BYTES bytes ($(( BYTES / 1024 )) KiB), rustc $TOOLCHAIN"
if command -v sha256sum >/dev/null 2>&1; then sha256sum "$WASM"; else shasum -a 256 "$WASM"; fi
