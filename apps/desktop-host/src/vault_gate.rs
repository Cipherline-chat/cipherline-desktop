//! The gate in front of "start fresh" (`electron/vault-reset-gate.ts`).
//!
//! A factory reset destroys the device identity, so a bare renderer request must
//! never do it: it is refused while the keystore is healthy, needs a native
//! confirmation, and a declined prompt refuses further requests (without
//! prompting) for a cooldown. The shell injects the dialog and the key store.

use crate::bridge::Engine;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const DECLINE_COOLDOWN: Duration = Duration::from_millis(30_000);

pub const PROMPT_TITLE: &str = "Start fresh";
pub const PROMPT_MESSAGE: &str = "Erase all Cipherline data on this device?";
pub const PROMPT_DETAIL: &str = "This deletes this device's identity keys, settings and local message history. It cannot be undone; anything in an encrypted backup can be restored afterwards.\n\nOnly continue if you just chose \"Start fresh\".";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    Healthy,
    Declined,
    Busy,
    Failed(String),
}

#[derive(Default)]
struct State {
    in_flight: bool,
    declined_until: Option<Instant>,
}

pub struct VaultGate {
    state: Mutex<State>,
}

impl Default for VaultGate {
    fn default() -> Self {
        Self::new()
    }
}

/// Clears `in_flight` even if the dialog panics.
struct InFlight<'a>(&'a Mutex<State>);
impl Drop for InFlight<'_> {
    fn drop(&mut self) {
        if let Ok(mut s) = self.0.lock() {
            s.in_flight = false;
        }
    }
}

impl VaultGate {
    pub const fn new() -> Self {
        VaultGate { state: Mutex::new(State { in_flight: false, declined_until: None }) }
    }

    /// `confirm` returns `None` when no prompt could be shown (another one is open). The engine
    /// lock is NOT held while the dialog is up.
    pub fn factory_reset(
        &self,
        engine: &Mutex<Engine>,
        now: impl Fn() -> Instant,
        confirm: impl FnOnce() -> Option<bool>,
        persist: impl FnOnce(&Path, &[u8; 32]) -> Result<(), String>,
    ) -> Result<(), Refusal> {
        let poisoned = || Refusal::Failed("engine poisoned".into());
        if !engine.lock().map_err(|_| poisoned())?.needs_recovery() {
            return Err(Refusal::Healthy);
        }
        let guard = {
            let mut s = self.state.lock().map_err(|_| poisoned())?;
            if s.in_flight {
                return Err(Refusal::Busy);
            }
            if s.declined_until.is_some_and(|t| now() < t) {
                return Err(Refusal::Declined);
            }
            s.in_flight = true;
            InFlight(&self.state)
        };
        let answer = confirm();
        drop(guard);
        match answer {
            None => return Err(Refusal::Busy),
            Some(false) => {
                self.state.lock().map_err(|_| poisoned())?.declined_until = Some(now() + DECLINE_COOLDOWN);
                return Err(Refusal::Declined);
            }
            Some(true) => {}
        }
        let mut e = engine.lock().map_err(|_| poisoned())?;
        // Re-check: the state may have changed while the dialog was open.
        if !e.needs_recovery() {
            return Err(Refusal::Healthy);
        }
        e.factory_reset(persist).map_err(Refusal::Failed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::channels::ChannelReplay;
    use crate::e2ee::ReplaySet;
    use crate::files::FsState;
    use crate::kv_crypto::{KeyStatus, KvCrypto};
    use crate::vault::Vault;
    use base64::engine::general_purpose::STANDARD as B64;
    use base64::Engine as _;
    use std::cell::Cell;
    use std::path::PathBuf;
    use zeroize::Zeroizing;

    const OLD: [u8; 32] = [9; 32];

    fn profile(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cl-gate-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// An engine over a vault holding `identity_priv` under `OLD`; `locked` = the key could not be opened.
    fn engine(name: &str, locked: bool, corrupt: bool) -> Mutex<Engine> {
        let profile = profile(name);
        let path = profile.join("secure-store.json");
        Vault::open(Some(path.clone()), Some(OLD)).unwrap().set("identity_priv", "old-identity").unwrap();
        let key = (!locked).then_some(OLD);
        let vault = Vault::open(Some(path), key).unwrap();
        Mutex::new(Engine {
            channel_replay: ChannelReplay::load(&vault),
            replay: ReplaySet::load(&vault),
            vault,
            kv: crate::bridge::shared_kv(KvCrypto::new(key, if locked { KeyStatus::Locked } else { KeyStatus::Ok })),
            fs: crate::bridge::shared_fs(FsState::new(profile.clone(), None)),
            profile,
            corruption_backup: corrupt.then(|| "secure-store.corrupt-1.json".to_owned()),
            device_name: "TEST-PC".into(),
            app_version: "1.0.0".into(),
            now: || 0,
            master: key.map(Zeroizing::new),
            link: None,
            apps: Default::default(),
        })
    }

    fn file(e: &Mutex<Engine>) -> Vec<u8> {
        std::fs::read(e.lock().unwrap().profile.join("secure-store.json")).unwrap()
    }

    fn never_persist(_: &Path, _: &[u8; 32]) -> Result<(), String> {
        panic!("the key must not be replaced")
    }

    #[test]
    fn healthy_is_refused_without_a_dialog() {
        let (g, e) = (VaultGate::new(), engine("healthy", false, false));
        let before = file(&e);
        let r = g.factory_reset(&e, Instant::now, || panic!("no dialog while healthy"), never_persist);
        assert_eq!(r, Err(Refusal::Healthy));
        assert_eq!(file(&e), before);
        assert!(e.lock().unwrap().factory_reset(never_persist).is_err(), "the engine refuses on its own too");
        assert_eq!(file(&e), before);
    }

    #[test]
    fn locked_or_corrupt_plus_confirm_wipes_and_rekeys() {
        for (name, locked, corrupt) in [("locked", true, false), ("corrupt", false, true)] {
            let (g, e) = (VaultGate::new(), engine(name, locked, corrupt));
            let stored = Cell::new(None);
            let r = g.factory_reset(&e, Instant::now, || Some(true), |_, k| {
                stored.set(Some(*k));
                Ok(())
            });
            assert_eq!(r, Ok(()), "{name}");
            let new = stored.get().expect("new key persisted");
            assert_ne!(new, OLD);
            let e = e.lock().unwrap();
            assert!(!e.needs_recovery(), "{name}: the boot gate passes after reload");
            assert_eq!(e.vault.get("identity_priv"), None, "{name}");
            assert_eq!(e.reveal_recovery_key(), Some(B64.encode(new)));
            // Durable: reopened with the new key there is only the canary.
            let v = Vault::open(Some(e.profile.join("secure-store.json")), Some(new)).unwrap();
            assert_eq!((v.sealed_count(), v.opened_count(), v.get("identity_priv")), (1, 1, None), "{name}");
            assert!(!e.profile.join("secure-store.json.resetting").exists());
        }
    }

    #[test]
    fn reset_then_adopting_another_key_is_impossible() {
        let (g, e) = (VaultGate::new(), engine("chain", true, false));
        g.factory_reset(&e, Instant::now, || Some(true), |_, _| Ok(())).unwrap();
        let mut e = e.lock().unwrap();
        let attacker = B64.encode([0xAA; 32]);
        // The reset left a healthy keystore, which recovery never touches.
        assert_eq!(e.recover_with_key(&attacker).unwrap_err(), "healthy");
        // Even if it counted as unusable again, the key has to open what is there.
        e.corruption_backup = Some("secure-store.corrupt-2.json".into());
        assert_eq!(e.recover_with_key(&attacker).unwrap_err(), "wrong-key");
        // Even with the canary gone, an empty vault proves nothing.
        std::fs::remove_file(e.profile.join("secure-store.json")).unwrap();
        assert_eq!(e.recover_with_key(&attacker).unwrap_err(), "wrong-key");
    }

    #[test]
    fn declined_starts_a_cooldown_that_refuses_without_prompting() {
        let (g, e) = (VaultGate::new(), engine("decline", true, false));
        let before = file(&e);
        let t0 = Instant::now();
        assert_eq!(g.factory_reset(&e, || t0, || Some(false), never_persist), Err(Refusal::Declined));
        let late = t0 + DECLINE_COOLDOWN - Duration::from_millis(1);
        assert_eq!(g.factory_reset(&e, || late, || panic!("silenced"), never_persist), Err(Refusal::Declined));
        assert_eq!(file(&e), before);
        let after = t0 + DECLINE_COOLDOWN;
        assert_eq!(g.factory_reset(&e, || after, || Some(true), |_, _| Ok(())), Ok(()));
    }

    #[test]
    fn busy_prompt_and_reentry_are_refused_without_a_cooldown() {
        let (g, e) = (VaultGate::new(), engine("busy", true, false));
        assert_eq!(g.factory_reset(&e, Instant::now, || None, never_persist), Err(Refusal::Busy));
        let r = g.factory_reset(&e, Instant::now, || {
            assert_eq!(g.factory_reset(&e, Instant::now, || panic!("second dialog"), never_persist), Err(Refusal::Busy));
            Some(true)
        }, |_, _| Ok(()));
        assert_eq!(r, Ok(()));
    }

    #[test]
    fn state_is_rechecked_after_the_dialog() {
        let (g, e) = (VaultGate::new(), engine("recheck", false, true));
        let before = file(&e);
        let r = g.factory_reset(&e, Instant::now, || {
            e.lock().unwrap().corruption_backup = None; // recovered while the prompt was open
            Some(true)
        }, never_persist);
        assert_eq!(r, Err(Refusal::Healthy));
        assert_eq!(file(&e), before);
    }

    #[test]
    fn nothing_is_destroyed_when_the_new_key_cannot_be_stored() {
        let (g, e) = (VaultGate::new(), engine("nostore", true, false));
        let before = file(&e);
        let r = g.factory_reset(&e, Instant::now, || Some(true), |_, _| Err("no OS keystore".into()));
        assert_eq!(r, Err(Refusal::Failed("no OS keystore".into())));
        assert_eq!(file(&e), before);
        assert!(e.lock().unwrap().needs_recovery());
    }

    #[test]
    fn recovery_clears_the_corrupt_state() {
        let e = engine("recover", false, true);
        let mut e = e.lock().unwrap();
        e.recover_with_key(&B64.encode(OLD)).unwrap();
        assert!(!e.needs_recovery());
    }
}
