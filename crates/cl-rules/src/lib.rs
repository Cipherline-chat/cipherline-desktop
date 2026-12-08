//! `cl-rules`: Cipherline's one rule engine (moderation plan decision 10).
//!
//! * [`verify`]: signed rule-set verification (Ed25519, signer permission, anti-rollback, hash chain);
//! * [`compile`] / [`eval`]: linear-time evaluation of content rules, pre-send and on-receipt;
//! * [`api`]: the JSON front door used by the WebAssembly build.
//!
//! Spec, formats and failure modes: `docs/plans/mod-phase3-engine.md`. Test vectors: `packages/shared/moderation/vectors`.
//! The engine reads no clock and does no I/O; it never sees keys (callers decrypt lists, resolve permissions).

pub mod api;
pub mod canon;
pub mod compile;
pub mod eval;
pub mod links;
pub mod matchers;
pub mod normalize;
pub mod schema;
pub mod verify;

pub use compile::{Compiled, CompileError};
pub use schema::*;
pub use verify::{verify_rule_set, ChainPolicy, TrustedSigner, Verified, VerifyError, VerifyInput};
