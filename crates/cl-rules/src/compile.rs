//! Compile a VERIFIED rule set (plus the caller's decrypted lists) into something that evaluates fast.
//!
//! Per-rule capability gating happens here (decision 14): a rule whose kind, level, condition or action this engine does
//! not know becomes `Unsupported` and is never silently dropped: evaluation fails closed per channel for pre-send.

use crate::matchers::{build, BuildCtx, BuildErr, Matcher};
use crate::schema::*;
use crate::verify::Verified;
use serde_json::Value;

/// Capability tags this engine implements, with their highest level. `min_engine` in a rule set is a coarser
/// number (the engine generation); these tags are what an individual rule needs.
pub const CAPABILITIES: &[(&str, u32)] = &[
    ("kw", 1),
    ("regex", 1),
    ("link", 1),
    ("mention", 1),
    ("caps", 1),
    ("emoji", 1),
    ("dup", 1),
    ("attach", 1),
    ("len", 1),
    ("reply", 1),
];

pub const SERVER_ACTIONS: &[&str] = &["timeout", "warn", "delete", "kick", "ban", "add_role", "remove_role"];
pub const DEVICE_ACTIONS: &[&str] = &["block", "hide", "flag", "log"];

fn tag_for_kind(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "keywords" => "kw",
        "regex" => "regex",
        "links" => "link",
        "mentions" => "mention",
        "caps" => "caps",
        "emoji" => "emoji",
        "duplicate" => "dup",
        "attachments" => "attach",
        "length" => "len",
        "auto_reply" => "reply",
        _ => return None,
    })
}

#[derive(Debug)]
pub enum CompileError {
    /// An M3 limit was exceeded; the whole set is refused and the caller keeps its cached one.
    Limit(String),
}

impl CompileError {
    pub fn message(&self) -> String {
        match self {
            CompileError::Limit(m) => format!("rule set exceeds an engine limit: {m}"),
        }
    }
}

pub enum Cond {
    HasRole { role: String, negate: bool },
    AccountAge { lt: bool, secs: i64, negate: bool },
    MemberAge { lt: bool, secs: i64, negate: bool },
    Verified { value: bool, negate: bool },
    HasAvatar { value: bool, negate: bool },
}

#[derive(Clone)]
pub struct Act {
    pub kind: String,
    pub params: Value,
}

pub enum Status {
    Active(Matcher),
    Unsupported { reason: &'static str, requires: String },
    ListMissing,
    Invalid(String),
}

pub struct CRule {
    pub meta: Rule,
    pub status: Status,
    /// [pre_send, on_receipt, verifier]
    pub applies: [bool; 3],
    pub conds: Vec<Cond>,
    pub actions: Vec<Act>,
    pub test_only: bool,
}

impl CRule {
    pub fn has_action(&self, k: &str) -> bool {
        self.actions.iter().any(|a| a.kind == k)
    }
    pub fn is_reply(&self) -> bool {
        matches!(&self.status, Status::Active(Matcher::AutoReply { .. }))
    }
}

pub struct Compiled {
    pub version: u64,
    pub hash: String,
    pub engine_too_old: bool,
    pub rules: Vec<CRule>,
    pub warnings: Vec<String>,
}

fn parse_cond(v: &Value) -> Result<Cond, &'static str> {
    let o = v.as_object().ok_or("unsupported_condition")?;
    let negate = o.get("negate").and_then(Value::as_bool).unwrap_or(false);
    let t = o.get("type").and_then(Value::as_str).ok_or("unsupported_condition")?;
    let secs = || o.get("secs").and_then(Value::as_i64);
    let lt = || match o.get("op").and_then(Value::as_str) {
        Some("lt") => Some(true),
        Some("gte") => Some(false),
        _ => None,
    };
    let b = || o.get("value").and_then(Value::as_bool);
    Ok(match t {
        "has_role" => Cond::HasRole { role: o.get("role_id").and_then(Value::as_str).ok_or("unsupported_condition")?.to_string(), negate },
        "account_age" => Cond::AccountAge { lt: lt().ok_or("unsupported_condition")?, secs: secs().ok_or("unsupported_condition")?, negate },
        "member_age" => Cond::MemberAge { lt: lt().ok_or("unsupported_condition")?, secs: secs().ok_or("unsupported_condition")?, negate },
        "verified" => Cond::Verified { value: b().ok_or("unsupported_condition")?, negate },
        "has_avatar" => Cond::HasAvatar { value: b().ok_or("unsupported_condition")?, negate },
        _ => return Err("unsupported_condition"),
    })
}

fn parse_action(v: &Value) -> Result<Act, &'static str> {
    let o = v.as_object().ok_or("unsupported_action")?;
    let t = o.get("type").and_then(Value::as_str).ok_or("unsupported_action")?;
    if !(DEVICE_ACTIONS.contains(&t) || SERVER_ACTIONS.contains(&t)) {
        return Err("unsupported_action");
    }
    let mut rest = o.clone();
    rest.remove("type");
    Ok(Act { kind: t.to_string(), params: if rest.is_empty() { Value::Null } else { Value::Object(rest) } })
}

impl Compiled {
    /// `verified` MUST come from `verify_rule_set`; `lists` are the caller's decrypted/preset lists keyed by list id.
    pub fn compile(verified: &Verified, lists: &Lists) -> Result<Compiled, CompileError> {
        Self::compile_body(&verified.body, &verified.hash, verified.engine_too_old, lists)
    }

    /// Compile an already-trusted body. Only call this on a body that came out of `verify_rule_set` (or in tests).
    pub fn compile_body(body: &RuleSetBody, hash: &str, engine_too_old: bool, lists: &Lists) -> Result<Compiled, CompileError> {
        if body.rules.len() > limits::MAX_RULES {
            return Err(CompileError::Limit(format!("more than {} rules", limits::MAX_RULES)));
        }
        if body.lists.len() > limits::MAX_LISTS {
            return Err(CompileError::Limit(format!("more than {} lists", limits::MAX_LISTS)));
        }
        let mut cx = BuildCtx { decls: &body.lists, lists, regex_count: 0 };
        let mut rules = Vec::with_capacity(body.rules.len());
        let mut warnings = Vec::new();
        for r in &body.rules {
            if r.id.chars().count() > limits::MAX_ID_CHARS || r.id.is_empty() {
                return Err(CompileError::Limit("rule id must be 1..128 characters".into()));
            }
            if r.explanation.as_ref().map_or(false, |e| e.chars().count() > limits::MAX_EXPLANATION_CHARS) {
                return Err(CompileError::Limit(format!("explanation longer than {} characters", limits::MAX_EXPLANATION_CHARS)));
            }
            let applies = {
                let list: Vec<&str> = if r.applies.is_empty() {
                    if r.kind == "auto_reply" { vec!["on_receipt"] } else { vec!["pre_send", "on_receipt", "verifier"] }
                } else {
                    r.applies.iter().map(String::as_str).collect()
                };
                [list.contains(&"pre_send"), list.contains(&"on_receipt"), list.contains(&"verifier")]
            };
            let mut conds = Vec::new();
            let mut actions = Vec::new();
            let mut unsupported: Option<&'static str> = None;
            for c in &r.conditions {
                match parse_cond(c) {
                    Ok(c) => conds.push(c),
                    Err(e) => unsupported = unsupported.or(Some(e)),
                }
            }
            for a in &r.actions {
                match parse_action(a) {
                    Ok(a) => actions.push(a),
                    Err(e) => unsupported = unsupported.or(Some(e)),
                }
            }
            // Capability gate.
            let tag = tag_for_kind(&r.kind);
            let requires_str = if r.requires.is_empty() {
                tag.map(|t| format!("{t}@1")).unwrap_or_else(|| format!("{}@1", r.kind))
            } else {
                r.requires.clone()
            };
            let mut gate: Option<&'static str> = None;
            match tag {
                None => gate = Some("unsupported_kind"),
                Some(t) => {
                    let (rt, rl) = requires_str.split_once('@').unwrap_or((requires_str.as_str(), "1"));
                    let level: u32 = rl.parse().unwrap_or(u32::MAX);
                    let max = CAPABILITIES.iter().find(|(n, _)| *n == rt).map(|(_, l)| *l);
                    if rt != t || max.is_none() {
                        gate = Some("unsupported_kind");
                    } else if level > max.unwrap() {
                        gate = Some("unsupported_level");
                    }
                }
            }
            let gate = gate.or(unsupported);
            let status = if let Some(reason) = gate {
                Status::Unsupported { reason, requires: requires_str }
            } else {
                match build(&r.kind, &r.params, &mut cx) {
                    Ok(m) => Status::Active(m),
                    Err(BuildErr::Invalid(e)) => {
                        warnings.push(format!("rule '{}' is invalid: {e}", r.id));
                        Status::Invalid(e)
                    }
                    Err(BuildErr::ListMissing) => {
                        warnings.push(format!("rule '{}': a list is missing or does not match its signed hash", r.id));
                        Status::ListMissing
                    }
                    Err(BuildErr::Limit(m)) => return Err(CompileError::Limit(m)),
                }
            };
            rules.push(CRule { meta: r.clone(), status, applies, conds, actions, test_only: r.mode == "test" });
        }
        Ok(Compiled { version: body.version, hash: hash.to_string(), engine_too_old, rules, warnings })
    }

    /// Does any rule need a newer engine (kind / level / condition / action unknown)?
    pub fn unsupported_rules(&self) -> Vec<(&str, &'static str)> {
        self.rules
            .iter()
            .filter_map(|r| match &r.status {
                Status::Unsupported { reason, .. } => Some((r.meta.id.as_str(), *reason)),
                _ => None,
            })
            .collect()
    }
}
