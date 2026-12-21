//! "Import from Discord" (structure + history), the host side: a port of Electron's
//! `electron/discord-import/` (`ipc.ts`, `discord-client.ts`, `snapshot.ts`, `history.ts`, `redact.ts`).
//!
//! Platform-neutral and Tauri-free so it is unit-tested on any host; `src/discord_import_host.rs` is the thin
//! shell glue (vault-backed store, the `discordImport*` actions).
//!
//! The user's own Discord BOT token is the only secret. It is kept in the encrypted vault under
//! `discordImport.bot` (Electron's SecureStore key and JSON shape), sent only to `https://discord.com/api`
//! in an `Authorization: Bot` header, never put in a response, a log line or an error, and the only HTTP
//! method used anywhere is GET (the import is read-only on Discord's side).

pub mod client;
pub mod handlers;
pub mod history;
pub mod http;
pub mod quit_guard;
pub mod redact;
pub mod snapshot;
pub mod util;

#[cfg(test)]
mod testkit;
#[cfg(test)]
mod robustness_tests;
#[cfg(test)]
mod link_embeds_tests;
#[cfg(test)]
mod tests;
