//! Cipherline desktop host, proof of concept.
//!
//! The Electron main process is replaced by this crate; the React renderer
//! (`apps/desktop/src`) runs unchanged in WebView2 and talks to it through a
//! `window.electronAPI` compatibility shim (`shim/electron-api.js`).
//!
//! What is ported here is the slice the renderer needs to BOOT against an
//! existing install's data:
//! - [`kv_crypto`]: `electron/kv-crypto.ts` + `record-binding.ts` (the
//!   `secureLocalStore` at-rest layer), byte-compatible.
//! - [`os_crypt`]: reads the master key Electron's `safeStorage` wrapped on
//!   Windows (Chromium OSCrypt: DPAPI key in `Local State`, `v10` AES-GCM).
//! - [`keystore`]: resolves `%APPDATA%\Cipherline\store.key` the way
//!   `electron/storage.ts` does.

pub mod keystore;
pub mod electron_idb;
pub mod leveldb_files;
pub mod store_safety;
pub mod restore;
pub mod spell;
pub mod overlay_glyphs;
pub mod game_art;
pub mod window_geom;
pub mod kv_crypto;
pub mod net;
pub mod proxy;
pub mod account;
pub mod app_crypto;
pub mod bridge;
pub mod call_popout;
pub mod channels;
pub mod replay_segments;
pub mod e2ee;
pub mod drive;
pub mod media;
pub mod update;
pub mod update_schedule;
pub mod authenticode;
pub mod attest;
pub mod deep_link;
pub mod key_links;
pub mod server_key;
pub mod notif_reply;
pub mod freeze;
pub mod stall_stack;
pub mod mem_high;
pub mod consent;
pub mod staging_lock;
pub mod proc_events;
pub mod crash;
pub mod boost;
pub mod paypal;
pub mod pay_window;
pub mod rpc;
pub mod files;
pub mod game;
pub mod hotkeys;
pub mod hybrid_gpu;
pub mod sysload;
pub mod identity;
pub mod os_crypt;
pub mod hostlog;
pub mod discord_import;
pub mod embeds;
pub mod html_fullscreen;
pub mod share;
pub mod share_encode;
pub mod share_ladder;
pub mod share_memory;
#[cfg(windows)]
pub mod nvenc;
#[cfg(windows)]
#[allow(warnings)]
mod nvenc_sys;
pub mod frame_path;
pub mod app_audio;
pub mod hdr;
pub mod capture_guard;
pub mod capture_plan;
pub mod handover;
pub mod static_server;
pub mod crash_strike;
pub mod context_menu;
pub mod theme;
pub mod stream_gcm;
pub mod winnative;
#[cfg(target_os = "macos")]
pub mod macnative;
pub mod vault;
pub mod vault_gate;
pub mod native_confirm;
pub mod host_i18n;
pub mod diag;
pub mod near;
pub mod boot_vault;
pub mod capped_log;
pub mod hold_keys;
pub mod oauth_callback;
pub mod panic_ledger;
pub mod storage_location;
pub mod storage_move;
pub mod web_permissions;
pub mod webview_env;
pub mod smoke;
pub mod miniapps;
mod hardening_guard;
