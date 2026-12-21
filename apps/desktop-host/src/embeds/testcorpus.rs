//! Test-only: the live-saved media corpus (`unfurl/__fixtures__/media/corpus.json`, 2026-11-24: every hop's
//! status + headers, the body whole when small, else its first 16-64 KB; KLIPY media: headers + 64 magic
//! bytes only) replayed through the fake transport, the way Electron's invariant tests replay it through a
//! local server.

use super::fetch::testkit::{Fake, Handler};
use super::fetch::{Net, ResolveFn};
use crate::net;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;

const CORPUS: &str = include_str!("../../../desktop/electron/unfurl/__fixtures__/media/corpus.json");
const TENOR_PAGE: &str = include_str!("../../../desktop/electron/unfurl/__fixtures__/live/tenor-gif.html");

macro_rules! bodies {
    ($($n:literal),* $(,)?) => {
        pub fn body_of(name: &str) -> &'static [u8] {
            match name {
                $($n => include_bytes!(concat!("../../../desktop/electron/unfurl/__fixtures__/media/", $n)) as &'static [u8],)*
                other => panic!("no corpus body {other}"),
            }
        }
    };
}
bodies!(
    "animated-webp.bin", "discord-cdn-expired.bin", "discord-cdn-gif.bin", "discord-cdn-mp4-audio.bin", "discord-cdn-mp4-loop.bin", "discord-cdn-mp4-tailmoov.bin", "discord-cdn-png.bin",
    "discord-media-expired.bin", "giphy-media.bin", "gravatar-extensionless.bin", "imgur-direct-extensionless-hop1.bin", "klipy-gif.bin", "klipy-mp4.bin", "klipy-page.bin", "mdn-mp4.bin",
    "picsum-extensionless-hop1.bin", "reddit-i.bin", "tenor-media-gif.bin", "tenor-media-mp4.bin", "wikimedia-404.bin", "wikimedia-gif.bin"
);

#[derive(Clone)]
pub struct Hop {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Option<&'static [u8]>,
    pub total: Option<u64>,
    pub whole: bool,
}

pub struct Corpus {
    /// (id, url) in corpus order.
    pub entries: Vec<(String, String)>,
    hops: HashMap<String, Hop>,
}

fn norm(u: &str) -> String {
    url::Url::parse(u).map(|u| u.to_string()).unwrap_or_else(|_| u.to_owned())
}

pub fn load() -> Corpus {
    let v: Value = serde_json::from_str(CORPUS).unwrap();
    let mut entries = vec![];
    let mut hops = HashMap::new();
    for e in v["entries"].as_array().unwrap() {
        entries.push((e["id"].as_str().unwrap().to_owned(), e["url"].as_str().unwrap().to_owned()));
        for h in e["hops"].as_array().unwrap() {
            let headers = h["headers"].as_object().map(|m| m.iter().filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_owned()))).collect()).unwrap_or_default();
            hops.insert(
                norm(h["url"].as_str().unwrap()),
                Hop { status: h["status"].as_u64().unwrap() as u16, headers, body: h["body"].as_str().map(body_of), total: h["total"].as_u64(), whole: h["whole"].as_bool().unwrap_or(false) },
            );
        }
    }
    Corpus { entries, hops }
}

impl Corpus {
    pub fn url(&self, id: &str) -> String {
        self.entries.iter().find(|(i, _)| i == id).unwrap_or_else(|| panic!("no corpus entry {id}")).1.clone()
    }

    /// The server: replays the saved hop for a URL, honouring Range the way the real server did.
    pub fn answer(&self, u: &url::Url, req_headers: &[(String, String)]) -> (u16, Vec<(&'static str, String)>, Vec<u8>) {
        if u.host_str() == Some("tenor.com") {
            return (200, vec![("content-type", "text/html; charset=utf-8".into())], TENOR_PAGE.as_bytes().to_vec());
        }
        let Some(hop) = self.hops.get(u.as_str()) else { return (404, vec![("content-type", "text/plain".into())], b"not in corpus".to_vec()) };
        let h = |k: &str| hop.headers.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
        let mut out: Vec<(&'static str, String)> = vec![];
        for k in ["content-type", "location", "accept-ranges", "cache-control"] {
            if let Some(v) = h(k) {
                out.push((k, v));
            }
        }
        let Some(body) = hop.body else { return (hop.status, out, vec![]) };
        let total = if hop.whole { body.len() as u64 } else { hop.total.unwrap_or(body.len() as u64) };
        let range = req_headers.iter().find(|(k, _)| k == "Range").and_then(|(_, v)| v.strip_prefix("bytes=0-")?.parse::<usize>().ok());
        // A server that ignored Range in real life (Tenor's media) ignores it here too.
        let honours = hop.status == 206 || h("accept-ranges").as_deref() == Some("bytes") || h("content-range").is_some();
        if let (Some(end), true, true) = (range, honours, hop.status < 300) {
            let end = end.min(body.len() - 1);
            out.push(("content-range", format!("bytes 0-{end}/{total}")));
            out.push(("content-length", (end + 1).to_string()));
            return (206, out, body[..=end].to_vec());
        }
        out.push(("content-length", body.len().to_string()));
        (if hop.status == 206 { 200 } else { hop.status }, out, body.to_vec())
    }
}

/// A `Net` whose transport answers from `handler` and whose resolver treats named hosts as public
/// (except `localhost`, `.local` and `.invalid`, which fail like DNS would); IP literals use the real guard.
pub fn net_with(handler: Handler) -> (Net, Arc<Fake>) {
    let fake = Arc::new(Fake { hits: Default::default(), handler });
    let resolve: Arc<ResolveFn> = Arc::new(|u: &url::Url| match u.host() {
        Some(url::Host::Domain(d)) if d.ends_with(".invalid") => Err("Host did not resolve".into()),
        Some(url::Host::Domain(d)) if d != "localhost" && !d.ends_with(".local") && !d.ends_with(".localhost") => Ok("93.184.215.14:443".parse().unwrap()),
        _ => net::resolve_public(u),
    });
    (Net { transport: fake.clone(), resolve }, fake)
}

pub fn corpus_net() -> (Corpus, Net, Arc<Fake>) {
    let c = Arc::new(load());
    let c2 = c.clone();
    let (n, f) = net_with(Box::new(move |u, h| c2.answer(u, h)));
    (Arc::try_unwrap(c).unwrap_or_else(|_| load()), n, f)
}
