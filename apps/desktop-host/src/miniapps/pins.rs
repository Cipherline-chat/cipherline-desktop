//! Developer-key pins on this device (apps-store S5, "Not reviewed" apps). Electron's `electron/miniapps/pins.ts`.
//! The server pins the developer key at install; this is the device's own copy, so a server that later hands out a
//! different key for the same install is refused here too. The first key seen for an install wins and nothing replaces
//! it (an admin who really wants a new key removes the app and adds it again, which makes a new install id).
//!
//!   `<root>/developer-pins.json`   `{ "<install_id>": "<base64 key>" }`   (at most 2000 entries, oldest dropped)
use super::errors::{err, HostResult, BAD_INPUT, KEY_CHANGED};
use serde_json::{Map, Value};
use std::path::PathBuf;
use std::sync::LazyLock;

const MAX_PINS: usize = 2000;
static KEY_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^[A-Za-z0-9+/]{43}=$").unwrap());
static INSTALL_RE: LazyLock<regex::Regex> =
    LazyLock::new(|| regex::Regex::new(r"(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$").unwrap());

pub struct DeveloperKeyPins {
    file: PathBuf,
    /// Insertion order (oldest first), so the cap drops the oldest like Electron's Map.
    pins: Vec<(String, String)>,
}

impl DeveloperKeyPins {
    pub fn new(file: PathBuf) -> Self {
        let pins = std::fs::read(&file)
            .ok()
            .and_then(|b| serde_json::from_slice::<Map<String, Value>>(&b).ok())
            .map(|m| {
                m.into_iter()
                    .filter_map(|(k, v)| {
                        let v = v.as_str()?.to_owned();
                        (INSTALL_RE.is_match(&k) && KEY_RE.is_match(&v)).then(|| (k.to_ascii_lowercase(), v))
                    })
                    .collect()
            })
            .unwrap_or_default(); // unreadable file: start empty (the server pin still holds)
        DeveloperKeyPins { file, pins }
    }

    /// Pins on first sight; MINIAPP_KEY_CHANGED when the install already has a different key.
    pub fn check(&mut self, install_id: &str, key: &str) -> HostResult<()> {
        if !INSTALL_RE.is_match(install_id) {
            return Err(err(BAD_INPUT, "install_id"));
        }
        if !KEY_RE.is_match(key) {
            return Err(err(BAD_INPUT, "developer_key"));
        }
        let id = install_id.to_ascii_lowercase();
        match self.get(&id) {
            Some(have) if have == key => return Ok(()),
            Some(_) => return Err(err(KEY_CHANGED, "this app is now signed by a different key than when it was added")),
            None => {}
        }
        self.pins.push((id, key.to_owned()));
        if self.pins.len() > MAX_PINS {
            let extra = self.pins.len() - MAX_PINS;
            self.pins.drain(..extra);
        }
        let m: Map<String, Value> = self.pins.iter().map(|(k, v)| (k.clone(), Value::String(v.clone()))).collect();
        if let Some(dir) = self.file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(&self.file, serde_json::to_vec(&m).unwrap_or_default()); // best effort; the server pin still holds
        Ok(())
    }

    pub fn get(&self, install_id: &str) -> Option<&str> {
        let id = install_id.to_ascii_lowercase();
        self.pins.iter().find(|(k, _)| *k == id).map(|(_, v)| v.as_str())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const I: &str = "0e5c4b2a-1111-4222-8333-000000000001";
    const K1: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    const K2: &str = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA=";

    #[test]
    fn first_key_wins_and_survives_a_restart() {
        let d = std::env::temp_dir().join(format!("cl-miniapps-pins-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let f = d.join("developer-pins.json");
        let mut p = DeveloperKeyPins::new(f.clone());
        p.check(I, K1).unwrap();
        p.check(&I.to_uppercase(), K1).unwrap();
        assert_eq!(p.check(I, K2).unwrap_err().code, KEY_CHANGED);
        let mut again = DeveloperKeyPins::new(f);
        assert_eq!(again.get(I), Some(K1));
        assert_eq!(again.check(I, K2).unwrap_err().code, KEY_CHANGED);
        assert_eq!(again.check("nope", K1).unwrap_err().code, BAD_INPUT);
        assert_eq!(again.check(I, "short").unwrap_err().code, BAD_INPUT);
    }
}
