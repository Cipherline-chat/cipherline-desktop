//! Host errors, the same codes as Electron's `electron/miniapps/errors.ts` (contract section 1, `MINIAPP_*`). The renderer
//! (`apps/desktop/src/miniapps/host.ts`) sees only `{ ok: false, code, message }`, never a stack or a path.
use serde_json::{json, Value};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostError {
    pub code: &'static str,
    pub message: String,
}

pub const BAD_RELEASE: &str = "MINIAPP_BAD_RELEASE";
pub const BAD_SIGNATURE: &str = "MINIAPP_BAD_SIGNATURE";
pub const UNKNOWN_KEY: &str = "MINIAPP_UNKNOWN_KEY";
pub const REVOKED: &str = "MINIAPP_REVOKED";
pub const HASH_MISMATCH: &str = "MINIAPP_HASH_MISMATCH";
pub const TOO_LARGE: &str = "MINIAPP_TOO_LARGE";
pub const NOT_CACHED: &str = "MINIAPP_NOT_CACHED";
pub const BAD_INPUT: &str = "MINIAPP_BAD_INPUT";
pub const NO_KEY: &str = "MINIAPP_NO_KEY";
pub const BAD_RECORD: &str = "MINIAPP_BAD_RECORD";
pub const TOO_MANY_FRAMES: &str = "MINIAPP_TOO_MANY_FRAMES";
pub const FETCH_FAILED: &str = "MINIAPP_FETCH_FAILED";
/// A self-hosted app's files would come from a host the member has not agreed to (hosting.md section 2).
pub const HOST_CONSENT: &str = "MINIAPP_HOST_CONSENT";
/// A "Not reviewed" app is now signed by a different developer key than the one pinned when it was added (S5).
pub const KEY_CHANGED: &str = "MINIAPP_KEY_CHANGED";
/// A connected app lists a website the server's admin has not approved (S5).
pub const DOMAINS_NOT_APPROVED: &str = "MINIAPP_DOMAINS_NOT_APPROVED";
/// The server offered an older release than this device already ran for the install (floor.rs).
pub const OLDER_RELEASE: &str = "MINIAPP_OLDER_RELEASE";
/// The private inbox (contract 16.4): the reader list does not check out / is not the one the member was shown / is not
/// there for this device yet.
pub const INBOX_CHAIN: &str = "MINIAPP_INBOX_CHAIN";
pub const INBOX_KEY_CHANGED: &str = "MINIAPP_INBOX_KEY_CHANGED";
pub const INBOX_NOT_READY: &str = "MINIAPP_INBOX_NOT_READY";
pub const INTERNAL: &str = "MINIAPP_INTERNAL";
/// Abilities (contract 32): the app is not open or lacks the capability, a file handle that is gone, too many at once, a
/// website the release does not list, a transfer that cannot go on.
pub const NOT_ALLOWED: &str = "MINIAPP_NOT_ALLOWED";
pub const BAD_HANDLE: &str = "MINIAPP_BAD_HANDLE";
pub const RATE_LIMITED: &str = "MINIAPP_RATE_LIMITED";
pub const SITE_NOT_APPROVED: &str = "MINIAPP_SITE_NOT_APPROVED";
pub const TRANSFER_FAILED: &str = "MINIAPP_TRANSFER_FAILED";

pub fn err(code: &'static str, message: impl Into<String>) -> HostError {
    HostError { code, message: message.into() }
}

impl std::fmt::Display for HostError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}
impl std::error::Error for HostError {}

pub type HostResult<T> = Result<T, HostError>;

/// Electron's `wrap()`: `{ ok: true, value }` or `{ ok: false, code, message }`.
pub fn wrap(r: HostResult<Value>) -> Value {
    match r {
        Ok(value) => json!({ "ok": true, "value": value }),
        Err(e) => json!({ "ok": false, "code": e.code, "message": e.message }),
    }
}
