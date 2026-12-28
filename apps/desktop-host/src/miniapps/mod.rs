//! Apps v1 ("miniapps") host side for Cipherline Next. Contract: docs/plans/apps/contract.md; invariants M1-M14 in
//! docs/plans/apps/security-review.md. The Electron twin lives in apps/desktop/electron/miniapps/; both pass the same
//! golden vectors (packages/shared/miniapps/vectors/crypto-v1.json) and apply the same rules with the same error codes.
//!
//! Library half (no Tauri, tested on any OS): [`crypto`] + [`records`] (contract 7.3 sealing), [`release`] (3.1-3.2
//! verify, compiled-in release keys), [`cache`] + [`store`] (3.4 budget and the on-disk cache), [`fetch`] (3.3),
//! [`inbox_core`] + [`inbox`] (16.4-16.5, the private inbox of forms),
//! [`frame`] + [`scheme`] (4.1-4.2 address, CSP, prelude), [`host`] (frames, 4.4 monitor, kill switch, M2 check), [`keys`] (4.6, which key press is the member's) and
//! [`service`] (the bridge methods). The Windows shell half is `src/miniapps_host.rs`.
pub mod cache;
pub mod chain;
pub mod crypto;
pub mod domains;
pub mod errors;
pub mod fetch;
pub mod files;
pub mod floor;
pub mod frame;
pub mod helper;
pub mod host;
pub mod inbox;
pub mod inbox_core;
pub mod keys;
pub mod links;
pub mod maker;
pub mod pins;
pub mod records;
pub mod release;
pub mod scheme;
pub mod service;
pub mod store;
pub mod web_policy;
pub mod web_slot;
#[cfg(windows)]
pub mod web_win;
