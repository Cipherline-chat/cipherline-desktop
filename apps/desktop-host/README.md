# Cipherline Next: the Rust desktop host

Cipherline is an encrypted Discord alternative with apps anyone can build, no ads, and code open to review.

This folder is the Rust half of the desktop client. It is a [Tauri 2](https://tauri.app) host (WebView2 on Windows) that
replaces Electron's main process. The React interface in [`../desktop/src`](../desktop/src) runs **unchanged** and talks to
the host through a `window.electronAPI` shim ([`shim/electron-api.js`](shim/electron-api.js)). Both clients are built from
this repository, so everything that runs on your machine can be read here.

It is published as part of each release. The source in this repository is a snapshot of the released code, with no history.

## What is here

| Path | What it is |
|---|---|
| `src/` | The host: local vault and key storage, end-to-end encryption, the bridge to the interface, notifications, tray, game activity, link embeds, the loopback server that serves the interface, the updater |
| `shim/` | The `window.electronAPI` shim the interface loads |
| `near-helper/`, `near-engine/` | The own-device history transfer engine (also shipped by the Electron app as `near-helper`) |
| `win-helper/` | A small Windows helper process |
| `vendor/cl-crypto/`, `vendor/cl-near/` | The cryptography and the device-to-device protocol crates the host links (vendored snapshot, see `vendor/cl-crypto/VENDORED.md`) |
| `capabilities/`, `permissions/` | The Tauri permission lists: the commands the interface may call, and from which origin |
| `tests/`, `examples/` | Rust tests with committed test vectors, and small example binaries |
| `tools/` | Build and check scripts (`inventory.mjs` regenerates `PARITY.md`) |
| `PARITY.md` | Member-by-member list of what the Electron preload offers and how the host answers it |

The interface (`../desktop`) and the shared package (`../../packages/shared`) are in this repository too. The host serves
the interface's production build from `../desktop/dist`.

## Build it yourself

You need Node 22, npm, and the Rust toolchain (`rustup`, stable). On Windows, the MSVC build tools (they also provide
`ml64.exe`, which the noise suppression code needs).

From the repository root:

```bash
# 1. JavaScript dependencies
npm ci --legacy-peer-deps --ignore-scripts

# 2. The moderation rules engine is built from source (needs rustup); the interface build needs it
bash scripts/build-rules-wasm.sh
node apps/desktop/scripts/gen-cl-rules-wasm.mjs --from-record

# 3. The shared package, then the interface
npm run build -w @cipherline/shared
cd apps/desktop
VITE_API_HOST=api.cipherline.chat npx vite build   # writes apps/desktop/dist
cd ../desktop-host
```

Then the Rust host. The checks run on any OS:

```bash
cargo test --no-default-features        # the host library: crypto, vault, bridge, protocol vectors
```

The Windows app (the installer):

```bash
# the installer's small drag plugin is built from source (needs the i686 MinGW compiler, e.g. from WSL or MSYS2)
bash windows/drag/build.sh
cargo install tauri-cli --version "^2" --locked
cargo tauri build --config tauri.bundle.conf.json    # NSIS installer under target/release/bundle/nsis/
```

For the noise-suppression model the build expects a file under `<resources>/dfn/`; fetch it with
`node ../desktop/scripts/fetch-dfn-model.mjs` before building.

To run it against a local interface build with live reload instead of an installer (Windows):

```powershell
$env:CL_RENDERER_URL = "http://localhost:5174"; cargo run
```

### What a source build does not include

A build from this repository has the same behaviour and the same open code as the official one, with these differences:

- It is **not signed** by Cipherline LLC, so Windows SmartScreen will warn when you install it, and it does not
  carry the official-client attestation secret.
- **Google Drive backup is off** unless you supply your own OAuth client: set `GOOGLE_DRIVE_CLIENT_ID` and
  `GOOGLE_DRIVE_CLIENT_SECRET` when you build.
- The update channel and signing keys are Cipherline's own; a build you made yourself does not take official updates.

## Layout of the app on disk

Cipherline Next is a separate app from the Electron one: its own identifier (`chat.cipherline.next`), its own profile folder
(`%APPDATA%\Cipherline-Next`), and its own loopback origin, so both can be installed side by side. It never writes to the
other app's profile.

## Security and licence

- Report a vulnerability as described in the repository's `SECURITY.md`.
- Apache-2.0, see [`LICENSE`](LICENSE). Third-party Rust crates keep their own licences (all permissive; none GPL, LGPL or AGPL).
  The licence audit of the dependency set is in `../desktop/LICENSES.md`.
