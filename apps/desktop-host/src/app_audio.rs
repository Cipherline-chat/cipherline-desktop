//! Per-application share audio (`listAudioApps` / `startAppAudioCapture`), the platform-neutral half.
//!
//! The page never names a process: the host lists the apps that are playing audio right now and issues an
//! opaque, unguessable HANDLE per app (the root of its process tree); the page sends the handle back and
//! only a handle the host issued, still fresh and for a process that is still the same program, starts a
//! capture. This mirrors electron/app-audio.ts (handles, TTL, cap) with Windows' own source of the list
//! (audio sessions in `share.rs`). Names are display-only and never logged.

use std::collections::HashMap;

/// A handle that has not started a capture is good this long after it was last listed.
pub const HANDLE_TTL_MS: f64 = 10.0 * 60_000.0;
/// Applications listed at most (electron/app-audio.ts MAX_APPS).
pub const MAX_APPS: usize = 50;
/// Handles held at most.
pub const MAX_HANDLES: usize = 64;

/// pid → (parent pid, lower-cased exe file name): a process snapshot.
pub type ProcTable = HashMap<u32, (u32, String)>;

/// Walks up through parents running the SAME executable (an app's main process, not the launcher or the
/// shell that started it). Bounded; a parent cycle or a missing parent stops the walk.
pub fn tree_root(table: &ProcTable, pid: u32) -> u32 {
    let mut cur = pid;
    for _ in 0..16 {
        let Some((parent, exe)) = table.get(&cur) else { break };
        match table.get(parent) {
            Some((_, pexe)) if pexe == exe && *parent != cur => cur = *parent,
            _ => break,
        }
    }
    cur
}

/// The roots of `pids` (processes with an active render session), first-seen order, de-duplicated, without
/// pid 0 (the System idle/"system sounds" session) and without anything `excluded` says is ours.
pub fn dedupe_roots(table: &ProcTable, pids: &[u32], excluded: &dyn Fn(u32) -> bool) -> Vec<u32> {
    let mut out: Vec<u32> = Vec::new();
    for &p in pids {
        if p == 0 {
            continue;
        }
        let r = tree_root(table, p);
        if r == 0 || excluded(r) || excluded(p) || out.contains(&r) {
            continue;
        }
        out.push(r);
        if out.len() >= MAX_APPS {
            break;
        }
    }
    out
}

/// Strips control characters and bounds the length (capture-consent.ts `sanitizeLabel`).
pub fn sanitize_label(s: &str, max: usize) -> String {
    let t: String = s.chars().filter(|c| !c.is_control()).collect();
    let t = t.trim();
    t.chars().take(max).collect()
}

/// The name shown in the picker: the exe's version-info description when it has one, else a window title,
/// else the file name without `.exe`.
pub fn friendly_name(description: Option<&str>, window_title: Option<&str>, exe_file: &str) -> String {
    let stem = exe_file.rsplit(['\\', '/']).next().unwrap_or(exe_file);
    let stem = stem.strip_suffix(".exe").or_else(|| stem.strip_suffix(".EXE")).unwrap_or(stem);
    for c in [description, window_title].into_iter().flatten() {
        let c = sanitize_label(c, 60);
        if !c.is_empty() {
            return c;
        }
    }
    let s = sanitize_label(stem, 60);
    if s.is_empty() { "Application".into() } else { s }
}

struct Entry {
    handle: String,
    pid: u32,
    exe: String,
    expires_at: f64,
}

/// Handles the host has issued. The same app keeps one handle across lists (a picker that re-lists must not
/// invalidate the pick). Nothing here reads a pid from the page.
#[derive(Default)]
pub struct AppHandles {
    entries: Vec<Entry>,
}

impl AppHandles {
    pub const fn new() -> Self {
        AppHandles { entries: Vec::new() }
    }

    fn sweep(&mut self, now: f64) {
        self.entries.retain(|e| now <= e.expires_at);
    }

    /// The handle for `pid` (running `exe`), issued now or refreshed. `None` only if the table is full of
    /// fresher handles (cannot happen below MAX_APPS listed at a time).
    pub fn issue(&mut self, pid: u32, exe: &str, now: f64, new_token: &mut dyn FnMut() -> String) -> String {
        self.sweep(now);
        if let Some(e) = self.entries.iter_mut().find(|e| e.pid == pid && e.exe == exe) {
            e.expires_at = now + HANDLE_TTL_MS;
            return e.handle.clone();
        }
        while self.entries.len() >= MAX_HANDLES {
            self.entries.remove(0); // the oldest goes first
        }
        let handle = format!("aa_{}", new_token());
        self.entries.push(Entry { handle: handle.clone(), pid, exe: exe.to_owned(), expires_at: now + HANDLE_TTL_MS });
        handle
    }

    /// The process a handle the host issued names: `(pid, exe)`. Anything else — a pid, a name, an expired or
    /// foreign string — resolves to nothing.
    pub fn resolve(&mut self, handle: &str, now: f64) -> Option<(u32, String)> {
        self.sweep(now);
        self.entries.iter().find(|e| e.handle == handle).map(|e| (e.pid, e.exe.clone()))
    }

    /// The page went away: forget every handle.
    pub fn clear(&mut self) {
        self.entries.clear();
    }
    pub fn len(&self) -> usize {
        self.entries.len()
    }
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

// ── Which process plays a shared WINDOW's sound (automatic, no chooser) ────────────────────────────────

/// `pid` is `root` or a descendant of it (any executable): INCLUDE-tree loopback of `root` already hears it.
pub fn in_tree(table: &ProcTable, pid: u32, root: u32) -> bool {
    let mut cur = pid;
    for _ in 0..32 {
        if cur == root {
            return true;
        }
        match table.get(&cur) {
            Some((parent, _)) if *parent != cur && *parent != 0 => cur = *parent,
            _ => return false,
        }
    }
    false
}

/// The "same installed app" key of an exe path: its folder, or for a Store app the package's own folder under
/// `WindowsApps` (helpers live in sub-folders of it). None for anything under the Windows folder (svchost, audiodg,
/// rundll32 and friends share one folder and are never "the same app"), for a bare drive or Program Files root, and
/// for a path we cannot read. Lower-cased, `\`-separated.
pub fn install_key(path: &str, system_root: &str) -> Option<String> {
    let p = path.replace('/', "\\").to_lowercase();
    let sys = system_root.replace('/', "\\").trim_end_matches('\\').to_lowercase();
    if p.is_empty() || (!sys.is_empty() && (p == sys || p.starts_with(&format!("{sys}\\")))) {
        return None;
    }
    if let Some(i) = p.find("\\windowsapps\\") {
        let rest = &p[i + "\\windowsapps\\".len()..];
        let pkg = rest.split('\\').next().filter(|c| !c.is_empty() && rest.len() > c.len())?;
        return Some(format!("{}\\windowsapps\\{pkg}", &p[..i]));
    }
    let dir = p.rsplit_once('\\')?.0;
    let parts: Vec<&str> = dir.split('\\').filter(|c| !c.is_empty()).collect();
    // "c:" or "c:\program files" / "c:\program files (x86)" alone are shared by everything
    if parts.len() < 2 || (parts.len() == 2 && parts[1].starts_with("program files")) {
        return None;
    }
    Some(dir.to_owned())
}

/// A shared window's tree is silent but the same app is playing from a process outside it (a Store app's helper,
/// a game's separate audio process started by its launcher): that process's root, to capture INSTEAD. None = keep
/// the window's own tree, which is right whenever anything in it is playing, and the only safe answer when nothing
/// related is: another app's sound never goes into a window share by guesswork.
pub fn related_audio_root(
    table: &ProcTable,
    window_root: u32,
    active: &[u32],
    excluded: &dyn Fn(u32) -> bool,
    key_of: &dyn Fn(u32) -> Option<String>,
) -> Option<u32> {
    if active.iter().any(|&p| p != 0 && in_tree(table, p, window_root)) {
        return None;
    }
    let want = key_of(window_root)?;
    dedupe_roots(table, active, excluded).into_iter().find(|&r| r != window_root && !in_tree(table, window_root, r) && key_of(r).as_deref() == Some(want.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table() -> ProcTable {
        let mut t = ProcTable::new();
        t.insert(1, (0, "explorer.exe".into()));
        t.insert(10, (1, "chrome.exe".into())); // main
        t.insert(11, (10, "chrome.exe".into())); // renderer child (the audio service)
        t.insert(12, (11, "chrome.exe".into()));
        t.insert(20, (1, "spotify.exe".into()));
        t.insert(30, (1, "cipherline.exe".into()));
        t.insert(31, (30, "msedgewebview2.exe".into()));
        t
    }

    #[test]
    fn roots_walk_through_same_exe_parents_only() {
        let t = table();
        assert_eq!(tree_root(&t, 12), 10);
        assert_eq!(tree_root(&t, 10), 10); // parent is explorer: different exe, stop
        assert_eq!(tree_root(&t, 20), 20);
        assert_eq!(tree_root(&t, 999), 999); // unknown pid is its own root
    }

    #[test]
    fn a_parent_cycle_ends() {
        let mut t = ProcTable::new();
        t.insert(5, (6, "a.exe".into()));
        t.insert(6, (5, "a.exe".into()));
        let r = tree_root(&t, 5);
        assert!(r == 5 || r == 6);
    }

    #[test]
    fn dedupe_by_tree_root_skips_system_and_ours() {
        let t = table();
        let own = |p: u32| p == 30 || p == 31;
        // chrome has two audio sessions (11 and 12), plus spotify, the system sounds (0), us (31), a dead pid
        let roots = dedupe_roots(&t, &[11, 12, 0, 20, 31, 10, 777], &own);
        assert_eq!(roots, vec![10, 20, 777]);
    }

    #[test]
    fn dedupe_is_capped() {
        let t = ProcTable::new();
        let pids: Vec<u32> = (1..200).collect();
        assert_eq!(dedupe_roots(&t, &pids, &|_| false).len(), MAX_APPS);
    }

    #[test]
    fn names_prefer_description_then_title_then_exe_and_are_clean() {
        assert_eq!(friendly_name(Some("Spotify"), Some("Song - Artist"), "C:\\x\\spotify.exe"), "Spotify");
        assert_eq!(friendly_name(Some("  "), Some("Song - Artist"), "spotify.exe"), "Song - Artist");
        assert_eq!(friendly_name(None, None, "C:\\x\\spotify.exe"), "spotify");
        assert_eq!(friendly_name(Some("Evil\u{7}\nName"), None, "a.exe"), "EvilName");
        assert_eq!(friendly_name(None, Some(&"x".repeat(500)), "a.exe").chars().count(), 60);
        assert_eq!(friendly_name(None, None, ""), "Application");
    }

    #[test]
    fn handles_are_opaque_stable_expiring_and_the_only_way_in() {
        let mut h = AppHandles::default();
        let mut n = 0;
        let mut tok = || { n += 1; format!("tok{n}") };
        let a = h.issue(10, "chrome.exe", 0.0, &mut tok);
        let a2 = h.issue(10, "chrome.exe", 1000.0, &mut tok);
        assert_eq!(a, a2, "the same app keeps its handle across lists");
        let b = h.issue(20, "spotify.exe", 0.0, &mut tok);
        assert_ne!(a, b);
        assert_eq!(h.resolve(&a, 5.0), Some((10, "chrome.exe".into())));
        // a pid, a name, or a made-up handle is nothing
        for bad in ["10", "chrome.exe", "aa_tok999", "", "aa_"] {
            assert_eq!(h.resolve(bad, 5.0), None, "{bad}");
        }
        // the same pid under another exe (pid reuse) is a different entry with a different handle
        let c = h.issue(10, "evil.exe", 10.0, &mut tok);
        assert_ne!(a, c);
        // expiry
        assert!(h.resolve(&b, HANDLE_TTL_MS + 1.0).is_none());
        assert!(h.resolve(&a, HANDLE_TTL_MS + 1.0).is_some(), "refreshed at t=1000");
        h.clear();
        assert!(h.is_empty());
    }

    #[test]
    fn the_table_is_bounded_oldest_first() {
        let mut h = AppHandles::default();
        let mut n = 0;
        let mut tok = || { n += 1; format!("t{n}") };
        let first = h.issue(1, "a.exe", 0.0, &mut tok);
        for p in 2..(MAX_HANDLES as u32 + 10) {
            h.issue(p, "a.exe", 0.0, &mut tok);
        }
        assert_eq!(h.len(), MAX_HANDLES);
        assert!(h.resolve(&first, 1.0).is_none());
    }
    #[test]
    fn install_keys() {
        let sys = "C:\\Windows";
        assert_eq!(install_key("C:\\Games\\Foo\\bin\\foo.exe", sys).as_deref(), Some("c:\\games\\foo\\bin"));
        assert_eq!(install_key("C:\\Program Files\\WindowsApps\\Pkg_1.0_x64__abc\\app\\x.exe", sys).as_deref(), Some("c:\\program files\\windowsapps\\pkg_1.0_x64__abc"));
        assert_eq!(install_key("C:\\Program Files\\WindowsApps\\Pkg_1.0_x64__abc\\helper\\audio.exe", sys), install_key("C:\\Program Files\\WindowsApps\\Pkg_1.0_x64__abc\\x.exe", sys));
        assert_eq!(install_key("C:\\Windows\\System32\\svchost.exe", sys), None);
        assert_eq!(install_key("c:/windows/explorer.exe", sys), None);
        assert_eq!(install_key("C:\\foo.exe", sys), None);
        assert_eq!(install_key("C:\\Program Files\\foo.exe", sys), None);
        assert_eq!(install_key("C:\\Program Files (x86)\\foo.exe", sys), None);
        assert_eq!(install_key("", sys), None);
        assert_eq!(install_key("C:\\Program Files\\WindowsApps\\", sys), None);
    }

    fn game_table() -> ProcTable {
        let mut t = table();
        t.insert(40, (1, "launcher.exe".into()));
        t.insert(41, (40, "game.exe".into())); // the window
        t.insert(42, (40, "gameaudio.exe".into())); // a sibling that plays the sound
        t.insert(43, (41, "crashpad.exe".into())); // a child of the window's process
        t.insert(50, (1, "other.exe".into()));
        t
    }
    fn game_keys(p: u32) -> Option<String> {
        match p {
            40..=43 => Some("c:\\games\\foo".into()),
            50 => Some("c:\\games\\other".into()),
            20 => Some("c:\\users\\u\\appdata\\roaming\\spotify".into()),
            _ => None,
        }
    }

    #[test]
    fn a_window_that_plays_itself_keeps_its_own_tree() {
        let t = game_table();
        assert_eq!(related_audio_root(&t, 41, &[41, 42], &|_| false, &game_keys), None);
        // a descendant of any exe counts: INCLUDE-tree loopback hears it
        assert_eq!(related_audio_root(&t, 41, &[43, 42], &|_| false, &game_keys), None);
    }

    #[test]
    fn a_silent_window_takes_the_same_installs_player() {
        let t = game_table();
        assert_eq!(related_audio_root(&t, 41, &[20, 50, 42], &|_| false, &game_keys), Some(42));
    }

    #[test]
    fn never_another_apps_sound_and_never_ours() {
        let t = game_table();
        // only unrelated apps playing: keep the (silent) window, never Spotify
        assert_eq!(related_audio_root(&t, 41, &[20, 50], &|_| false, &game_keys), None);
        // the related player is ours: refused
        assert_eq!(related_audio_root(&t, 41, &[42], &|p| p == 42, &game_keys), None);
        // the window's install has no key (system folder): nothing is related
        assert_eq!(related_audio_root(&t, 41, &[42], &|_| false, &|_| None), None);
        // an ANCESTOR (the launcher) is not taken: its tree would include every other game it started
        assert_eq!(related_audio_root(&t, 41, &[40], &|_| false, &game_keys), None);
        // nothing playing at all
        assert_eq!(related_audio_root(&t, 41, &[], &|_| false, &game_keys), None);
    }

    #[test]
    fn in_tree_walks_any_exe_and_ends() {
        let t = game_table();
        assert!(in_tree(&t, 43, 41));
        assert!(in_tree(&t, 43, 40));
        assert!(!in_tree(&t, 42, 41));
        assert!(!in_tree(&t, 999, 41));
        let mut c = ProcTable::new();
        c.insert(5, (6, "a.exe".into()));
        c.insert(6, (5, "a.exe".into()));
        assert!(!in_tree(&c, 5, 7));
    }
}
