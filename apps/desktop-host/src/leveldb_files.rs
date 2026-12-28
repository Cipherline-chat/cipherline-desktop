//! Reads the files of a LevelDB folder, the format Chromium keeps IndexedDB in, to answer one question BEFORE WebView2
//! opens it: would it open? Port of Electron's `electron/leveldb-files.ts`; the reasons for every rule are there.
//!
//! WHY: Chromium opens IndexedDB with "paranoid" checks. One checksum that does not match in the index (MANIFEST-*),
//! the log (*.log), the pointer (CURRENT) or a table (*.ldb) makes it delete the whole store, message files included,
//! and hand the page an empty one. So the check has to happen first, and what can be put right from a safe copy has to
//! be put right first ([`heal_store`]).
//!
//! Everything here only READS. `store_safety.rs` does the writing. (`electron_idb.rs` reads the RECORDS of the classic
//! app's store and is forgiving; this one is as strict as the engine.)

use crate::electron_idb::{bad, block_entries, unsnappy, Cur};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

const BLOCK: usize = 32768;
const HEADER: usize = 7;

// ── crc32c (Castagnoli), eight bytes at a time ──────────────────────────────

const CRC: [[u32; 256]; 8] = {
    let mut t = [[0u32; 256]; 8];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 { (c >> 1) ^ 0x82f6_3b78 } else { c >> 1 };
            k += 1;
        }
        t[0][i] = c;
        i += 1;
    }
    let mut n = 1;
    while n < 8 {
        let mut i = 0;
        while i < 256 {
            t[n][i] = (t[n - 1][i] >> 8) ^ t[0][(t[n - 1][i] & 0xff) as usize];
            i += 1;
        }
        n += 1;
    }
    t
};

/// LevelDB's stored form of the crc32c of `b`.
pub fn masked_crc(b: &[u8]) -> u32 {
    let mut c = !0u32;
    let mut words = b.chunks_exact(8);
    for w in &mut words {
        c ^= u32::from_le_bytes([w[0], w[1], w[2], w[3]]);
        c = CRC[7][(c & 0xff) as usize]
            ^ CRC[6][((c >> 8) & 0xff) as usize]
            ^ CRC[5][((c >> 16) & 0xff) as usize]
            ^ CRC[4][(c >> 24) as usize]
            ^ CRC[3][w[4] as usize]
            ^ CRC[2][w[5] as usize]
            ^ CRC[1][w[6] as usize]
            ^ CRC[0][w[7] as usize];
    }
    for &x in words.remainder() {
        c = (c >> 8) ^ CRC[0][((c ^ u32::from(x)) & 0xff) as usize];
    }
    (!c).rotate_right(15).wrapping_add(0xa282_ead8)
}

fn u32_at(b: &[u8], p: usize) -> u32 {
    u32::from_le_bytes([b[p], b[p + 1], b[p + 2], b[p + 3]])
}

// ── Log files (*.log and MANIFEST-*) ────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogState {
    /// All of it reads.
    Clean,
    /// The end is unfinished (the computer stopped mid-write) and nothing that reads comes after it, so cutting it off
    /// loses nothing complete.
    Tail,
    /// Something in the middle does not read, with good entries after it.
    Corrupt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LogScan {
    /// Where the last complete entry before any problem ends.
    pub end: usize,
    pub entries: usize,
    pub state: LogState,
}

/// The record at `off`: its end, or None when there is no readable one there.
fn record_end(b: &[u8], off: usize) -> Option<usize> {
    let block_end = b.len().min(off - off % BLOCK + BLOCK);
    if off + HEADER > block_end || !(1..=4).contains(&b[off + 6]) {
        return None;
    }
    let end = off + HEADER + usize::from(u16::from_le_bytes([b[off + 4], b[off + 5]]));
    (end <= block_end && masked_crc(&b[off + 6..end]) == u32_at(b, off)).then_some(end)
}

/// Is there any readable record after the problem at `off`?
fn anything_after(b: &[u8], off: usize) -> bool {
    let block_end = b.len().min(off - off % BLOCK + BLOCK);
    (off + 1..(block_end + 1).saturating_sub(HEADER)).any(|o| record_end(b, o).is_some())
        || (block_end..(b.len() + 1).saturating_sub(HEADER)).step_by(BLOCK).any(|o| record_end(b, o).is_some())
}

/// Walk a log file. `on_entry` gets each complete entry's bytes; an error from it ends the walk.
pub fn scan_log_with(b: &[u8], mut on_entry: impl FnMut(&[u8]) -> Result<(), String>) -> Result<LogScan, String> {
    let (mut off, mut end, mut entries) = (0, 0, 0);
    let mut parts: Option<Vec<u8>> = None;
    let stop = |off, end, entries| LogScan { end, entries, state: if anything_after(b, off) { LogState::Corrupt } else { LogState::Tail } };
    while off < b.len() {
        let left = BLOCK - off % BLOCK;
        if left < HEADER {
            // The writer fills the last few bytes of a block with zeros.
            let pad = &b[off..b.len().min(off + left)];
            if pad.iter().any(|x| *x != 0) {
                return Ok(stop(off, end, entries));
            }
            off += pad.len();
            if parts.is_none() {
                end = off;
            }
            continue;
        }
        let Some(next) = record_end(b, off) else { return Ok(stop(off, end, entries)) };
        let kind = b[off + 6];
        let body = &b[off + HEADER..next];
        // Out of order: a start inside an entry, or a rest without a start.
        if matches!(kind, 1 | 2) == parts.is_some() {
            return Ok(stop(off, end, entries));
        }
        off = next;
        match kind {
            1 => on_entry(body)?,
            2 => {
                parts = Some(body.to_vec());
                continue;
            }
            _ => {
                let p = parts.as_mut().expect("checked above");
                p.extend_from_slice(body);
                if kind == 3 {
                    continue;
                }
                on_entry(p)?;
                parts = None;
            }
        }
        end = off;
        entries += 1;
    }
    // It may end inside an entry that was split over several records.
    Ok(LogScan { end, entries, state: if parts.is_some() { LogState::Tail } else { LogState::Clean } })
}

pub fn scan_log(b: &[u8]) -> LogScan {
    scan_log_with(b, |_| Ok(())).expect("nothing here fails")
}

// ── The index (MANIFEST-*) ──────────────────────────────────────────────────

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StoreIndex {
    /// Table number → size in bytes: every table the store needs to open.
    pub tables: BTreeMap<u64, u64>,
    /// Logs from this number on are read back when the store opens.
    pub log_number: u64,
    /// The sequence number of the newest write that is in the tables.
    pub last_seq: u64,
}

/// What an index file says, or None when it is not one the engine would accept.
pub fn read_index(b: &[u8]) -> Option<StoreIndex> {
    let mut tables = BTreeMap::new();
    let (mut log_number, mut last_seq, mut next_file) = (None, None, None);
    let scan = scan_log_with(b, |entry| {
        let mut c = Cur::new(entry);
        let (mut gone, mut added) = (Vec::new(), Vec::new());
        while !c.done() {
            match c.varint()? {
                1 => skip_bytes(&mut c)?, // comparator name
                2 => log_number = Some(c.varint()?),
                3 => next_file = Some(c.varint()?),
                4 => last_seq = Some(c.varint()?),
                5 => {
                    c.varint()?; // compaction pointer
                    skip_bytes(&mut c)?;
                }
                6 => {
                    c.varint()?;
                    gone.push(c.varint()?);
                }
                7 => {
                    c.varint()?;
                    added.push((c.varint()?, c.varint()?));
                    skip_bytes(&mut c)?; // smallest key
                    skip_bytes(&mut c)?; // largest key
                }
                9 => {
                    c.varint()?; // previous log number
                }
                _ => return Err(bad("index field")),
            }
        }
        // Moving a table to another level is "gone" and "added" in one entry.
        for n in gone {
            tables.remove(&n);
        }
        tables.extend(added);
        Ok(())
    })
    .ok()?;
    next_file?;
    (scan.state == LogState::Clean).then_some(StoreIndex { tables, log_number: log_number?, last_seq: last_seq? })
}

fn skip_bytes(c: &mut Cur) -> Result<(), String> {
    let n = c.len()?;
    c.take(n).map(|_| ())
}

// ── Tables (*.ldb) ──────────────────────────────────────────────────────────

/// Does every block of this table match its checksum?
pub fn table_reads(b: &[u8]) -> bool {
    /// The block a handle names, checked, or an error.
    fn block<'a>(b: &'a [u8], c: &mut Cur) -> Result<(&'a [u8], u8), String> {
        let (off, size) = (c.len()?, c.len()?);
        let end = off.checked_add(size).filter(|e| e.checked_add(5).is_some_and(|t| t <= b.len())).ok_or_else(|| bad("block"))?;
        if masked_crc(&b[off..=end]) != u32_at(b, end + 1) {
            return Err(bad("block checksum"));
        }
        Ok((&b[off..end], b[end]))
    }
    /// Check every block an index-shaped block lists.
    fn listed(b: &[u8], c: &mut Cur) -> Result<(), String> {
        let (raw, kind) = block(b, c)?;
        let open = if kind == 1 { unsnappy(raw)? } else { raw.to_vec() };
        block_entries(&open, |_, handle| block(b, &mut Cur::new(handle)).map(|_| ()))
    }
    if b.len() < 48 || b[b.len() - 8..] != 0xdb47_7524_8b80_fb57u64.to_le_bytes() {
        return false;
    }
    let mut footer = Cur::new(&b[b.len() - 48..]);
    listed(b, &mut footer).and_then(|()| listed(b, &mut footer)).is_ok()
}

// ── A whole folder ──────────────────────────────────────────────────────────

fn digits_then(name: &str, ends: &[&str]) -> bool {
    ends.iter().any(|e| name.strip_suffix(e).is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())))
}
pub fn is_table(name: &str) -> bool {
    digits_then(name, &[".ldb", ".sst"])
}
pub fn is_log(name: &str) -> bool {
    digits_then(name, &[".log"])
}
pub fn is_index(name: &str) -> bool {
    name.strip_prefix("MANIFEST-").is_some_and(|n| digits_then(n, &[""]))
}
/// The files that make up the store. Not LOCK and LOG: the engine makes those itself.
pub fn is_store_file(name: &str) -> bool {
    name == "CURRENT" || is_table(name) || is_log(name) || is_index(name)
}
pub fn number_of(name: &str) -> u64 {
    name.trim_start_matches("MANIFEST-").split('.').next().and_then(|n| n.parse().ok()).unwrap_or(0)
}

/// The store files in `dir`, sorted; none when it is not there.
pub fn list_store(dir: &Path) -> Vec<String> {
    let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut names: Vec<String> = rd.flatten().filter_map(|d| d.file_name().into_string().ok()).filter(|n| is_store_file(n)).collect();
    names.sort();
    names
}

/// How far the newest log got, noted while the app ran (store_safety.rs).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LogMark {
    pub log: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Source {
    /// That file, as it is.
    File(PathBuf),
    /// New bytes.
    Bytes(Vec<u8>),
}

#[derive(Debug, Default)]
pub struct Healed {
    /// The complete store.
    pub files: Vec<(String, Source)>,
    /// False when the folder is fine exactly as it is.
    pub changed: bool,
    /// Writes that were on disk are not in here.
    pub lost: bool,
    /// Counts up with every write, so of two states the higher one is the newer.
    pub last_seq: u64,
    /// Tables that are byte for byte the same in a copy: name → the copy's file.
    pub same: HashMap<String, PathBuf>,
    /// Set when all that is needed is to cut an unfinished end off some files: name → the length to keep. Works on a
    /// full disk, which is one way to get such an end.
    pub trims: Option<Vec<(String, u64)>>,
}

/// The good start of `b`, up to the last complete entry.
fn trimmed(mut b: Vec<u8>) -> Vec<u8> {
    b.truncate(scan_log(&b).end);
    b
}

/// `mine` with its start taken from `copy`, an earlier state of the same file. Log files only grow, so where the copy
/// ends the rest must fit on exactly; None when it does not (they were not the same file, or the damage is further on).
fn joined(copy: &[u8], mine: &[u8]) -> Option<Vec<u8>> {
    let mut all = [copy, mine.get(copy.len()..)?].concat();
    let scan = scan_log(&all);
    all.truncate(scan.end);
    (scan.state != LogState::Corrupt).then_some(all)
}

#[derive(Clone)]
struct Table {
    name: String,
    from: PathBuf,
    ours: bool,
}

struct Folder<'a> {
    dir: &'a Path,
    names: Vec<String>,
    copies: Vec<(&'a Path, Vec<String>)>,
    tables: HashMap<u64, Option<Table>>,
    same: HashMap<String, PathBuf>,
}

impl Folder<'_> {
    /// Our table if it reads, else a copy's.
    fn table(&mut self, num: u64, size: u64) -> Option<Table> {
        if let Some(seen) = self.tables.get(&num) {
            return seen.clone();
        }
        let named = |list: &[String]| list.iter().find(|n| is_table(n) && number_of(n) == num).cloned();
        let read = |dir: &Path, n: &str| std::fs::read(dir.join(n)).ok().filter(|b| b.len() as u64 == size);
        let our = named(&self.names);
        let bytes = our.as_ref().and_then(|n| read(self.dir, n));
        let ours = |n: &String| Table { name: n.clone(), from: self.dir.join(n), ours: true };
        let mut found = None;
        let mut others = Vec::new();
        for (dir, names) in &self.copies {
            let Some((n, b)) = named(names).and_then(|n| read(dir, &n).map(|b| (n, b))) else { continue };
            // Equal to a copy, which was checked when it was made: no need to again.
            if let Some(n2) = our.as_ref().filter(|_| bytes.as_ref() == Some(&b)) {
                found = Some(ours(n2));
                self.same.insert(n2.clone(), dir.join(n));
                break;
            }
            others.push((Table { name: n.clone(), from: dir.join(n), ours: false }, b));
        }
        let found = found
            .or_else(|| our.as_ref().filter(|_| bytes.as_ref().is_some_and(|b| table_reads(b))).map(ours))
            .or_else(|| others.into_iter().find(|(_, b)| table_reads(b)).map(|(t, _)| t));
        self.tables.insert(num, found.clone());
        found
    }

    fn obtainable(&mut self, idx: &StoreIndex) -> bool {
        // The engine always has the log its index names. Not there: writes are gone with it, or this index is not the
        // one that belongs to these files.
        let log = |list: &[String]| list.iter().any(|n| is_log(n) && number_of(n) == idx.log_number);
        (log(&self.names) || self.copies.iter().any(|(_, l)| log(l))) && idx.tables.iter().all(|(num, size)| self.table(*num, *size).is_some())
    }
}

struct Pick {
    name: String,
    bytes: Vec<u8>,
    index: StoreIndex,
    as_is: bool,
    cut_only: bool,
}

/// Work out a state of the store in `dir` that the engine will open, taking what does not read from `copies` (folders
/// with an earlier state of the same store, the newest first). `Err(why)` when there is none.
///
/// Only combinations that are a real state of the store are used: a table is never changed after it is written, so the
/// copy's is the same file; the log and the index only grow, so a copy's is the start of ours; and an older index is
/// only used with our log when the log it names is still the newest one.
pub fn heal_store(dir: &Path, copies: &[&Path], mark: Option<&LogMark>) -> Result<Healed, &'static str> {
    let mut f = Folder {
        dir,
        names: list_store(dir),
        copies: copies.iter().map(|c| (*c, list_store(c))).collect(),
        tables: HashMap::new(),
        same: HashMap::new(),
    };
    let read = |dir: &Path, n: &str| std::fs::read(dir.join(n)).ok();
    let newest_log = |list: &[String]| list.iter().filter(|n| is_log(n)).map(|n| number_of(n)).max();
    let mut out = Healed::default();
    let mut trims = Vec::new();
    let mut only_trims = true;

    // 1. The index, and the pointer that names it.
    let pointer = read(dir, "CURRENT").and_then(|b| String::from_utf8(b).ok()).unwrap_or_default();
    let named = pointer.strip_suffix('\n').filter(|n| is_index(n)).map(str::to_owned);
    let mut own: Vec<String> = f.names.iter().filter(|n| is_index(n)).cloned().collect();
    own.sort_by_key(|n| std::cmp::Reverse(number_of(n)));
    let theirs = f.copies.iter().flat_map(|(_, l)| l.iter().filter(|n| is_index(n)).cloned());
    let mut order: Vec<String> = Vec::new();
    for n in named.iter().cloned().chain(own).chain(theirs) {
        if !order.contains(&n) {
            order.push(n);
        }
    }
    let mut pick: Option<Pick> = None;
    for name in order {
        let is_named = named.as_ref() == Some(&name);
        let mine = read(dir, &name);
        let copy: Vec<Option<Vec<u8>>> = f.copies.iter().map(|(c, _)| read(c, &name)).collect();
        // In order: as it is, with its start from a copy, a copy's, cut back to what reads.
        let mut ways: Vec<(Vec<u8>, bool, bool)> = Vec::new();
        if let Some(m) = &mine {
            ways.push((m.clone(), is_named, false));
            ways.extend(copy.iter().flatten().filter_map(|t| joined(t, m)).map(|j| (j, false, false)));
        }
        for (t, (_, names)) in copy.into_iter().zip(&f.copies) {
            if let Some(t) = t.filter(|_| newest_log(&f.names) == newest_log(names)) {
                ways.push((t, false, false));
            }
        }
        if let Some(m) = mine {
            ways.push((trimmed(m), false, is_named));
        }
        pick = ways.into_iter().find_map(|(bytes, as_is, cut_only)| {
            let index = read_index(&bytes).filter(|i| f.obtainable(i))?;
            Some(Pick { name: name.clone(), bytes, index, as_is, cut_only })
        });
        if pick.is_some() {
            break;
        }
    }
    let Some(pick) = pick else { return Err(if f.names.iter().any(|n| is_index(n)) { "index" } else { "no-index" }) };
    if pick.as_is {
        out.files.push(("CURRENT".into(), Source::File(dir.join("CURRENT"))));
        out.files.push((pick.name.clone(), Source::File(dir.join(&pick.name))));
    } else {
        out.changed = true;
        if pick.cut_only {
            trims.push((pick.name.clone(), pick.bytes.len() as u64));
        } else {
            only_trims = false;
        }
        out.files.push(("CURRENT".into(), Source::Bytes(format!("{}\n", pick.name).into_bytes())));
        out.files.push((pick.name.clone(), Source::Bytes(pick.bytes)));
    }

    // 2. The tables it names.
    for (num, size) in &pick.index.tables {
        let t = f.table(*num, *size).expect("obtainable");
        if !t.ours {
            out.changed = true;
            only_trims = false;
        }
        out.files.push((t.name, Source::File(t.from)));
    }

    // 3. The logs that are read back on top of the tables, oldest first.
    out.last_seq = pick.index.last_seq;
    let wanted = |n: &&String| is_log(n) && number_of(n) >= pick.index.log_number;
    let mut logs: Vec<String> = f.names.iter().chain(f.copies.iter().flat_map(|(_, l)| l)).filter(wanted).cloned().collect();
    logs.sort_by_key(|n| number_of(n));
    logs.dedup();
    for (i, name) in logs.iter().enumerate() {
        let mine = read(dir, name);
        let scan = mine.as_deref().map(scan_log);
        let marked = mark.filter(|m| m.log == *name).map(|m| m.size);
        let mut best = mine.clone().map(|mut b| {
            b.truncate(scan.map_or(0, |s| s.end));
            b
        });
        let mut own = mine.is_some();
        let mut cut = scan.is_none_or(|s| s.state == LogState::Corrupt);
        let len = |b: &Option<Vec<u8>>| b.as_ref().map_or(0, Vec::len);
        for t in f.copies.iter().filter_map(|(c, _)| read(c, name)).map(trimmed) {
            if let Some(j) = mine.as_deref().and_then(|m| joined(&t, m)).filter(|j| j.len() > len(&best)) {
                (best, cut, own) = (Some(j), false, false);
            }
            if t.len() > len(&best) {
                cut = marked.is_none_or(|m| m > t.len() as u64);
                (best, own) = (Some(t), false);
            }
        }
        let best = best.unwrap_or_default();
        // Shorter than it was while the app last ran: what was cut off is gone.
        if marked.is_some_and(|m| (best.len() as u64) < m) {
            cut = true;
        }
        let _ = scan_log_with(&best, |e| {
            if e.len() >= 12 {
                let seq = u64::from(u32_at(e, 0)) | (u64::from(u32_at(e, 4)) << 32);
                out.last_seq = out.last_seq.max(seq.saturating_add(u64::from(u32_at(e, 8))).saturating_sub(1));
            }
            Ok(())
        });
        if mine.as_ref().is_some_and(|m| m.len() == best.len()) && scan.is_some_and(|s| s.state == LogState::Clean) {
            out.files.push((name.clone(), Source::File(dir.join(name))));
        } else {
            out.changed = true;
            if own {
                trims.push((name.clone(), best.len() as u64));
            } else {
                only_trims = false;
            }
            out.files.push((name.clone(), Source::Bytes(best)));
        }
        if cut {
            out.lost = true;
            // Later writes build on the ones that are gone: stop at a state that existed.
            if i + 1 != logs.len() {
                out.changed = true;
                only_trims = false;
            }
            break;
        }
    }
    if let Some(m) = mark {
        if is_log(&m.log) && number_of(&m.log) >= pick.index.log_number && !logs.contains(&m.log) {
            out.lost = true;
        }
    }
    out.same = f.same;
    out.trims = (out.changed && only_trims).then_some(trims);
    Ok(out)
}
