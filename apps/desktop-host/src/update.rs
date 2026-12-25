//! Auto-update: the pure half (feed config, signed-manifest check, manifest
//! parse, version order). The host half is `update_host.rs`.
//!
//! Same design as Electron's updater (`electron/update-manifest-signature.ts`,
//! `signed-update-provider.ts`). CI publishes an electron-builder-shaped
//! manifest (`version`, `files[].url/sha512/size`) and an Ed25519 `<manifest>.sig`
//! next to it. The client accepts the manifest only if the signature verifies
//! against a pinned public key, then downloads the installer it names and
//! checks its SHA-512 and size, after the download and again right before running
//! it ([`verify_installer`]). Signed builds also require the installer's
//! Authenticode publisher (`authenticode.rs`).
//!
//! SWITCHING FROM ELECTRON: everything that names the feed is in [`FEED`]
//! ([`STAGING_FEED`] or, for a production build, [`PROD_FEED`]).
//! Today Next reads its own files (`next/staging.yml`), signed under its own
//! domain string with the existing staging key, so Electron never reads them
//! and a Next manifest can never pass as an Electron one. At cutover the feed
//! becomes Electron's own (`staging.yml` / `latest.yml` with Electron's domain
//! and keys). The manifest is already in Electron's format, so existing
//! Electron installs can then be pointed at the Next installer.

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use ed25519_dalek::{Signature, VerifyingKey};
use sha2::{Digest, Sha256, Sha512};
use std::io::Read;
use std::path::PathBuf;

pub struct Feed {
    /// Where manifests and installers live (https, trailing slash).
    pub base_url: &'static str,
    pub channel: &'static str,
    pub manifest: &'static str,
    /// The signed message's domain (`<domain>:<channel>:<manifest>:<sha256 hex>`).
    pub domain: &'static str,
    /// Base64 raw Ed25519 public keys allowed to sign this channel.
    pub keys: &'static [&'static str],
}

/// Staging builds: `next/staging.yml`, signed with the staging key.
pub const STAGING_FEED: Feed = Feed {
    base_url: "https://updates.cipherline.chat/next/",
    channel: "staging",
    manifest: "staging.yml",
    domain: "cipherline-next-update-manifest:v1",
    // Electron's staging key #1 (apps/desktop/electron/update-manifest-keys.ts, created 2026-10-13).
    keys: &["nvUzPHbJcJ7rT/s8i1IMddeg0oGafVPhyMS0WvMt8+c="],
};

/// Production builds: `next/latest.yml`, signed with the STABLE key. A staging-key
/// signature never passes here (different key, and the channel and file name are in
/// the signed message), so a staging build can never be offered to production users.
pub const PROD_FEED: Feed = Feed {
    base_url: "https://updates.cipherline.chat/next/",
    channel: "latest",
    manifest: "latest.yml",
    domain: "cipherline-next-update-manifest:v1",
    // Electron's stable key #1 (apps/desktop/electron/update-manifest-keys.ts, created 2026-10-13).
    keys: &["DLZ322UBLPSX6QMNv2kfuyAvcoazz1fqNtB3Hoa6sYw="],
};

/// Whether this is a production build: CI sets `CL_NEXT_CHANNEL=latest` for a
/// production-API build (build-next-windows.yml). Anything else is a staging build.
pub const PROD_BUILD: bool = match option_env!("CL_NEXT_CHANNEL") {
    Some(v) => matches!(v.as_bytes(), b"latest"),
    None => false,
};

/// The feed this build reads until the user picks a channel in Settings.
pub const FEED: Feed = if PROD_BUILD { PROD_FEED } else { STAGING_FEED };

/// Vault entry for the channel picked in Settings (Electron's `updateChannel`). Not one of the
/// renderer-writable keys: only `updaterSetChannel` writes it.
pub const CHANNEL_STORE_KEY: &str = "updateChannel";

/// The feed for the saved choice; none (or anything else) is the build's own [`FEED`].
/// Whatever the choice, a version is only offered when [`is_newer`] (no downgrades, as in Electron).
pub fn feed_for(choice: Option<&str>) -> &'static Feed {
    match choice {
        Some("latest") => &PROD_FEED,
        Some("staging") => &STAGING_FEED,
        _ => &FEED,
    }
}

/// The exact bytes that are signed for `manifest_bytes`.
pub fn signed_message(feed: &Feed, manifest_bytes: &[u8]) -> Vec<u8> {
    let digest: String = Sha256::digest(manifest_bytes).iter().map(|b| format!("{b:02x}")).collect();
    format!("{}:{}:{}:{digest}", feed.domain, feed.channel, feed.manifest).into_bytes()
}

/// A `.sig` body → the 64-byte signature, only in its one canonical base64 form.
pub fn parse_signature(text: &str) -> Option<[u8; 64]> {
    let t = text.strip_suffix("\r\n").or_else(|| text.strip_suffix('\n')).unwrap_or(text);
    if t.len() != 88 || !t.ends_with("==") || !t[..86].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/') {
        return None;
    }
    let raw = B64.decode(t).ok()?;
    (B64.encode(&raw) == t).then(|| raw.try_into().ok()).flatten()
}

/// Whether `sig_text` is a valid signature over `manifest_bytes` by one of the feed's keys.
pub fn verify_manifest(feed: &Feed, manifest_bytes: &[u8], sig_text: &str) -> bool {
    let Some(sig) = parse_signature(sig_text) else { return false };
    let sig = Signature::from_bytes(&sig);
    let msg = signed_message(feed, manifest_bytes);
    feed.keys.iter().any(|k| {
        let Ok(raw) = B64.decode(k) else { return false };
        let Ok(raw): Result<[u8; 32], _> = raw.try_into() else { return false };
        VerifyingKey::from_bytes(&raw).is_ok_and(|vk| vk.verify_strict(&msg, &sig).is_ok())
    })
}

#[derive(Debug, Clone, PartialEq)]
pub struct Manifest {
    pub version: String,
    /// Relative to the feed's base URL.
    pub url: String,
    /// Base64 SHA-512 of the installer.
    pub sha512: String,
    pub size: u64,
}

fn unquote(v: &str) -> &str {
    let v = v.trim();
    v.strip_prefix('\'').and_then(|x| x.strip_suffix('\'')).or_else(|| v.strip_prefix('"').and_then(|x| x.strip_suffix('"'))).unwrap_or(v)
}

/// electron-builder's manifest (the subset the app reads): the top-level
/// `version` and the FIRST entry of `files`.
pub fn parse_manifest(text: &str) -> Option<Manifest> {
    let (mut version, mut url, mut sha512, mut size) = (None, None, None, None);
    let mut in_files = false;
    let mut entries = 0;
    for line in text.lines() {
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        let indented = line.starts_with(' ');
        if !indented {
            in_files = line.starts_with("files:");
            if let Some(v) = line.strip_prefix("version:") {
                version = Some(unquote(v).to_owned());
            }
            continue;
        }
        if !in_files {
            continue;
        }
        let item = line.trim_start();
        let item = if let Some(rest) = item.strip_prefix("- ") {
            entries += 1;
            rest
        } else {
            item
        };
        if entries != 1 {
            continue;
        }
        if let Some(v) = item.strip_prefix("url:") {
            url = Some(unquote(v).to_owned());
        } else if let Some(v) = item.strip_prefix("sha512:") {
            sha512 = Some(unquote(v).to_owned());
        } else if let Some(v) = item.strip_prefix("size:") {
            size = unquote(v).parse().ok();
        }
    }
    let m = Manifest { version: version?, url: url?, sha512: sha512?, size: size? };
    (parse_version(&m.version).is_some() && installer_name_ok(&m.url) && B64.decode(&m.sha512).is_ok_and(|h| h.len() == 64) && m.size > 0).then_some(m)
}

/// A bare installer file name: it is joined to both the feed URL and a local folder,
/// so no separators, drive or stream colons, or `..`.
pub fn installer_name_ok(name: &str) -> bool {
    name.len() <= 200 && name.ends_with(".exe") && !name.contains("..") && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b' '))
}

/// Our folder under `%LOCALAPPDATA%` for the downloaded installer. Beside, never
/// inside, the app's own install and profile folders.
pub const DOWNLOAD_DIR: &str = "Cipherline-Next-Updates";

/// `%LOCALAPPDATA%\<DOWNLOAD_DIR>`, or None when the variable is missing or not an
/// absolute drive path. There is deliberately no `%TEMP%` fallback.
pub fn download_dir(local_appdata: Option<&str>) -> Option<PathBuf> {
    let base = local_appdata?;
    let b = base.as_bytes();
    (b.len() > 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && matches!(b[2], b'\\' | b'/')).then(|| PathBuf::from(base).join(DOWNLOAD_DIR))
}

/// Whether `reader` yields exactly the manifest's `size` bytes with its SHA-512.
pub fn verify_installer(reader: impl Read, size: u64, sha512: &str) -> Result<(), String> {
    let mut reader = reader.take(size.saturating_add(1));
    let mut h = Sha512::new();
    let mut done = 0u64;
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("installer unreadable: {e}"))?;
        if n == 0 {
            break;
        }
        done += n as u64;
        h.update(&buf[..n]);
    }
    if done != size || B64.encode(h.finalize()) != sha512 {
        return Err(format!("installer did not match the signed manifest ({done} of {size} bytes)"));
    }
    Ok(())
}

/// `MAJOR.MINOR.PATCH[-pre]` → comparable parts (a release sorts after its prereleases).
pub fn parse_version(v: &str) -> Option<(u64, u64, u64, Option<String>)> {
    let (core, pre) = match v.split_once('-') {
        Some((c, p)) if !p.is_empty() => (c, Some(p.to_owned())),
        Some(_) => return None,
        None => (v, None),
    };
    let mut it = core.split('.');
    let n = |s: Option<&str>| s.filter(|x| !x.is_empty() && x.bytes().all(|b| b.is_ascii_digit())).and_then(|x| x.parse().ok());
    let (a, b, c) = (n(it.next())?, n(it.next())?, n(it.next())?);
    it.next().is_none().then_some((a, b, c, pre))
}

/// Whether `candidate` is newer than `current` (semver order, numeric prerelease parts).
pub fn is_newer(candidate: &str, current: &str) -> bool {
    let (Some(a), Some(b)) = (parse_version(candidate), parse_version(current)) else { return false };
    if (a.0, a.1, a.2) != (b.0, b.1, b.2) {
        return (a.0, a.1, a.2) > (b.0, b.1, b.2);
    }
    match (&a.3, &b.3) {
        (None, None) => false,
        (None, Some(_)) => true,
        (Some(_), None) => false,
        (Some(x), Some(y)) => {
            let key = |s: &str| s.split('.').map(|p| p.parse::<u64>().map(|n| (0, n, String::new())).unwrap_or((1, 0, p.to_owned()))).collect::<Vec<_>>();
            key(x) > key(y)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    const MANIFEST: &str = "version: 0.1.42\nfiles:\n  - url: cipherline-next-0.1.42-setup.exe\n    sha512: AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==\n    size: 10781499\npath: cipherline-next-0.1.42-setup.exe\nsha512: AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==\nreleaseDate: '2026-11-19T01:00:00.000Z'\n";

    fn test_feed(pk: &'static str) -> Feed {
        Feed { keys: Box::leak(vec![pk].into_boxed_slice()), ..STAGING_FEED }
    }
    fn sign(sk: &SigningKey, feed: &Feed, bytes: &[u8]) -> String {
        B64.encode(sk.sign(&signed_message(feed, bytes)).to_bytes()) + "\n"
    }

    #[test]
    fn signature_checks() {
        let sk = SigningKey::from_bytes(&[7u8; 32]);
        let pk: &'static str = Box::leak(B64.encode(sk.verifying_key().to_bytes()).into_boxed_str());
        let feed = test_feed(pk);
        let sig = sign(&sk, &feed, MANIFEST.as_bytes());
        assert!(verify_manifest(&feed, MANIFEST.as_bytes(), &sig));
        // tampered manifest, other key, other channel / file / domain, malformed sig
        assert!(!verify_manifest(&feed, MANIFEST.replace("0.1.42", "0.1.43").as_bytes(), &sig));
        assert!(!verify_manifest(&STAGING_FEED, MANIFEST.as_bytes(), &sig));
        for other in [Feed { channel: "latest", ..test_feed(pk) }, Feed { manifest: "latest.yml", ..test_feed(pk) }, Feed { domain: "cipherline-update-manifest:v1", ..test_feed(pk) }] {
            assert!(!verify_manifest(&other, MANIFEST.as_bytes(), &sig));
        }
        assert!(!verify_manifest(&feed, MANIFEST.as_bytes(), "not a sig"));
        assert!(!verify_manifest(&feed, MANIFEST.as_bytes(), &sig.replace('\n', "\n\n")));
        // An Electron-domain signature (what the staging key signs for Electron) never passes for Next.
        let electron_msg = format!("cipherline-update-manifest:v1:staging:staging.yml:{}", Sha256::digest(MANIFEST.as_bytes()).iter().map(|b| format!("{b:02x}")).collect::<String>());
        let electron_sig = B64.encode(sk.sign(electron_msg.as_bytes()).to_bytes());
        assert!(!verify_manifest(&feed, MANIFEST.as_bytes(), &electron_sig));
        assert_eq!(signed_message(&STAGING_FEED, b"x"), b"cipherline-next-update-manifest:v1:staging:staging.yml:2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881".to_vec());
    }

    #[test]
    fn prod_and_staging_feeds_never_accept_each_others_manifests() {
        let sk = SigningKey::from_bytes(&[9u8; 32]);
        let pk: &'static str = Box::leak(B64.encode(sk.verifying_key().to_bytes()).into_boxed_str());
        let staging = Feed { keys: Box::leak(vec![pk].into_boxed_slice()), ..STAGING_FEED };
        let prod = Feed { keys: Box::leak(vec![pk].into_boxed_slice()), ..PROD_FEED };
        // Even signed by the same key, a staging manifest is not a production one (or back).
        let s_sig = sign(&sk, &staging, MANIFEST.as_bytes());
        let p_sig = sign(&sk, &prod, MANIFEST.as_bytes());
        assert!(verify_manifest(&staging, MANIFEST.as_bytes(), &s_sig));
        assert!(verify_manifest(&prod, MANIFEST.as_bytes(), &p_sig));
        assert!(!verify_manifest(&prod, MANIFEST.as_bytes(), &s_sig));
        assert!(!verify_manifest(&staging, MANIFEST.as_bytes(), &p_sig));
        // The pinned keys are Electron's own, per channel, and never shared.
        assert_eq!(PROD_FEED.keys, &["DLZ322UBLPSX6QMNv2kfuyAvcoazz1fqNtB3Hoa6sYw="]);
        assert_eq!(STAGING_FEED.keys, &["nvUzPHbJcJ7rT/s8i1IMddeg0oGafVPhyMS0WvMt8+c="]);
        assert_eq!((PROD_FEED.channel, PROD_FEED.manifest), ("latest", "latest.yml"));
        // CL_NEXT_CHANNEL=latest at build time picks the production feed; anything else is staging.
        let expect = if option_env!("CL_NEXT_CHANNEL") == Some("latest") { "latest.yml" } else { "staging.yml" };
        assert_eq!(PROD_BUILD, expect == "latest.yml");
        assert_eq!(FEED.manifest, expect);
    }

    #[test]
    fn saved_channel_picks_the_feed() {
        assert_eq!(feed_for(Some("latest")).manifest, "latest.yml");
        assert_eq!(feed_for(Some("staging")).manifest, "staging.yml");
        for none in [None, Some(""), Some("beta")] {
            assert_eq!(feed_for(none).manifest, FEED.manifest);
        }
    }

    #[test]
    fn manifest_parse() {
        let m = parse_manifest(MANIFEST).unwrap();
        assert_eq!((m.version.as_str(), m.url.as_str(), m.size), ("0.1.42", "cipherline-next-0.1.42-setup.exe", 10_781_499));
        assert!(parse_manifest(&MANIFEST.replace("cipherline-next-0.1.42-setup.exe\n    sha512", "../evil.exe\n    sha512")).is_none());
        assert!(parse_manifest(&MANIFEST.replace("cipherline-next-0.1.42-setup.exe\n    sha512", "https://evil/x.exe\n    sha512")).is_none());
        assert!(parse_manifest(&MANIFEST.replace("version: 0.1.42", "version: banana")).is_none());
        assert!(parse_manifest(&MANIFEST.replace("    size: 10781499\n", "")).is_none());
        assert!(parse_manifest("").is_none());
    }

    #[test]
    fn installer_rehash_refuses_any_change() {
        let good = b"the installer bytes".to_vec();
        let sha = B64.encode(Sha512::digest(&good));
        let n = good.len() as u64;
        assert!(verify_installer(&good[..], n, &sha).is_ok());
        let mut swapped = good.clone();
        swapped[0] ^= 1;
        assert!(verify_installer(&swapped[..], n, &sha).is_err(), "same size, other bytes");
        assert!(verify_installer(&good[..good.len() - 1], n, &sha).is_err(), "truncated");
        let longer = [&good[..], b"x"].concat();
        assert!(verify_installer(&longer[..], n, &sha).is_err(), "appended");
        assert!(verify_installer(&good[..], n + 1, &sha).is_err(), "manifest size differs");
        assert!(verify_installer(&b""[..], n, &sha).is_err());
    }

    #[test]
    fn installer_names_and_download_folder() {
        assert!(installer_name_ok("cipherline-next-0.1.42-setup.exe"));
        assert!(installer_name_ok("Cipherline Next_0.1.42_x64-setup.exe"));
        for bad in ["", "x.msi", "C:x.exe", "a.txt:b.exe", "../x.exe", "a/b.exe", "a\\b.exe", "x..y.exe", "x\0.exe"] {
            assert!(!installer_name_ok(bad), "{bad:?}");
        }
        assert!(parse_manifest(&MANIFEST.replace("url: cipherline-next-0.1.42-setup.exe", "url: C:evil.exe")).is_none());
        let d = download_dir(Some(r"C:\Users\a\AppData\Local")).unwrap();
        assert!(d.starts_with(r"C:\Users\a\AppData\Local") && d.to_string_lossy().ends_with(DOWNLOAD_DIR));
        for bad in [None, Some(""), Some("Local"), Some(r"C:rel"), Some(r"\\server\share")] {
            assert_eq!(download_dir(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn version_order() {
        assert!(is_newer("0.1.42", "0.1.0"));
        assert!(is_newer("0.2.0", "0.1.99"));
        assert!(is_newer("1.0.0", "1.0.0-staging.5"));
        assert!(is_newer("1.0.0-staging.10", "1.0.0-staging.9"));
        assert!(!is_newer("0.1.0", "0.1.0"));
        assert!(!is_newer("0.1.41", "0.1.42"));
        assert!(!is_newer("x", "0.1.0"));
        assert!(!is_newer("0.1", "0.0.1"));
    }

    /// The move to the phone-matched version line (tools/next-version.mjs): copies on the
    /// old 0.1.<run> line take the first 0.2.5-<run> build, and builds keep rising after it.
    #[test]
    fn phone_matched_version_line() {
        assert!(is_newer("0.2.5-86", "0.1.85"));
        assert!(is_newer("0.2.5-86", "0.1.999"));
        assert!(is_newer("0.2.5-87", "0.2.5-86"));
        assert!(is_newer("0.2.5-100", "0.2.5-99"));
        assert!(is_newer("0.2.6-90", "0.2.5-120"));
        assert!(is_newer("0.2.5-86", "0.2.5-0")); // a local build is replaced by any CI build
        assert!(!is_newer("0.1.86", "0.2.5-86"));
        assert!(!is_newer("0.2.5-86", "0.2.5-86"));
        let m = parse_manifest(&MANIFEST.replace("0.1.42", "0.2.5-86")).unwrap();
        assert_eq!((m.version.as_str(), m.url.as_str()), ("0.2.5-86", "cipherline-next-0.2.5-86-setup.exe"));
    }

    /// The running host is on the VERSION line, so it updates from the feed and reports
    /// the release version that matches the phones.
    #[test]
    fn host_version_is_on_the_release_line() {
        let base = include_str!("../VERSION").trim();
        assert!(crate_version().starts_with(&format!("{base}-")), "{} vs VERSION {base}", crate_version());
        assert!(parse_version(crate_version()).is_some());
    }

    fn crate_version() -> &'static str {
        env!("CARGO_PKG_VERSION")
    }
}
