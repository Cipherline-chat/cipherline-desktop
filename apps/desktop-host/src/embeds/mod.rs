//! Link embeds (docs/plans/embeds.md): the Rust port of Electron's `media-embed/` and `unfurl/`.
//!
//! Everything here is client-side: the host visits a link ON THIS DEVICE and the result goes into the
//! end-to-end encrypted message; the Cipherline server never sees a link's contents. Every outbound
//! request leaves through [`fetch`] (https only, DNS checked against private ranges and PINNED per hop,
//! every redirect re-checked, no cookies, no referrer, time and size caps).
//!
//! Layout (one file per Electron source file):
//! - [`fetch`]          pinned-fetch.ts   (transport + SSRF-guarded redirect loop)
//! - [`registry`]       media-registry.ts (unguessable tokens for the media the page is showing)
//! - [`media_serve`]    media-protocol.ts (Range streaming, type / size caps)
//! - [`ipc`]            media-embed/ipc.ts + unfurl/ipc.ts (argument validation, cache, concurrency)
//! - the rest           pure parsers, tested against the Electron fixtures

pub mod bandcamp;
pub mod clip_links;
pub mod clip_page;
pub mod fetch;
pub mod ipc;
pub mod media_probe;
pub mod media_serve;
pub mod media_sniff;
pub mod music;
pub mod page_media;
pub mod page_snapshot;
pub mod parse_page;
pub mod provider_links;
pub mod providers;
pub mod reddit;
pub mod registry;
pub mod snapshot_proxy;
pub mod snapshot_verdict;
pub mod social;
pub mod text;
pub mod timefmt;
pub mod tiktok;
pub mod twitch;
pub mod unfurl;
pub mod x;
pub mod youtube;

use serde_json::{Map, Value};

/// A JSON object builder that skips `None`s (Electron spreads `...(x ? {k: x} : {})`).
#[derive(Default)]
pub struct Obj(pub Map<String, Value>);

impl Obj {
    pub fn new() -> Self {
        Obj(Map::new())
    }
    pub fn set(mut self, k: &str, v: impl Into<Value>) -> Self {
        self.0.insert(k.to_owned(), v.into());
        self
    }
    pub fn opt<V: Into<Value>>(mut self, k: &str, v: Option<V>) -> Self {
        if let Some(v) = v {
            self.0.insert(k.to_owned(), v.into());
        }
        self
    }
    pub fn build(self) -> Value {
        Value::Object(self.0)
    }
}

#[cfg(test)]
pub(crate) mod testcorpus;

/// Test fixtures shared with Electron (`apps/desktop/electron/{unfurl,media-embed}/__fixtures__`).
#[cfg(test)]
pub(crate) mod fx {
    macro_rules! unfurl {
        ($n:literal) => {
            include_str!(concat!("../../../desktop/electron/unfurl/__fixtures__/", $n))
        };
    }
    macro_rules! clip {
        ($n:literal) => {
            include_str!(concat!("../../../desktop/electron/media-embed/__fixtures__/", $n))
        };
    }
    pub(crate) use clip;
    pub(crate) use unfurl;
}
