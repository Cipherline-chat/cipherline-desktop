#!/usr/bin/env bash
# Build the MCP relay (apps/desktop-host/mcp-relay: the small Rust program an AI assistant launches over stdio, which forwards to the
# running Cipherline app over a private pipe / unix socket) and place it at apps/desktop/build/Release/cipherline-mcp[.exe] for
# electron-builder's extraResources. Why a native binary and not a Node script: the Electron `runAsNode` fuse is deliberately OFF and
# must stay off, and most Claude Desktop users have no Node installed (docs/plans/mod-phase5b-mcp.md, "Packaging").
#
# FAIL-SAFE BY DESIGN, exactly like build-near-helper.sh. This script ALWAYS exits 0:
#   - the relay built    -> the real binary at build/Release/cipherline-mcp[.exe];
#   - no cargo / no docker / the build failed -> NO file and a ::warning:: line.
# package.json packages it with `extraResources: { from: "build/Release", filter: [..., "cipherline-mcp", "cipherline-mcp.exe"] }`: a filter
# copies what exists and silently skips what does not, so "no relay" becomes "this build's Settings says the assistant connector is not
# included" (the card checks the file) instead of "the release fails". On Windows the .exe is then signed with the app's certificate by
# electron-builder, and scripts/verify-windows-signatures.ps1 holds EVERY PE file under win-unpacked to the Cipherline LLC signer.
#
# Where it runs (shell: bash steps of .github/workflows/release-desktop.yml, each continue-on-error):
#   Linux   : inside `rust:1-bullseye` pinned by digest (the same as near-helper: Debian 11 = glibc 2.31 floor). Falls back to a native
#             cargo build only when there is no docker.
#   macOS   : native cargo, both Apple targets, `lipo` into one universal Mach-O (electron-builder signs it with the app identity).
#   Windows : native cargo, x86_64-pc-windows-msvc.
# The relay has its own workspace and Cargo.lock; `--locked` makes the build reproducible.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP="$(cd "$HERE/.." && pwd)"
HOST_DIR="$(cd "$DESKTOP/../desktop-host" && pwd)"
CRATE="$HOST_DIR/mcp-relay"
OUT_DIR="$DESKTOP/build/Release"
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) OS=windows; DEST="$OUT_DIR/cipherline-mcp.exe"; CARGO_BIN="cipherline-mcp.exe" ;;
  Darwin)               OS=mac;     DEST="$OUT_DIR/cipherline-mcp";     CARGO_BIN="cipherline-mcp" ;;
  *)                    OS=linux;   DEST="$OUT_DIR/cipherline-mcp";     CARGO_BIN="cipherline-mcp" ;;
esac
mkdir -p "$OUT_DIR"
rm -f "$DEST"

warn() { echo "::warning title=AI assistant connector::$1 - this $OS release ships WITHOUT the MCP relay: Settings, Advanced, Connect an AI assistant will say the connector is not included. Install Rust on this runner."; }

build_linux() {
  if command -v docker >/dev/null 2>&1; then
    local tmp; tmp="$(mktemp -d)"
    docker run --rm --user "$(id -u):$(id -g)" \
      -e CARGO_HOME=/tmp/cargo -e CARGO_TARGET_DIR=/tmp/target \
      -v "$HOST_DIR":/w:ro -v "$tmp":/out \
      rust:1-bullseye@sha256:4730e387a220a08a365c77da3096544dde214f9d796c16284d4be45438cad4a9 bash -euc 'cd /w/mcp-relay && cargo build --release --locked && cp /tmp/target/release/cipherline-mcp /out/cipherline-mcp' \
      && cp "$tmp/cipherline-mcp" "$DEST"
    local rc=$?
    rm -rf "$tmp"
    return $rc
  fi
  command -v cargo >/dev/null 2>&1 || return 127
  ( cd "$CRATE" && cargo build --release --locked ) && cp "$CRATE/target/release/$CARGO_BIN" "$DEST"
}

build_mac() {
  command -v cargo >/dev/null 2>&1 || return 127
  command -v lipo >/dev/null 2>&1 || return 127
  command -v rustup >/dev/null 2>&1 && rustup target add aarch64-apple-darwin x86_64-apple-darwin >/dev/null 2>&1
  ( cd "$CRATE" \
    && cargo build --release --locked --target aarch64-apple-darwin \
    && cargo build --release --locked --target x86_64-apple-darwin ) || return 1
  lipo -create -output "$DEST" \
    "$CRATE/target/aarch64-apple-darwin/release/$CARGO_BIN" \
    "$CRATE/target/x86_64-apple-darwin/release/$CARGO_BIN" && chmod +x "$DEST"
}

build_windows() {
  command -v cargo >/dev/null 2>&1 || return 127
  # The Windows VersionInfo resource (build.rs) takes the app's version.
  export CL_HELPER_VERSION="$(cd "$DESKTOP" && node -p "require('./package.json').version" 2>/dev/null || echo 0.0.0)"
  ( cd "$CRATE" && cargo build --release --locked --target x86_64-pc-windows-msvc ) \
    && cp "$CRATE/target/x86_64-pc-windows-msvc/release/$CARGO_BIN" "$DEST"
}

rc=0
case "$OS" in
  linux) build_linux; rc=$? ;;
  mac) build_mac; rc=$? ;;
  windows) build_windows; rc=$? ;;
esac

# Linux: the same glibc floor as every other native binary we ship. Not allowed to fail a release: over the floor = dropped, with a warning.
if [ "$rc" -eq 0 ] && [ "$OS" = linux ] && [ -s "$DEST" ] && ! bash "$HERE/check-glibc-floor.sh" 2.31 "$DEST"; then
  rc=3
fi

if [ "$rc" -eq 0 ] && [ -s "$DEST" ]; then
  chmod +x "$DEST" 2>/dev/null || true
  echo "mcp relay built: $DEST ($(wc -c < "$DEST") bytes)"
else
  if [ "$rc" -eq 127 ]; then warn "no Rust toolchain (or docker / lipo) on this runner"; else warn "the relay build failed (exit $rc)"; fi
  rm -f "$DEST"
fi
exit 0
