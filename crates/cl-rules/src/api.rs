//! JSON-in / JSON-out front door. This is the ONLY surface the WebAssembly build exposes (and the phone may use it too
//! instead of the typed API). One request string, one response string:
//!
//! ```text
//! {"op":"load","doc":{...signed rule set...},"input":{...VerifyInput...},"lists":{"<list id>":["..."]}}
//!   -> {"ok":true,"result":{"handle":1,"version":7,"hash":"..","engine_too_old":false,"warnings":[],"unsupported":[]}}
//! {"op":"evaluate","handle":1,"mode":"pre_send","context":{...},"message":{...}}
//!   -> {"ok":true,"result":{...Verdict...}}
//! errors -> {"ok":false,"error":{"code":"bad_signature","message":"bad signature"}}
//! ```
//!
//! Compiled rule sets live in a small per-thread table keyed by `handle` (at most `MAX_HANDLES`); `drop` frees one.

use crate::canon::canonicalize;
use crate::compile::{Compiled, CAPABILITIES};
use crate::matchers::Prepared;
use crate::schema::*;
use crate::verify::*;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use serde::Deserialize;
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::HashMap;

pub const MAX_HANDLES: usize = 8;

thread_local! {
    static TABLE: RefCell<(u32, HashMap<u32, Compiled>)> = RefCell::new((0, HashMap::new()));
}

fn err(code: &str, msg: impl Into<String>) -> Value {
    json!({"ok": false, "error": {"code": code, "message": msg.into()}})
}
fn ok(v: Value) -> Value {
    json!({"ok": true, "result": v})
}

fn strip_sig(doc: &Value) -> Value {
    let mut d = doc.clone();
    if let Some(o) = d.as_object_mut() {
        o.remove("sig_b64");
    }
    d
}

fn de<'a, T: Deserialize<'a>>(v: &'a Value, what: &str) -> Result<T, Value> {
    T::deserialize(v).map_err(|e| err("bad_request", format!("{what}: {e}")))
}

fn register(c: Compiled) -> Result<Value, Value> {
    let info = json!({
        "version": c.version, "hash": c.hash, "engine_too_old": c.engine_too_old, "warnings": c.warnings,
        "unsupported": c.unsupported_rules().iter().map(|(id, r)| json!({"rule_id": id, "reason": r})).collect::<Vec<_>>(),
    });
    TABLE.with(|t| {
        let mut t = t.borrow_mut();
        if t.1.len() >= MAX_HANDLES {
            return Err(err("too_many_handles", format!("at most {MAX_HANDLES} rule sets can be loaded at once; drop one")));
        }
        t.0 += 1;
        let id = t.0;
        t.1.insert(id, c);
        let mut v = info;
        v["handle"] = json!(id);
        Ok(v)
    })
}

fn lists_of(req: &Value) -> Result<Lists, Value> {
    match req.get("lists") {
        None | Some(Value::Null) => Ok(Lists::new()),
        Some(v) => de(v, "lists"),
    }
}

fn handle_request(req: &Value) -> Result<Value, Value> {
    let op = req.get("op").and_then(Value::as_str).ok_or_else(|| err("bad_request", "missing op"))?;
    match op {
        "capabilities" => Ok(json!({
            "engine_level": ENGINE_LEVEL, "schema": SCHEMA,
            "capabilities": CAPABILITIES.iter().map(|(n, l)| format!("{n}@{l}")).collect::<Vec<_>>(),
            "limits": {
                "max_rules": limits::MAX_RULES, "max_lists": limits::MAX_LISTS, "max_list_entries": limits::MAX_LIST_ENTRIES,
                "max_entry_chars": limits::MAX_ENTRY_CHARS, "max_regexes": limits::MAX_REGEXES,
                "max_regex_chars": limits::MAX_REGEX_CHARS, "max_eval_chars": limits::MAX_EVAL_CHARS,
            },
        })),
        "canonicalize" => {
            let v = req.get("value").ok_or_else(|| err("bad_request", "missing value"))?;
            Ok(json!({"canonical": canonicalize(v).map_err(|e| err("non_canonical", format!("{e:?}")))?}))
        }
        "content_hash" => {
            let d = strip_sig(req.get("doc").ok_or_else(|| err("bad_request", "missing doc"))?);
            Ok(json!({"hash": content_hash(&d).map_err(|e| err(e.code(), e.message()))?}))
        }
        "signing_bytes" => {
            let d = strip_sig(req.get("doc").ok_or_else(|| err("bad_request", "missing doc"))?);
            let b = signing_bytes(&d).map_err(|e| err(e.code(), e.message()))?;
            Ok(json!({"bytes_b64": B64.encode(b)}))
        }
        "list_hash" => {
            let e: Vec<String> = de(req.get("entries").unwrap_or(&Value::Null), "entries")?;
            Ok(json!({"hash": list_content_hash(&e)}))
        }
        "verify" | "load" => {
            let doc = req.get("doc").ok_or_else(|| err("bad_request", "missing doc"))?;
            let input: VerifyInput = de(req.get("input").unwrap_or(&Value::Null), "input")?;
            // Re-serialise only for the size guard: the typed verifier works on the Value.
            let size = serde_json::to_string(doc).map(|s| s.len()).unwrap_or(usize::MAX);
            if size > limits::MAX_DOC_BYTES {
                return Err(err("too_large", "rule set too large"));
            }
            let v = verify_value(doc.clone(), &input).map_err(|e| err(e.code(), e.message()))?;
            if op == "verify" {
                return Ok(json!({"version": v.body.version, "hash": v.hash, "engine_too_old": v.engine_too_old}));
            }
            let lists = lists_of(req)?;
            let c = Compiled::compile(&v, &lists).map_err(|e| err("limit", e.message()))?;
            register(c)
        }
        // Compile a body that the CALLER has already verified (or a test vector). Never feed it unverified network data.
        "load_unverified" => {
            let body: RuleSetBody = de(req.get("body").ok_or_else(|| err("bad_request", "missing body"))?, "body")?;
            let lists = lists_of(req)?;
            let c = Compiled::compile_body(&body, "", body.min_engine > ENGINE_LEVEL, &lists).map_err(|e| err("limit", e.message()))?;
            register(c)
        }
        "evaluate" => {
            let h = req.get("handle").and_then(Value::as_u64).ok_or_else(|| err("bad_request", "missing handle"))? as u32;
            let mode: EvalMode = de(req.get("mode").unwrap_or(&Value::Null), "mode")?;
            let ctx: Context = de(req.get("context").unwrap_or(&json!({})), "context")?;
            let msg: Message = de(req.get("message").unwrap_or(&json!({})), "message")?;
            TABLE.with(|t| {
                let t = t.borrow();
                let c = t.1.get(&h).ok_or_else(|| err("unknown_handle", "no such rule set; load it first"))?;
                Ok(serde_json::to_value(c.evaluate(&ctx, &msg, mode)).expect("verdict serialises"))
            })
        }
        "drop" => {
            let h = req.get("handle").and_then(Value::as_u64).ok_or_else(|| err("bad_request", "missing handle"))? as u32;
            TABLE.with(|t| t.borrow_mut().1.remove(&h));
            Ok(json!({}))
        }
        "fingerprint" => {
            let text = req.get("text").and_then(Value::as_str).unwrap_or("");
            let msg = Message::default();
            let ctx = Context::default();
            let p = Prepared::new(text, false, &msg, &ctx);
            Ok(json!({"fingerprint": p.fingerprint()}))
        }
        other => Err(err("bad_request", format!("unknown op '{other}'"))),
    }
}

/// The whole API. Never panics on malformed input (it returns an error object).
pub fn call(request: &str) -> String {
    let out = match serde_json::from_str::<Value>(request) {
        Err(e) => err("bad_request", e.to_string()),
        Ok(req) => match handle_request(&req) {
            Ok(v) => ok(v),
            Err(e) => e,
        },
    };
    out.to_string()
}
