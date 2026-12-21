//! Apps signing chain, Next side (docs/plans/apps/signing-chain.md). The twin of `electron/miniapps/chain.ts` and
//! `packages/shared/miniapps/chain.ts`: the same rules, checked against the same golden vectors
//! (`packages/shared/miniapps/vectors/chain-v1.json`). An offline ROOT key signs short-lived store certificates and revocation
//! lists; the store key signs releases (unchanged). No network here; the chain file is read and written by the service.
use super::crypto::canonical_json;
use super::release::import_pubkey;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signature, Verifier};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};

pub const STORE_CERT_PREFIX: &str = "cipherline-store-cert-v1\n";
pub const REVOCATION_PREFIX: &str = "cipherline-revocation-v1\n";
pub const MAX_CERT_DAYS: i64 = 100;
pub const STALE_CERT_DAYS: i64 = 30;
pub const MAX_SIGNED_AHEAD_MS: i64 = 24 * 3600_000;
const DAY_MS: i64 = 24 * 3600_000;
const CERT_FIELDS: &[&str] = &["v", "kind", "key_id", "pubkey", "serial", "not_before", "not_after", "sig"];
const REVOCATION_FIELDS: &[&str] = &["v", "kind", "seq", "issued_at", "revoked_key_ids", "revoked_releases", "sig"];

#[derive(Debug, Clone, PartialEq)]
pub struct TrustedKey {
    pub pubkey: String,
    pub key_id: String,
    /// ms since epoch; None for a legacy compiled-in key
    pub window: Option<(i64, i64)>,
}

#[derive(Debug, Default)]
pub struct Trust {
    pub keys: Vec<TrustedKey>,
    pub revoked_releases: Vec<String>,
    pub revocation_seq: u64,
    pub rejected: Vec<String>,
}

/// `YYYY-MM-DDTHH:MM:SS[.f{1,3}]Z` to ms since the Unix epoch (UTC); None for anything else.
pub fn parse_iso_ms(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 20 || *b.last()? != b'Z' || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let num = |a: usize, z: usize| -> Option<i64> { s.get(a..z).filter(|x| x.bytes().all(|c| c.is_ascii_digit())).and_then(|x| x.parse().ok()) };
    let (y, mo, d, h, mi, se) = (num(0, 4)?, num(5, 7)?, num(8, 10)?, num(11, 13)?, num(14, 16)?, num(17, 19)?);
    let mut ms = 0;
    match &s[19..s.len() - 1] {
        "" => {}
        f if f.starts_with('.') && (2..=4).contains(&f.len()) && f[1..].bytes().all(|c| c.is_ascii_digit()) => {
            ms = f[1..].parse::<i64>().ok()? * 10i64.pow(4 - f.len() as u32);
        }
        _ => return None,
    }
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || se > 59 {
        return None;
    }
    // days from civil (Howard Hinnant)
    let y2 = if mo <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * (if mo > 2 { mo - 3 } else { mo + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(((days * 24 + h) * 60 + mi) * 60_000 + se * 1000 + ms)
}

fn is_hex(s: &str, n: usize) -> bool {
    s.len() == n && s.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
}
fn is_uuid(s: &str) -> bool {
    let p: Vec<&str> = s.split('-').collect();
    p.len() == 5 && [8, 4, 4, 4, 12].iter().zip(&p).all(|(n, x)| x.len() == *n && x.bytes().all(|c| c.is_ascii_hexdigit()))
}
fn same_keys(o: &Map<String, Value>, fields: &[&str]) -> bool {
    o.len() == fields.len() && fields.iter().all(|f| o.contains_key(*f))
}
fn b64_len(s: &str, n: usize) -> bool {
    B64.decode(s).map(|v| v.len() == n).unwrap_or(false) && s.len() == (n.div_ceil(3)) * 4
}
pub fn key_id_of(pubkey_b64: &str) -> Option<String> {
    let raw = B64.decode(pubkey_b64).ok()?;
    Some(Sha256::digest(&raw).iter().take(8).map(|x| format!("{x:02x}")).collect())
}

fn signing_bytes(prefix: &str, v: &Value) -> Vec<u8> {
    let mut m = v.as_object().cloned().unwrap_or_default();
    m.remove("sig");
    let mut out = prefix.as_bytes().to_vec();
    out.extend(canonical_json(&Value::Object(m)).into_bytes());
    out
}

/// Shape check of a certificate (not its signature). Err = first problem.
pub fn validate_cert(v: &Value) -> Result<(), String> {
    let o = v.as_object().ok_or("cert must be an object")?;
    if !same_keys(o, CERT_FIELDS) {
        return Err("cert has missing or unknown fields".into());
    }
    let s = |k: &str| o.get(k).and_then(Value::as_str);
    if o["v"] != json!(1) || s("kind") != Some("store-cert") {
        return Err("v/kind".into());
    }
    let pubkey = s("pubkey").filter(|p| b64_len(p, 32)).ok_or("pubkey: expected base64 of 32 bytes")?;
    let key_id = s("key_id").filter(|k| is_hex(k, 16)).ok_or("key_id: expected 16 hex")?;
    if key_id_of(pubkey).as_deref() != Some(key_id) {
        return Err("key_id: does not match pubkey".into());
    }
    if !o["serial"].as_u64().is_some_and(|n| n >= 1) {
        return Err("serial: positive integer".into());
    }
    let nb = s("not_before").and_then(parse_iso_ms).ok_or("not_before: not an ISO time")?;
    let na = s("not_after").and_then(parse_iso_ms).ok_or("not_after: not an ISO time")?;
    if na <= nb {
        return Err("not_after must be after not_before".into());
    }
    if na - nb > MAX_CERT_DAYS * DAY_MS {
        return Err("certificate longer than 100 days".into());
    }
    s("sig").filter(|x| b64_len(x, 64)).ok_or("sig: expected base64 Ed25519 signature")?;
    Ok(())
}

pub fn validate_revocation(v: &Value) -> Result<(), String> {
    let o = v.as_object().ok_or("revocation must be an object")?;
    if !same_keys(o, REVOCATION_FIELDS) {
        return Err("revocation has missing or unknown fields".into());
    }
    if o["v"] != json!(1) || o["kind"].as_str() != Some("revocation") {
        return Err("v/kind".into());
    }
    if !o["seq"].as_u64().is_some_and(|n| n >= 1) {
        return Err("seq: positive integer".into());
    }
    o["issued_at"].as_str().and_then(parse_iso_ms).ok_or("issued_at: not an ISO time")?;
    let ids = o["revoked_key_ids"].as_array().filter(|a| a.len() <= 1000 && a.iter().all(|x| x.as_str().is_some_and(|k| is_hex(k, 16)))).ok_or("revoked_key_ids")?;
    let _ = ids;
    o["revoked_releases"].as_array().filter(|a| a.len() <= 5000 && a.iter().all(|x| x.as_str().is_some_and(is_uuid))).ok_or("revoked_releases")?;
    o["sig"].as_str().filter(|x| b64_len(x, 64)).ok_or("sig: expected base64 Ed25519 signature")?;
    Ok(())
}

fn signed_by_root(roots: &[String], msg: &[u8], sig_b64: &str) -> bool {
    let Some(sig) = B64.decode(sig_b64).ok().and_then(|b| Signature::from_slice(&b).ok()) else { return false };
    roots.iter().filter_map(|r| import_pubkey(r)).any(|k| k.verify(msg, &sig).is_ok())
}
pub fn verify_cert(v: &Value, roots: &[String]) -> Result<(), String> {
    validate_cert(v)?;
    if signed_by_root(roots, &signing_bytes(STORE_CERT_PREFIX, v), v["sig"].as_str().unwrap_or("")) { Ok(()) } else { Err("certificate is not signed by a trusted root".into()) }
}
pub fn verify_revocation(v: &Value, roots: &[String]) -> Result<(), String> {
    validate_revocation(v)?;
    if signed_by_root(roots, &signing_bytes(REVOCATION_PREFIX, v), v["sig"].as_str().unwrap_or("")) { Ok(()) } else { Err("revocation list is not signed by a trusted root".into()) }
}

/// A chain file: `{v:1, certs:[..], revocation: {..}|null}`; None when it is not usable as a whole.
pub fn parse_chain(v: &Value) -> Option<(&Vec<Value>, Option<&Value>)> {
    let o = v.as_object()?;
    if o.len() != 3 || o.get("v") != Some(&json!(1)) {
        return None;
    }
    let certs = o.get("certs")?.as_array().filter(|a| a.len() <= 64)?;
    let rev = match o.get("revocation")? {
        Value::Null => None,
        r if r.is_object() => Some(r),
        _ => return None,
    };
    Some((certs, rev))
}

/// Which keys may sign releases right now (see the shared TS `resolveTrust`). `legacy` = today's compiled-in keys (no window).
pub fn resolve_trust(roots: &[String], legacy: &[String], chain: Option<&Value>, now: i64, fresh: bool) -> Trust {
    let mut out = Trust::default();
    for k in legacy {
        out.keys.push(TrustedKey { pubkey: k.clone(), key_id: key_id_of(k).unwrap_or_default(), window: None });
    }
    let Some((certs, rev)) = chain.and_then(parse_chain) else { return out };
    if roots.is_empty() {
        return out;
    }
    let mut revoked_ids: Vec<String> = vec![];
    if let Some(r) = rev {
        match verify_revocation(r, roots) {
            Err(e) => out.rejected.push(format!("revocation: {e}")),
            Ok(()) => {
                revoked_ids = r["revoked_key_ids"].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(str::to_owned)).collect();
                out.revoked_releases = r["revoked_releases"].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(str::to_owned)).collect();
                out.revocation_seq = r["seq"].as_u64().unwrap_or(0);
            }
        }
    }
    for c in certs {
        if let Err(e) = verify_cert(c, roots) {
            out.rejected.push(format!("cert: {e}"));
            continue;
        }
        let key_id = c["key_id"].as_str().unwrap_or("");
        if revoked_ids.iter().any(|i| i == key_id) {
            out.rejected.push(format!("cert {key_id}: revoked"));
            continue;
        }
        let (from, to) = (parse_iso_ms(c["not_before"].as_str().unwrap_or("")).unwrap_or(0), parse_iso_ms(c["not_after"].as_str().unwrap_or("")).unwrap_or(0));
        if fresh && now > to + STALE_CERT_DAYS * DAY_MS {
            out.rejected.push(format!("cert {key_id}: expired too long ago for a new download"));
            continue;
        }
        out.keys.push(TrustedKey { pubkey: c["pubkey"].as_str().unwrap_or("").to_owned(), key_id: key_id.to_owned(), window: Some((from, to)) });
    }
    out.keys.retain(|k| !revoked_ids.contains(&k.key_id));
    out
}

/// `signed_at` rule for one key: not more than 24 h ahead of `now`, and inside the key's window when it has one.
pub fn window_allows(window: Option<(i64, i64)>, signed_at: &str, now: i64) -> bool {
    let Some(t) = parse_iso_ms(signed_at) else { return false };
    t <= now + MAX_SIGNED_AHEAD_MS && window.is_none_or(|(a, b)| t >= a && t <= b)
}

/// The windows map `VerifyOptions` takes (base64 key to window), for the keys that have one.
pub fn windows_of(t: &Trust) -> HashMap<String, (i64, i64)> {
    t.keys.iter().filter_map(|k| k.window.map(|w| (k.pubkey.clone(), w))).collect()
}

/// Merge a received chain into the kept one: only verified certificates and revocation lists survive, certificates by key_id (higher
/// serial wins), the revocation list with the higher `seq` (never rolls back). None when nothing changed or `incoming` is unusable.
pub fn merge_chain(kept: Option<&Value>, incoming: &Value, roots: &[String]) -> Option<Value> {
    let (inc_certs, inc_rev) = parse_chain(incoming)?;
    if roots.is_empty() {
        return None;
    }
    let (cur_certs, cur_rev) = kept.and_then(parse_chain).map(|(c, r)| (c.clone(), r.cloned())).unwrap_or_default();
    let mut certs: BTreeMap<String, Value> = BTreeMap::new();
    for c in cur_certs.iter() {
        if verify_cert(c, roots).is_ok() {
            certs.insert(c["key_id"].as_str().unwrap_or("").to_owned(), c.clone());
        }
    }
    for c in inc_certs {
        if verify_cert(c, roots).is_err() {
            continue;
        }
        let id = c["key_id"].as_str().unwrap_or("").to_owned();
        if certs.get(&id).is_none_or(|h| c["serial"].as_u64() > h["serial"].as_u64()) {
            certs.insert(id, c.clone());
        }
    }
    let mut revocation = cur_rev.filter(|r| verify_revocation(r, roots).is_ok());
    if let Some(r) = inc_rev.filter(|r| verify_revocation(r, roots).is_ok()) {
        if revocation.as_ref().is_none_or(|k| r["seq"].as_u64() > k["seq"].as_u64()) {
            revocation = Some(r.clone());
        }
    }
    let mut list: Vec<Value> = certs.into_values().collect();
    list.sort_by_key(|c| c["serial"].as_u64());
    let next = json!({ "v": 1, "certs": list, "revocation": revocation });
    let cur = json!({ "v": 1, "certs": cur_certs, "revocation": kept.and_then(parse_chain).and_then(|(_, r)| r.cloned()) });
    if next == cur { None } else { Some(next) }
}

#[cfg(test)]
mod vectors_test {
    use super::*;

    fn vectors() -> Value {
        serde_json::from_str(include_str!("../../../../packages/shared/miniapps/vectors/chain-v1.json")).unwrap()
    }
    fn strs(v: &Value) -> Vec<String> {
        v.as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_owned()).collect()
    }

    #[test]
    fn every_case_matches_the_reference() {
        let v = vectors();
        let (roots, legacy) = (strs(&v["roots"]), strs(&v["legacy"]));
        let cases = v["cases"].as_array().unwrap();
        assert!(cases.len() >= 13);
        for c in cases {
            let chain = if c["chain"].is_null() { None } else { Some(&c["chain"]) };
            let t = resolve_trust(&roots, &legacy, chain, c["now"].as_i64().unwrap(), c["fresh"].as_bool().unwrap());
            let want = v["signers"][c["signer"].as_str().unwrap()].as_str().unwrap();
            let ok = t.keys.iter().find(|k| k.pubkey == want).is_some_and(|k| window_allows(k.window, c["signed_at"].as_str().unwrap(), c["now"].as_i64().unwrap()));
            assert_eq!(ok, c["expect"].as_bool().unwrap(), "{}", c["name"]);
        }
    }

    #[test]
    fn bad_certificates_and_other_root() {
        let v = vectors();
        let roots = strs(&v["roots"]);
        for b in v["bad_certs"].as_array().unwrap() {
            assert!(verify_cert(&b["cert"], &roots).is_err(), "{}", b["name"]);
        }
        let good = &v["cases"][0]["chain"]["certs"][0];
        assert!(verify_cert(good, &roots).is_ok());
        assert!(verify_cert(good, &[v["other_root"].as_str().unwrap().to_owned()]).is_err());
        assert_eq!(key_id_of(good["pubkey"].as_str().unwrap()).unwrap(), good["key_id"].as_str().unwrap());
    }

    #[test]
    fn revocation_never_rolls_back() {
        let v = vectors();
        let roots = strs(&v["roots"]);
        let (kept, inc) = (&v["revocation_rollback"]["kept"], &v["revocation_rollback"]["incoming"]);
        assert!(merge_chain(Some(&json!({"v":1,"certs":[],"revocation":kept})), &json!({"v":1,"certs":[],"revocation":inc}), &roots).is_none());
        let up = merge_chain(Some(&json!({"v":1,"certs":[],"revocation":inc})), &json!({"v":1,"certs":[],"revocation":kept}), &roots).unwrap();
        assert_eq!(up["revocation"]["seq"], json!(2));
    }

    #[test]
    fn iso_parser() {
        assert_eq!(parse_iso_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_iso_ms("2027-01-10T00:00:00.000Z"), Some(1799539200000));
        assert_eq!(parse_iso_ms("2027-01-10T00:00:00.5Z"), Some(1799539200500));
        assert_eq!(parse_iso_ms("2027-01-10 00:00:00Z"), None);
        assert_eq!(parse_iso_ms("2027-13-10T00:00:00Z"), None);
    }

    #[test]
    fn no_roots_no_legacy_trusts_nothing() {
        let v = vectors();
        let t = resolve_trust(&[], &[], Some(&v["cases"][0]["chain"]), 0, true);
        assert!(t.keys.is_empty());
    }
}
