//! Reads the page's `kv_enc` records straight out of a classic (Electron) app's
//! IndexedDB, for restoring its data folder after a reinstall
//! ([`crate::restore_classic`]). The live hand-over never needs this: there
//! Electron exports the rows itself. Here there is no Electron left to ask.
//!
//! Chromium keeps IndexedDB in a LevelDB (tables + write-ahead log) with large
//! values in separate blob files. This reads just enough of those formats:
//! LevelDB tables/logs (newest write per key wins), the IndexedDB key prefix,
//! and the few V8 value tags a `{ o: string | null, b: Uint8Array }` record
//! uses. Nothing is decrypted: the records stay sealed under the master key.
//! Anything unexpected is an error, never a partial or guessed result.
//!
//! Test fixture: `tests/fixtures/electron-idb`, written by a real Electron.

use crate::handover::Row;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// The classic app's page origin (electron/main.ts `CIPHERLINE_PROD_PORT`), as Chromium names it on disk.
pub const ORIGIN_DIR: &str = "http_127.0.0.1_42917";
const DB_NAME: &str = "cipherline";
const STORE_NAME: &str = "kv_enc";
const LOG_BLOCK: usize = 32 * 1024;
const TABLE_MAGIC: u64 = 0xdb47_7524_8b80_fb57;
const MAX_UNCOMPRESSED: usize = 256 * 1024 * 1024;
const MAX_ROWS: usize = 20_000;

type R<T> = Result<T, String>;

pub(crate) fn bad(what: &str) -> String {
    format!("idb: {what}")
}

pub(crate) struct Cur<'a> {
    b: &'a [u8],
    pub(crate) p: usize,
}

impl<'a> Cur<'a> {
    pub(crate) fn new(b: &'a [u8]) -> Self {
        Cur { b, p: 0 }
    }
    pub(crate) fn done(&self) -> bool {
        self.p >= self.b.len()
    }
    fn u8(&mut self) -> R<u8> {
        let v = *self.b.get(self.p).ok_or_else(|| bad("truncated"))?;
        self.p += 1;
        Ok(v)
    }
    fn peek(&self) -> Option<u8> {
        self.b.get(self.p).copied()
    }
    pub(crate) fn take(&mut self, n: usize) -> R<&'a [u8]> {
        let end = self.p.checked_add(n).filter(|e| *e <= self.b.len()).ok_or_else(|| bad("truncated"))?;
        let s = &self.b[self.p..end];
        self.p = end;
        Ok(s)
    }
    pub(crate) fn varint(&mut self) -> R<u64> {
        let mut v = 0u64;
        for shift in (0..64).step_by(7) {
            let c = self.u8()?;
            v |= u64::from(c & 0x7f) << shift;
            if c < 0x80 {
                return Ok(v);
            }
        }
        Err(bad("varint"))
    }
    pub(crate) fn len(&mut self) -> R<usize> {
        usize::try_from(self.varint()?).map_err(|_| bad("length"))
    }
    /// IndexedDB `StringWithLength`: a count of UTF-16 units, then UTF-16BE.
    fn idb_string(&mut self) -> R<String> {
        let n = self.len()?;
        utf16be(self.take(n.checked_mul(2).ok_or_else(|| bad("length"))?)?)
    }
}

fn utf16be(b: &[u8]) -> R<String> {
    let units: Vec<u16> = b.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
    String::from_utf16(&units).map_err(|_| bad("utf16"))
}

/// Raw Snappy (the block format LevelDB and Chromium use).
pub(crate) fn unsnappy(src: &[u8]) -> R<Vec<u8>> {
    let mut c = Cur::new(src);
    let want = c.len()?;
    if want > MAX_UNCOMPRESSED {
        return Err(bad("too large"));
    }
    let mut out = Vec::with_capacity(want);
    while !c.done() {
        let tag = c.u8()?;
        let (len, offset) = match tag & 3 {
            0 => {
                let mut len = usize::from(tag >> 2) + 1;
                if len > 60 {
                    let extra = c.take(len - 60)?;
                    len = extra.iter().rev().fold(0usize, |v, &x| (v << 8) | usize::from(x)) + 1;
                }
                out.extend_from_slice(c.take(len)?);
                if out.len() > want {
                    return Err(bad("snappy overflow"));
                }
                continue;
            }
            1 => (usize::from((tag >> 2) & 7) + 4, (usize::from(tag >> 5) << 8) | usize::from(c.u8()?)),
            2 => {
                let o = c.take(2)?;
                (usize::from(tag >> 2) + 1, usize::from(u16::from_le_bytes([o[0], o[1]])))
            }
            _ => {
                let o = c.take(4)?;
                (usize::from(tag >> 2) + 1, u32::from_le_bytes([o[0], o[1], o[2], o[3]]) as usize)
            }
        };
        if offset == 0 || offset > out.len() || out.len() + len > want {
            return Err(bad("snappy copy"));
        }
        for _ in 0..len {
            out.push(out[out.len() - offset]);
        }
    }
    if out.len() != want {
        return Err(bad("snappy length"));
    }
    Ok(out)
}

// ── LevelDB ─────────────────────────────────────────────────────────────────

/// One write: `value` is None for a delete.
type Visit<'f> = dyn FnMut(&[u8], u64, Option<&[u8]>) + 'f;

fn table_block(file: &[u8], handle: &mut Cur) -> R<Vec<u8>> {
    let offset = handle.len()?;
    let size = handle.len()?;
    let end = offset.checked_add(size).filter(|e| e.checked_add(5).is_some_and(|t| t <= file.len())).ok_or_else(|| bad("block"))?;
    match file[end] {
        0 => Ok(file[offset..end].to_vec()),
        1 => unsnappy(&file[offset..end]),
        _ => Err(bad("block compression")),
    }
}

pub(crate) fn block_entries(block: &[u8], mut f: impl FnMut(&[u8], &[u8]) -> R<()>) -> R<()> {
    let n = block.len();
    if n < 4 {
        return Err(bad("block size"));
    }
    let restarts = u32::from_le_bytes([block[n - 4], block[n - 3], block[n - 2], block[n - 1]]) as usize;
    let end = restarts.checked_mul(4).and_then(|r| (n - 4).checked_sub(r)).ok_or_else(|| bad("restarts"))?;
    let mut c = Cur::new(&block[..end]);
    let mut key: Vec<u8> = Vec::new();
    while !c.done() {
        let shared = c.len()?;
        let fresh = c.len()?;
        let vlen = c.len()?;
        if shared > key.len() {
            return Err(bad("shared key"));
        }
        key.truncate(shared);
        key.extend_from_slice(c.take(fresh)?);
        let value = c.take(vlen)?;
        f(&key, value)?;
    }
    Ok(())
}

fn read_table(file: &[u8], visit: &mut Visit) -> R<()> {
    if file.len() < 48 || file[file.len() - 8..] != TABLE_MAGIC.to_le_bytes() {
        return Err(bad("table footer"));
    }
    let mut footer = Cur::new(&file[file.len() - 48..]);
    let _meta = (footer.varint()?, footer.varint()?);
    let index = table_block(file, &mut footer)?;
    block_entries(&index, |_, handle| {
        let data = table_block(file, &mut Cur::new(handle))?;
        block_entries(&data, |ikey, value| {
            let n = ikey.len().checked_sub(8).ok_or_else(|| bad("internal key"))?;
            let mut tail = [0u8; 8];
            tail.copy_from_slice(&ikey[n..]);
            let tail = u64::from_le_bytes(tail);
            visit(&ikey[..n], tail >> 8, (tail & 0xff == 1).then_some(value));
            Ok(())
        })
    })
}

/// The write-ahead log. A torn tail (the app died mid-write) ends the log, as LevelDB's own recovery does.
fn read_log(file: &[u8], visit: &mut Visit) -> R<()> {
    let mut record: Vec<u8> = Vec::new();
    for block in file.chunks(LOG_BLOCK) {
        let mut p = 0;
        while p + 7 <= block.len() {
            let len = usize::from(u16::from_le_bytes([block[p + 4], block[p + 5]]));
            let kind = block[p + 6];
            if kind == 0 && len == 0 {
                break;
            }
            let Some(data) = block.get(p + 7..p + 7 + len) else { return Ok(()) };
            p += 7 + len;
            match kind {
                1 => write_batch(data, visit)?,
                2 => record = data.to_vec(),
                3 => record.extend_from_slice(data),
                4 => {
                    record.extend_from_slice(data);
                    write_batch(&record, visit)?;
                    record.clear();
                }
                _ => return Err(bad("log record")),
            }
        }
    }
    Ok(())
}

fn write_batch(b: &[u8], visit: &mut Visit) -> R<()> {
    let mut c = Cur::new(b);
    let mut seq = [0u8; 8];
    seq.copy_from_slice(c.take(8)?);
    let mut seq = u64::from_le_bytes(seq);
    c.take(4)?;
    while !c.done() {
        let kind = c.u8()?;
        let n = c.len()?;
        let key = c.take(n)?;
        let value = if kind == 1 {
            let n = c.len()?;
            Some(c.take(n)?)
        } else {
            None
        };
        visit(key, seq, value);
        seq += 1;
    }
    Ok(())
}

/// The newest write of every key `keep` accepts; deleted keys are absent.
fn scan(dir: &Path, keep: impl Fn(&[u8]) -> bool) -> R<HashMap<Vec<u8>, Vec<u8>>> {
    let mut latest: HashMap<Vec<u8>, (u64, Option<Vec<u8>>)> = HashMap::new();
    let mut visit = |key: &[u8], seq: u64, value: Option<&[u8]>| {
        if !keep(key) {
            return;
        }
        match latest.get(key) {
            Some((have, _)) if *have > seq => {}
            _ => {
                latest.insert(key.to_vec(), (seq, value.map(<[u8]>::to_vec)));
            }
        }
    };
    let entries = std::fs::read_dir(dir).map_err(|e| format!("idb: open: {e}"))?;
    for entry in entries {
        let path = entry.map_err(|e| format!("idb: list: {e}"))?.path();
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        if !matches!(ext, "ldb" | "sst" | "log") {
            continue;
        }
        let file = std::fs::read(&path).map_err(|e| format!("idb: read: {e}"))?;
        if ext == "log" {
            read_log(&file, &mut visit)?;
        } else {
            read_table(&file, &mut visit)?;
        }
    }
    Ok(latest.into_iter().filter_map(|(k, (_, v))| v.map(|v| (k, v))).collect())
}

// ── IndexedDB ───────────────────────────────────────────────────────────────

/// `(database, object store, index)` ids and the rest of the key.
fn key_prefix(key: &[u8]) -> Option<(u64, u64, u64, &[u8])> {
    let mut c = Cur::new(key);
    let first = c.u8().ok()?;
    let mut int = |n: usize| -> Option<u64> { Some(c.take(n).ok()?.iter().rev().fold(0u64, |v, &x| (v << 8) | u64::from(x))) };
    let db = int(usize::from(first >> 5) + 1)?;
    let store = int(usize::from((first >> 2) & 7) + 1)?;
    let index = int(usize::from(first & 3) + 1)?;
    let at = c.p;
    Some((db, store, index, &key[at..]))
}

fn find_ids(dir: &Path) -> R<(u64, u64)> {
    let meta = scan(dir, |k| matches!(key_prefix(k), Some((_, 0, 0, _))))?;
    let mut database = None;
    for (k, v) in &meta {
        let Some((0, 0, 0, rest)) = key_prefix(k) else { continue };
        let mut c = Cur::new(rest);
        if c.u8().ok() != Some(201) {
            continue;
        }
        let _origin = c.idb_string()?;
        if c.idb_string()? == DB_NAME {
            database = Some(v.iter().rev().fold(0u64, |n, &x| (n << 8) | u64::from(x)));
        }
    }
    let database = database.ok_or_else(|| bad("no Cipherline database"))?;
    for (k, v) in &meta {
        let Some((db, 0, 0, rest)) = key_prefix(k) else { continue };
        let mut c = Cur::new(rest);
        // Type 50 = object store metadata; then the store id, then 0 = its name.
        if db != database || c.u8().ok() != Some(50) {
            continue;
        }
        let store = c.varint()?;
        if c.u8()? == 0 && utf16be(v)? == STORE_NAME {
            return Ok((database, store));
        }
    }
    Err(bad("no kv_enc store"))
}

/// The record key: IndexedDB key type 1 (string).
fn record_key(rest: &[u8]) -> R<String> {
    let mut c = Cur::new(rest);
    if c.u8()? != 1 {
        return Err(bad("key type"));
    }
    c.idb_string()
}

/// The number of the blob file holding the `index`-th external object of a record.
fn blob_number(entry: &[u8], index: u64) -> R<u64> {
    let mut c = Cur::new(entry);
    let mut i = 0;
    while !c.done() {
        let kind = c.u8()?;
        if kind > 1 {
            return Err(bad("external object"));
        }
        let number = c.varint()?;
        let _mime = c.idb_string()?;
        if kind == 1 {
            let _name = c.idb_string()?;
            c.varint()?;
        }
        c.varint()?; // size
        if i == index {
            return Ok(number);
        }
        i += 1;
    }
    Err(bad("missing blob entry"))
}

/// Undo Blink's wrapping of large values: moved into a blob file, or compressed.
fn unwrap_value(value: &[u8], blob_entry: Option<&Vec<u8>>, blob_dir: &Path, database: u64) -> R<Vec<u8>> {
    let mut data = value.to_vec();
    for _ in 0..3 {
        if data.len() < 3 || data[0] != 0xff || data[1] != 0x11 {
            return Ok(data);
        }
        data = match data[2] {
            1 => {
                let mut c = Cur::new(&data[3..]);
                let _size = c.varint()?;
                let index = c.varint()?;
                let n = blob_number(blob_entry.ok_or_else(|| bad("blob entry absent"))?, index)?;
                let path: PathBuf = blob_dir.join(format!("{database:x}")).join(format!("{:02x}", (n & 0xff00) >> 8)).join(format!("{n:x}"));
                std::fs::read(path).map_err(|e| format!("idb: blob: {e}"))?
            }
            2 => unsnappy(&data[3..])?,
            _ => return Err(bad("value wrapper")),
        };
    }
    Err(bad("value wrapped too deeply"))
}

// ── V8 serialized values ────────────────────────────────────────────────────

enum V8 {
    Null,
    Str(String),
    Bytes(Vec<u8>),
}

fn v8_tag(c: &mut Cur) -> R<u8> {
    loop {
        match c.u8()? {
            0 => {}
            b'?' => {
                c.varint()?;
            }
            t => return Ok(t),
        }
    }
}

fn v8_value(c: &mut Cur) -> R<V8> {
    Ok(match v8_tag(c)? {
        b'0' | b'_' => V8::Null,
        b'"' => {
            let n = c.len()?;
            V8::Str(c.take(n)?.iter().map(|&b| char::from(b)).collect())
        }
        b'c' => {
            let n = c.len()?;
            let units: Vec<u16> = c.take(n)?.chunks_exact(2).map(|x| u16::from_le_bytes([x[0], x[1]])).collect();
            V8::Str(String::from_utf16(&units).map_err(|_| bad("utf16"))?)
        }
        b'S' => {
            let n = c.len()?;
            V8::Str(String::from_utf8(c.take(n)?.to_vec()).map_err(|_| bad("utf8"))?)
        }
        // A typed array is its buffer followed by the view over it.
        b'B' => {
            let n = c.len()?;
            let buf = c.take(n)?;
            while c.peek() == Some(0) {
                c.u8()?;
            }
            if c.peek() != Some(b'V') {
                return Ok(V8::Bytes(buf.to_vec()));
            }
            c.u8()?;
            if c.u8()? != b'B' {
                return Err(bad("not a Uint8Array"));
            }
            let offset = c.len()?;
            let len = c.len()?;
            c.varint()?; // flags
            let end = offset.checked_add(len).filter(|e| *e <= buf.len()).ok_or_else(|| bad("view range"))?;
            V8::Bytes(buf[offset..end].to_vec())
        }
        _ => return Err(bad("value tag")),
    })
}

/// `{ o: string | null, b: Uint8Array }`.
fn parse_record(data: &[u8]) -> R<(Option<String>, Vec<u8>)> {
    let mut c = Cur::new(data);
    // Blink header: FF version, then (newer) a trailer offset; V8 header: FF version.
    if c.u8()? != 0xff {
        return Err(bad("value header"));
    }
    c.varint()?;
    if c.peek() == Some(0xfe) {
        c.take(13)?;
    }
    if c.u8()? != 0xff {
        return Err(bad("v8 header"));
    }
    c.varint()?;
    if v8_tag(&mut c)? != b'o' {
        return Err(bad("not an object"));
    }
    let (mut o, mut b) = (None, None);
    loop {
        while c.peek() == Some(0) {
            c.u8()?;
        }
        if c.peek() == Some(b'{') {
            break;
        }
        let V8::Str(name) = v8_value(&mut c)? else { return Err(bad("property name")) };
        match (name.as_str(), v8_value(&mut c)?) {
            ("o", V8::Str(s)) => o = Some(s),
            ("o", V8::Null) => o = None,
            ("b", V8::Bytes(x)) => b = Some(x),
            _ => return Err(bad("unexpected property")),
        }
    }
    Ok((o, b.ok_or_else(|| bad("record has no bytes"))?))
}

/// Every `kv_enc` record in the classic app's data folder, still sealed.
pub fn read_kv_rows(electron_profile: &Path) -> R<Vec<Row>> {
    let idb = electron_profile.join("IndexedDB");
    let dir = idb.join(format!("{ORIGIN_DIR}.indexeddb.leveldb"));
    let blob_dir = idb.join(format!("{ORIGIN_DIR}.indexeddb.blob"));
    let (database, store) = find_ids(&dir)?;
    // Index 1 = the records themselves, 3 = their external (blob) objects.
    let found = scan(&dir, |k| matches!(key_prefix(k), Some((d, s, 1 | 3, _)) if d == database && s == store))?;
    let mut blobs: HashMap<&[u8], &Vec<u8>> = HashMap::new();
    for (k, v) in &found {
        if let Some((_, _, 3, rest)) = key_prefix(k) {
            blobs.insert(rest, v);
        }
    }
    let mut rows = Vec::new();
    for (k, v) in &found {
        let Some((_, _, 1, rest)) = key_prefix(k) else { continue };
        let mut c = Cur::new(v);
        c.varint()?; // record version
        let data = unwrap_value(&v[c.p..], blobs.get(rest).copied(), &blob_dir, database)?;
        let (o, b) = parse_record(&data)?;
        rows.push(Row { k: record_key(rest)?, o, b });
        if rows.len() > MAX_ROWS {
            return Err(bad("too many records"));
        }
    }
    rows.sort_by(|a, b| a.k.cmp(&b.k));
    Ok(rows)
}
