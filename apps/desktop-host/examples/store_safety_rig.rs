//! Drives `cl_host::store_safety` from the Electron app's tests, so both apps answer to the same ones: the list in
//! `apps/desktop/electron/store-safety.test.ts`, and a real Chromium that is given damaged stores.
//!
//!   CARGO_PROFILE_DEV_OPT_LEVEL=2 cargo build --no-default-features --example store_safety_rig
//!   cd ../desktop && STORE_SAFETY_RIG=<target>/debug/examples/store_safety_rig npx vitest run electron/store-safety electron/leveldb-files
//!
//! One JSON object per line on stdin, one answer per line on stdout. While a call runs it may ask back
//! `{"fault": point}`; the answer is `{"error": null | "ENOSPC" | "EPERM"}`. The other side going away ends this
//! process on the spot, which is what a kill in the middle of a copy looks like.
use cl_host::leveldb_files::{heal_store, masked_crc, read_index, scan_log, table_reads, LogMark, LogState, Source};
use cl_host::store_safety::{Job, Options, StoreSafety};
use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

fn ask(v: &Value) -> Value {
    let mut line = String::new();
    {
        let mut o = std::io::stdout().lock();
        if writeln!(o, "{v}").and_then(|()| o.flush()).is_err() {
            std::process::exit(9);
        }
    }
    match std::io::stdin().lock().read_line(&mut line) {
        Ok(n) if n > 0 => serde_json::from_str(&line).expect("json"),
        _ => std::process::exit(9),
    }
}

fn main() {
    // The other side waits for a line, so a panic has to be one.
    std::panic::set_hook(Box::new(|p| {
        println!("{}", json!({ "panic": p.to_string() }));
        std::process::exit(8);
    }));
    let clock = Arc::new(AtomicI64::new(0));
    let mut safety: Option<StoreSafety> = None;
    let mut job: Option<Job> = None;
    let mut out = json!({ "ready": true });
    loop {
        let q = ask(&out);
        clock.store(q["now"].as_i64().unwrap_or(0), Ordering::Relaxed);
        let path = |k: &str| PathBuf::from(q[k].as_str().unwrap_or_default());
        let bytes = || std::fs::read(path("file")).expect("file");
        let call = q["call"].as_str().unwrap_or_default();
        let result = match call {
            "new" => {
                let c = clock.clone();
                safety = StoreSafety::new(Options {
                    profile: path("profile"),
                    idb: path("profile").join("IndexedDB"),
                    origin: q["origin"].as_str().unwrap_or_default().into(),
                    now: Box::new(move || c.load(Ordering::Relaxed)),
                    log: Box::new(|l| {
                        ask(&json!({ "log": l }));
                    }),
                    fault: Box::new(|p| match ask(&json!({ "fault": p }))["error"].as_str() {
                        None => Ok(()),
                        Some("ENOSPC") => Err(std::io::ErrorKind::StorageFull.into()),
                        Some(_) => Err(std::io::ErrorKind::PermissionDenied.into()),
                    }),
                });
                json!(safety.is_some())
            }
            "crc" => json!(masked_crc(&bytes())),
            "scanLog" => {
                let s = scan_log(&bytes());
                let state = match s.state {
                    LogState::Clean => "clean",
                    LogState::Tail => "tail",
                    LogState::Corrupt => "corrupt",
                };
                json!({ "end": s.end, "entries": s.entries, "state": state })
            }
            "tableReads" => json!(table_reads(&bytes())),
            "readIndex" => read_index(&bytes()).map_or(Value::Null, |i| json!({ "tables": i.tables.into_iter().collect::<Vec<_>>(), "logNumber": i.log_number, "lastSeq": i.last_seq })),
            "healStore" => heal(&path("dir"), &q),
            _ => {
                let s = safety.as_ref().expect("new first");
                match call {
                    "prepare" => {
                        s.prepare(false);
                        Value::Null
                    }
                    "opened" => json!(s.opened(q["created"] == json!(true))),
                    "loaded" => {
                        let (v, j) = s.loaded(serde_json::from_value(q["report"].clone()).expect("report"));
                        job = j;
                        json!(v)
                    }
                    // What the host does on another thread.
                    "_idle" => {
                        if let Some(j) = job.take() {
                            s.run(j);
                        }
                        Value::Null
                    }
                    "tick" => {
                        s.tick();
                        Value::Null
                    }
                    "refresh" => {
                        s.refresh();
                        Value::Null
                    }
                    "noteNow" => {
                        s.note_now();
                        Value::Null
                    }
                    "seenNotice" => {
                        s.seen_notice();
                        Value::Null
                    }
                    "releaseHold" => {
                        s.release_hold();
                        Value::Null
                    }
                    "retry" => json!(s.retry()),
                    "accept" => json!(s.accept()),
                    "forget" => {
                        s.forget();
                        Value::Null
                    }
                    other => panic!("no call {other}"),
                }
            }
        };
        out = json!({ "result": result, "info": safety.as_ref().map(StoreSafety::info) });
    }
}

fn heal(dir: &Path, q: &Value) -> Value {
    let copies: Vec<PathBuf> = q["copies"].as_array().into_iter().flatten().filter_map(|c| c.as_str().map(PathBuf::from)).collect();
    let copies: Vec<&Path> = copies.iter().map(PathBuf::as_path).collect();
    let mark: Option<LogMark> = serde_json::from_value(q["mark"].clone()).ok();
    match heal_store(dir, &copies, mark.as_ref()) {
        Err(why) => json!({ "why": why }),
        Ok(h) => json!({
            "files": h.files.iter().map(|(n, f)| match f {
                Source::File(p) => json!([n, p]),
                Source::Bytes(b) => json!([n, { "hex": b.iter().map(|x| format!("{x:02x}")).collect::<String>() }]),
            }).collect::<Vec<_>>(),
            "changed": h.changed, "lost": h.lost, "lastSeq": h.last_seq,
            "same": h.same.iter().collect::<Vec<_>>(),
            "trims": h.trims,
        }),
    }
}
