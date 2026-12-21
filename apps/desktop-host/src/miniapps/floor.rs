//! The newest release of an app this device has run, per install (contract 3.2). Electron's `electron/miniapps/release-floor.ts`.
//!
//! A signature says who made a release, not that it is the current one: every release ever signed stays correctly signed, so
//! a server could hand out an old one with a bug that was fixed since. This is the device's own memory of how far an install
//! has come. An update moves it up; nothing moves it down (going back to older code means publishing it under a higher
//! version number). A device that never ran the app knows nothing: a release with a security bug therefore also goes into the
//! signed revocation list (signing-chain.md section 4).
//!
//!   `<root>/release-floor.json`   `{ "<install_id>": { app_id, version, signed_at } }`   (at most 2000 entries, longest unused dropped)
use super::chain::parse_iso_ms;
use super::errors::{err, HostResult, BAD_INPUT, BAD_RELEASE, OLDER_RELEASE};
use super::release::Release;
use serde_json::{json, Map, Value};
use std::path::PathBuf;
use std::sync::LazyLock;

const MAX_INSTALLS: usize = 2000;
static INSTALL_RE: LazyLock<regex::Regex> =
    LazyLock::new(|| regex::Regex::new(r"(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$").unwrap());

#[derive(Debug, Clone, PartialEq, Eq)]
struct Mark {
    app_id: String,
    version: String,
    signed_at: String,
    /// Version first, then when it was signed.
    order: ([u32; 3], i64),
}

impl Mark {
    fn new(app_id: &str, version: &str, signed_at: &str) -> Option<Mark> {
        let mut v = [0u32; 3];
        let mut parts = version.split('.');
        for n in &mut v {
            let p = parts.next().filter(|p| (1..=9).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()) && (*p == "0" || !p.starts_with('0')))?;
            *n = p.parse().ok()?;
        }
        if parts.next().is_some() {
            return None;
        }
        Some(Mark { app_id: app_id.into(), version: version.into(), signed_at: signed_at.into(), order: (v, parse_iso_ms(signed_at)?) })
    }
    fn of(r: &Release) -> Option<Mark> {
        Mark::new(&r.app_id, &r.version, r.raw.get("signed_at").and_then(Value::as_str)?)
    }
}

pub struct ReleaseFloor {
    file: PathBuf,
    /// Longest unused first, like Electron's Map.
    marks: Vec<(String, Mark)>,
}

impl ReleaseFloor {
    pub fn new(file: PathBuf) -> Self {
        let marks = std::fs::read(&file)
            .ok()
            .and_then(|b| serde_json::from_slice::<Map<String, Value>>(&b).ok())
            .map(|m| {
                m.iter()
                    .filter(|(k, _)| INSTALL_RE.is_match(k))
                    .filter_map(|(k, v)| {
                        let s = |f: &str| v.get(f).and_then(Value::as_str);
                        Some((k.to_ascii_lowercase(), Mark::new(s("app_id")?, s("version")?, s("signed_at")?)?))
                    })
                    .collect()
            })
            .unwrap_or_default(); // unreadable file: start empty, like a new device
        ReleaseFloor { file, marks }
    }

    fn get(&self, id: &str) -> Option<&Mark> {
        self.marks.iter().find(|(k, _)| k == id).map(|(_, m)| m)
    }

    /// For a release whose signature was already checked. Refuses when this install ran a newer one, or another app.
    pub fn check(&self, install_id: &str, rel: &Release) -> HostResult<()> {
        if !INSTALL_RE.is_match(install_id) {
            return Err(err(BAD_INPUT, "install_id"));
        }
        let Some(have) = self.get(&install_id.to_ascii_lowercase()) else { return Ok(()) };
        if have.app_id != rel.app_id {
            return Err(err(BAD_RELEASE, "this install is a different app"));
        }
        let now = Mark::of(rel).ok_or_else(|| err(BAD_RELEASE, "version"))?;
        if now.order < have.order {
            return Err(err(OLDER_RELEASE, format!("version {}, but this device already ran {}", rel.version, have.version)));
        }
        Ok(())
    }

    /// Once the release is complete on this device.
    pub fn record(&mut self, install_id: &str, rel: &Release) {
        let id = install_id.to_ascii_lowercase();
        let Some(now) = Mark::of(rel).filter(|_| INSTALL_RE.is_match(&id)) else { return };
        if self.get(&id).is_some_and(|have| now.order < have.order) {
            return;
        }
        self.marks.retain(|(k, _)| *k != id); // to the end: the one unused longest goes first
        self.marks.push((id, now));
        if self.marks.len() > MAX_INSTALLS {
            let extra = self.marks.len() - MAX_INSTALLS;
            self.marks.drain(..extra);
        }
        let m: Map<String, Value> = self.marks.iter().map(|(k, m)| (k.clone(), json!({ "app_id": m.app_id, "version": m.version, "signed_at": m.signed_at }))).collect();
        if let Some(dir) = self.file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(&self.file, serde_json::to_vec(&m).unwrap_or_default()); // best effort: kept in memory until the app closes
    }
}
