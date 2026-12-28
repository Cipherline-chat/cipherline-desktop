//! Frame bookkeeping (Electron's `electron/miniapps/host.ts` + `monitor.ts`): which app frames are open, which bundle
//! each holds (pinned in the cache so it is never evicted), the 4-frame cap, the CPU/memory monitor, the kill switch and
//! the process-isolation check (M2). Next has one renderer (the "main" window), so a frame belongs to it; the platform
//! facts (process ids, metrics, telling the renderer) come in through [`HostEnv`], so this runs in tests with fakes.
use super::errors::{err, HostResult, NOT_CACHED, REVOKED, TOO_MANY_FRAMES};
use super::frame;
use super::release::{host_for_bundle, Release};
use std::collections::{HashMap, HashSet};

pub const MAX_FRAMES: usize = 4;
pub const MEMORY_WARN_BYTES: u64 = 1536 * 1024 * 1024;
pub const MEMORY_LIMIT_BYTES: u64 = 4 * 1024 * 1024 * 1024;
pub const CPU_VISIBLE_PCT: f64 = 90.0;
pub const CPU_VISIBLE_MS: i64 = 20_000;
pub const CPU_HIDDEN_PCT: f64 = 10.0;
pub const CPU_HIDDEN_MS: i64 = 60_000;
pub const HIDDEN_UNLOAD_MS: i64 = 60_000;

/// Why a frame was stopped (the renderer maps these, `src/miniapps/host.ts stopReason`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopReason {
    Memory,
    Cpu,
    HiddenUnload,
    LeftPage,
    Revoked,
    Isolation,
    /// Closes nothing: the member is told and chooses.
    Busy,
}
impl StopReason {
    pub fn as_str(self) -> &'static str {
        match self {
            StopReason::Memory => "memory",
            StopReason::Cpu => "cpu",
            StopReason::HiddenUnload => "hidden_unload",
            StopReason::LeftPage => "left_page",
            StopReason::Revoked => "revoked",
            StopReason::Isolation => "isolation",
            StopReason::Busy => "busy",
        }
    }
}

pub trait HostEnv {
    /// OS process id of the app frame for `host` (bundle host name), if it has loaded.
    fn frame_process_id(&self, host: &str) -> Option<u32>;
    /// OS process id of the renderer's own (top) frame.
    fn renderer_process_id(&self) -> Option<u32>;
    /// CPU % (of one core) and working-set bytes of a process.
    fn process_metrics(&mut self, pid: u32) -> Option<(f64, u64)>;
    fn now(&self) -> i64;
}

#[derive(Default)]
struct Track {
    over_since: Option<i64>,
    over_visible: bool,
    hidden_since: Option<i64>,
    warned: bool,
}

fn warn_once(t: &mut Track) -> Option<StopReason> {
    (!std::mem::replace(&mut t.warned, true)).then_some(StopReason::Busy)
}

/// Electron's `FrameMonitor.sample`, the same state machine.
fn sample(t: &mut Track, cpu: f64, mem: u64, visible: bool, now: i64) -> Option<StopReason> {
    if mem > MEMORY_LIMIT_BYTES {
        return Some(StopReason::Memory);
    }
    if visible {
        t.hidden_since = None;
    } else if t.hidden_since.is_none() {
        t.hidden_since = Some(now);
    }
    if t.hidden_since.is_some_and(|h| now - h >= HIDDEN_UNLOAD_MS) {
        return Some(StopReason::HiddenUnload);
    }
    let (limit, span) = if visible { (CPU_VISIBLE_PCT, CPU_VISIBLE_MS) } else { (CPU_HIDDEN_PCT, CPU_HIDDEN_MS) };
    if cpu > limit {
        if t.over_since.is_none() || t.over_visible != visible {
            t.over_since = Some(now);
            t.over_visible = visible;
        }
        if t.over_since.is_some_and(|s| now - s >= span) {
            return if visible { warn_once(t) } else { Some(StopReason::Cpu) };
        }
    } else {
        t.over_since = None;
    }
    if mem > MEMORY_WARN_BYTES { warn_once(t) } else { None }
}

struct FrameEntry {
    host: String,
    bundle_hash: String,
    release_id: String,
    visible: bool,
    track: Track,
}

#[derive(Default)]
pub struct Frames {
    frames: HashMap<String, FrameEntry>,
    by_host: HashMap<String, (Release, u32)>,
    revoked: HashSet<String>,
}

#[derive(Debug)]
/// What `open` hands back to the renderer (Electron's `{ frameId, url, host }`).
pub struct Opened {
    pub frame_id: String,
    pub url: String,
    pub host: String,
}

impl Frames {
    pub fn lookup_host(&self, host: &str) -> Option<&Release> {
        self.by_host.get(host).map(|(r, _)| r)
    }
    pub fn revoked(&self) -> &HashSet<String> {
        &self.revoked
    }
    /// The release of an open frame, unless it was revoked (what an ability asks before it does anything).
    pub fn open_release(&self, release_id: &str) -> Option<Release> {
        if self.revoked.contains(release_id) {
            return None;
        }
        self.by_host.values().find(|(r, _)| r.release_id == release_id).map(|(r, _)| r.clone())
    }
    pub fn load_revoked(&mut self, ids: impl IntoIterator<Item = String>) {
        self.revoked.extend(ids);
    }
    pub fn count(&self) -> usize {
        self.frames.len()
    }
    pub fn ids(&self) -> Vec<String> {
        self.frames.keys().cloned().collect()
    }
    pub fn has_room(&self) -> HostResult<()> {
        if self.frames.len() >= MAX_FRAMES {
            return Err(err(TOO_MANY_FRAMES, "Close an app to open another"));
        }
        Ok(())
    }

    /// Opens a frame slot for a release the cache just opened (`rec` None = not cached). The caller pins the bundle.
    pub fn open(&mut self, rec: Option<Release>, frame_id: String, now_visible: bool) -> HostResult<Opened> {
        self.has_room()?;
        let rec = rec.ok_or_else(|| err(NOT_CACHED, "bundle is not in the cache"))?;
        if self.revoked.contains(&rec.release_id) {
            return Err(err(REVOKED, "release revoked"));
        }
        let host = host_for_bundle(&rec.bundle_hash);
        let url = frame::entry_url(&host, &rec.entry);
        self.frames.insert(
            frame_id.clone(),
            FrameEntry { host: host.clone(), bundle_hash: rec.bundle_hash.clone(), release_id: rec.release_id.clone(), visible: now_visible, track: Track { over_visible: true, ..Default::default() } },
        );
        match self.by_host.get_mut(&host) {
            Some((_, refs)) => *refs += 1,
            None => {
                self.by_host.insert(host.clone(), (rec, 1));
            }
        }
        Ok(Opened { frame_id, url, host })
    }

    /// Closes a frame; returns the bundle hash to unpin.
    pub fn close(&mut self, frame_id: &str) -> Option<String> {
        let f = self.frames.remove(frame_id)?;
        if let Some((_, refs)) = self.by_host.get_mut(&f.host) {
            *refs -= 1;
            if *refs == 0 {
                self.by_host.remove(&f.host);
            }
        }
        Some(f.bundle_hash)
    }

    pub fn set_visible(&mut self, frame_id: &str, visible: bool) {
        if let Some(f) = self.frames.get_mut(frame_id) {
            f.visible = visible;
        }
    }
    pub fn owns(&self, frame_id: &str) -> bool {
        self.frames.contains_key(frame_id)
    }
    pub fn frames_for_host(&self, host: &str) -> Vec<String> {
        self.frames.iter().filter(|(_, f)| f.host == host).map(|(id, _)| id.clone()).collect()
    }

    /// Kill switch (M11 host half): refuse the release from now on; returns the frames to stop.
    pub fn revoke(&mut self, release_id: &str) -> Vec<String> {
        self.revoked.insert(release_id.to_owned());
        self.frames.iter().filter(|(_, f)| f.release_id == release_id).map(|(id, _)| id.clone()).collect()
    }

    /// One monitor pass (every few seconds): frames to stop and why. M2: a frame in the renderer's own process is
    /// stopped at once (fail closed).
    pub fn tick(&mut self, env: &mut dyn HostEnv) -> Vec<(String, StopReason)> {
        let now = env.now();
        let rpid = env.renderer_process_id();
        let mut out = Vec::new();
        let ids: Vec<String> = self.frames.keys().cloned().collect();
        for id in ids {
            let host = self.frames[&id].host.clone();
            let Some(pid) = env.frame_process_id(&host) else { continue };
            if rpid == Some(pid) {
                out.push((id, StopReason::Isolation));
                continue;
            }
            let Some((cpu, mem)) = env.process_metrics(pid) else { continue };
            let f = self.frames.get_mut(&id).expect("listed");
            if let Some(why) = sample(&mut f.track, cpu, mem, f.visible, now) {
                out.push((id, why));
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::miniapps::release::tests::{key, pk, signed};
    use crate::miniapps::release::{verify_record, VerifyOptions};

    fn rel() -> Release {
        let keys = pk(1);
        verify_record(&signed(&key(1), &[]).0, &VerifyOptions { pubkeys: &keys, revoked: None, ..Default::default() }).unwrap()
    }
    struct Env {
        now: i64,
        frame_pid: Option<u32>,
        renderer_pid: Option<u32>,
        cpu: f64,
        mem: u64,
    }
    impl HostEnv for Env {
        fn frame_process_id(&self, _h: &str) -> Option<u32> {
            self.frame_pid
        }
        fn renderer_process_id(&self) -> Option<u32> {
            self.renderer_pid
        }
        fn process_metrics(&mut self, _p: u32) -> Option<(f64, u64)> {
            Some((self.cpu, self.mem))
        }
        fn now(&self) -> i64 {
            self.now
        }
    }

    #[test]
    fn cap_url_and_refcounts() {
        let mut f = Frames::default();
        let r = rel();
        let o = f.open(Some(r.clone()), "a".into(), true).unwrap();
        assert_eq!(o.url, format!("http://clapp.localhost/{}/index.html", &r.bundle_hash[..32]));
        for id in ["b", "c", "d"] {
            f.open(Some(r.clone()), id.into(), true).unwrap();
        }
        assert_eq!(f.open(Some(r.clone()), "e".into(), true).unwrap_err().code, TOO_MANY_FRAMES);
        assert!(f.lookup_host(&o.host).is_some());
        for id in ["a", "b", "c"] {
            assert_eq!(f.close(id).as_deref(), Some(r.bundle_hash.as_str()));
        }
        assert!(f.lookup_host(&o.host).is_some(), "still one frame on it");
        f.close("d");
        assert!(f.lookup_host(&o.host).is_none(), "the scheme serves nothing once the last frame closes");
        assert_eq!(f.open(None, "x".into(), true).unwrap_err().code, NOT_CACHED);
    }

    #[test]
    fn kill_switch_stops_and_refuses() {
        let mut f = Frames::default();
        let r = rel();
        f.open(Some(r.clone()), "a".into(), true).unwrap();
        assert_eq!(f.revoke(&r.release_id), vec!["a".to_string()]);
        f.close("a");
        assert_eq!(f.open(Some(r), "b".into(), true).unwrap_err().code, REVOKED);
    }

    #[test]
    fn monitor_rules_match_electron() {
        let mut f = Frames::default();
        f.open(Some(rel()), "a".into(), true).unwrap();
        let mut e = Env { now: 0, frame_pid: Some(5), renderer_pid: Some(4), cpu: 95.0, mem: 1 };
        for t in (0..20_000).step_by(5000) {
            e.now = t;
            assert!(f.tick(&mut e).is_empty(), "{t}");
        }
        e.now = 20_000;
        // visible: a warning, once; nothing closes
        assert_eq!(f.tick(&mut e), vec![("a".to_string(), StopReason::Busy)]);
        e.now = 90_000;
        assert!(f.tick(&mut e).is_empty());
        // memory, isolation
        let mut f = Frames::default();
        f.open(Some(rel()), "m".into(), true).unwrap();
        e.mem = MEMORY_LIMIT_BYTES + 1;
        assert_eq!(f.tick(&mut e)[0].1, StopReason::Memory);
        e.frame_pid = Some(4);
        assert_eq!(f.tick(&mut e)[0].1, StopReason::Isolation);
        // hidden for 60 s
        let mut f = Frames::default();
        f.open(Some(rel()), "h".into(), true).unwrap();
        f.set_visible("h", false);
        let mut e = Env { now: 0, frame_pid: Some(5), renderer_pid: Some(4), cpu: 0.0, mem: 1 };
        assert!(f.tick(&mut e).is_empty());
        e.now = 60_000;
        assert_eq!(f.tick(&mut e)[0].1, StopReason::HiddenUnload);
        // not loaded yet: nothing
        let mut f = Frames::default();
        f.open(Some(rel()), "n".into(), true).unwrap();
        let mut e = Env { now: 0, frame_pid: None, renderer_pid: Some(4), cpu: 100.0, mem: u64::MAX };
        assert!(f.tick(&mut e).is_empty());
    }
}
