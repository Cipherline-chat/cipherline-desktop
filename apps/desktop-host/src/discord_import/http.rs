//! The real HTTP layer under [`super::client::DiscordClient`]: `ureq` through the host's TLS setup
//! (`cl_host::net::agent_builder`: SChannel on Windows).
//!
//! One GET per call, run on a short-lived worker thread so a Cancel returns at once (the blocking
//! socket read cannot be interrupted; an abandoned request ends on its own read timeout and its
//! answer is dropped). Redirects are never followed: Discord's API and CDN answer in place, and a
//! redirect off the allow-listed host would be the way to send the token somewhere else.

use super::client::{media_body_deadline_ms, BodyError, Cancel, FetchError, Fetcher, HttpRequest, HttpResponse};
use std::collections::BTreeMap;
use std::io::Read;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

/// Discord asks API clients to identify themselves this way (`DiscordBot ($url, $versionNumber)`).
const USER_AGENT: &str = "DiscordBot (https://cipherline.chat, 0.1)";

pub struct UreqFetcher;

struct OwnedRequest {
    url: String,
    headers: Vec<(String, String)>,
    timeout: Duration,
    max_body: u64,
    media_body: bool,
}

fn io_timed_out(e: &(dyn std::error::Error + 'static)) -> bool {
    let mut cur: Option<&(dyn std::error::Error + 'static)> = Some(e);
    while let Some(err) = cur {
        if let Some(io) = err.downcast_ref::<std::io::Error>() {
            return matches!(io.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock);
        }
        cur = err.source();
    }
    false
}

fn do_get(req: OwnedRequest) -> Result<HttpResponse, FetchError> {
    let agent = crate::net::agent_builder()
        .redirects(0)
        .user_agent(USER_AGENT)
        .timeout_connect(req.timeout)
        .timeout_read(req.timeout)
        .timeout_write(req.timeout)
        .build();
    let mut r = agent.get(&req.url);
    for (k, v) in &req.headers {
        r = r.set(k, v);
    }
    let resp = match r.call() {
        Ok(resp) | Err(ureq::Error::Status(_, resp)) => resp,
        Err(ureq::Error::Transport(t)) => {
            return Err(if io_timed_out(&t) { FetchError::Timeout } else { FetchError::Network(format!("{:?}", t.kind())) });
        }
    };
    let status = resp.status();
    if (300..400).contains(&status) {
        return Err(FetchError::Network("Redirect".into()));
    }
    let mut headers: BTreeMap<String, String> = BTreeMap::new();
    for name in resp.headers_names() {
        if let Some(v) = resp.header(&name) {
            headers.insert(name.to_lowercase(), v.to_owned());
        }
    }
    // A declared length over the limit is refused without reading the body (the answer says so).
    let declared: Option<u64> = headers.get("content-length").and_then(|h| h.trim().parse().ok());
    if declared.is_some_and(|d| d > req.max_body) {
        return Ok(HttpResponse { status, headers, body: Vec::new(), over_limit: true, body_error: None });
    }
    let mut body = Vec::new();
    if req.media_body {
        // A file download: a total deadline from the headers on (a per-read timeout alone lets a trickling body
        // run forever), and a broken body is reported as such rather than as a failed request.
        let deadline = Instant::now() + Duration::from_millis(media_body_deadline_ms(declared, req.max_body));
        let mut reader = resp.into_reader().take(req.max_body + 1);
        let mut chunk = [0u8; 64 * 1024];
        let mut body_error = None;
        loop {
            if Instant::now() >= deadline {
                body_error = Some(BodyError::Timeout);
                break;
            }
            match reader.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => body.extend_from_slice(&chunk[..n]),
                Err(_) => {
                    body_error = Some(BodyError::Interrupted);
                    break;
                }
            }
        }
        let over_limit = body.len() as u64 > req.max_body;
        if over_limit {
            body.truncate(req.max_body as usize);
        }
        return Ok(HttpResponse { status, headers, body, over_limit, body_error });
    }
    if let Err(e) = resp.into_reader().take(req.max_body + 1).read_to_end(&mut body) {
        return Err(if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) { FetchError::Timeout } else { FetchError::Network("Io".into()) });
    }
    let over_limit = body.len() as u64 > req.max_body;
    if over_limit {
        body.truncate(req.max_body as usize);
    }
    Ok(HttpResponse { status, headers, body, over_limit, body_error: None })
}

impl Fetcher for UreqFetcher {
    fn get(&self, req: &HttpRequest, cancel: &Cancel) -> Result<HttpResponse, FetchError> {
        if cancel.is_cancelled() {
            return Err(FetchError::Aborted);
        }
        let owned = OwnedRequest {
            url: req.url.to_owned(),
            headers: req.headers.iter().map(|(k, v)| ((*k).to_owned(), v.clone())).collect(),
            timeout: req.timeout,
            max_body: req.max_body,
            media_body: req.media_body,
        };
        let (tx, rx) = mpsc::channel();
        std::thread::Builder::new()
            .name("discord-import-http".into())
            .spawn(move || {
                let _ = tx.send(do_get(owned));
            })
            .map_err(|_| FetchError::Network("Spawn".into()))?;
        loop {
            match rx.recv_timeout(Duration::from_millis(50)) {
                Ok(r) => return r,
                Err(RecvTimeoutError::Timeout) => {
                    if cancel.is_cancelled() {
                        return Err(FetchError::Aborted);
                    }
                }
                Err(RecvTimeoutError::Disconnected) => return Err(FetchError::Network("Worker".into())),
            }
        }
    }
}
