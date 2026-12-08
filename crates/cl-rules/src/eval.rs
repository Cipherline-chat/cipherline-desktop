//! `Compiled::evaluate`: the verdict function. Pure: no clock, no I/O, no randomness (the caller supplies `now`).

use crate::compile::*;
use crate::matchers::{Matcher, Prepared};
use crate::schema::*;

const PUNISH: &[&str] = &["timeout", "warn", "kick", "ban"];

fn default_text(kind: &str, detail: &str) -> String {
    match (kind, detail) {
        ("links", "invite") => "Invite links to other servers aren't allowed here.".into(),
        ("links", "denied_domain") => "Links to that site aren't allowed here.".into(),
        ("links", "idn_link") => "Links with look-alike characters aren't allowed here.".into(),
        ("links", _) => "Links aren't allowed here.".into(),
        ("keywords", _) => "That message includes a word that isn't allowed here.".into(),
        ("regex", _) => "That message matches a pattern that isn't allowed here.".into(),
        ("mentions", _) => "That message mentions too many people.".into(),
        ("caps", _) => "Please don't use that many capital letters.".into(),
        ("emoji", _) => "That message has too many emoji.".into(),
        ("duplicate", _) => "That message was already sent recently.".into(),
        ("attachments", "too_many_attachments") => "Too many attachments in one message.".into(),
        ("attachments", "attachment_too_big") => "That attachment is too large for this channel.".into(),
        ("attachments", _) => "That kind of attachment isn't allowed here.".into(),
        ("length", "too_short") => "That message is too short.".into(),
        ("length", "too_many_lines") | ("length", "too_many_blank_lines") => "That message has too many line breaks.".into(),
        ("length", _) => "That message is too long.".into(),
        _ => "That message isn't allowed here.".into(),
    }
}

fn scope_covers(s: &Scope, channel: &str) -> bool {
    match s.channels.as_str() {
        "include" => s.channel_ids.iter().any(|c| c == channel),
        "exclude" => !s.channel_ids.iter().any(|c| c == channel),
        _ => true,
    }
}

/// Missing facts never exempt anyone: a condition on something the caller could not supply passes.
fn conds_pass(conds: &[Cond], ctx: &Context) -> bool {
    let a = &ctx.author;
    conds.iter().all(|c| match c {
        Cond::HasRole { role, negate } => a.roles.iter().any(|r| r == role) != *negate,
        Cond::AccountAge { lt, secs, negate } => match a.account_created_at {
            Some(t) => ((ctx.now - t < *secs) == *lt) != *negate,
            None => true,
        },
        Cond::MemberAge { lt, secs, negate } => match a.member_joined_at {
            Some(t) => ((ctx.now - t < *secs) == *lt) != *negate,
            None => true,
        },
        Cond::Verified { value, negate } => match a.verified {
            Some(v) => (v == *value) != *negate,
            None => true,
        },
        Cond::HasAvatar { value, negate } => match a.has_avatar {
            Some(v) => (v == *value) != *negate,
            None => true,
        },
    })
}

fn clip_text(text: &str) -> (std::borrow::Cow<'_, str>, bool) {
    // Cheap pre-check: bytes >= chars, and the cap is in chars.
    if text.len() <= limits::MAX_EVAL_CHARS {
        return (text.into(), false);
    }
    let n = text.chars().count();
    if n <= limits::MAX_EVAL_CHARS {
        return (text.into(), false);
    }
    let half = limits::MAX_EVAL_CHARS / 2;
    let head: String = text.chars().take(half).collect();
    let tail_start = text.char_indices().nth(n - half).map(|(i, _)| i).unwrap_or(0);
    (format!("{head}\n{}", &text[tail_start..]).into(), true)
}

impl Compiled {
    pub fn evaluate(&self, ctx: &Context, msg: &Message, mode: EvalMode) -> Verdict {
        let (text, truncated) = clip_text(&msg.text);
        let prep = Prepared::new(&text, truncated, msg, ctx);
        let mi = match mode {
            EvalMode::PreSend => 0,
            EvalMode::OnReceipt => 1,
            EvalMode::Verifier => 2,
        };

        let mut hits: Vec<Hit> = vec![];
        let mut test_hits: Vec<Hit> = vec![];
        let mut fail_closed: Vec<FailClosedRule> = vec![];
        let mut skipped: Vec<Skipped> = vec![];
        let mut replies: Vec<Reply> = vec![];
        // (rule index, effect) for the rules that matched in mode "on"
        let mut effective: Vec<usize> = vec![];

        for (idx, r) in self.rules.iter().enumerate() {
            if !r.applies[mi] || !scope_covers(&r.meta.scope, &ctx.channel_id) {
                continue;
            }
            if r.meta.exempt_roles.iter().any(|x| ctx.author.roles.contains(x)) {
                continue;
            }
            if !conds_pass(&r.conds, ctx) {
                continue;
            }
            // For rules we cannot run, read the RAW actions: an action type we do not know might well be a block.
            let blocks = r.meta.actions.iter().any(|a| {
                let t = a.get("type").and_then(|t| t.as_str()).unwrap_or("");
                t == "block" || !(DEVICE_ACTIONS.contains(&t) || SERVER_ACTIONS.contains(&t))
            });
            match &r.status {
                Status::Unsupported { reason, requires } => {
                    if mode == EvalMode::PreSend && !r.test_only && !r.is_reply() && blocks {
                        fail_closed.push(FailClosedRule { rule_id: r.meta.id.clone(), reason: (*reason).into(), requires: requires.clone() });
                    } else {
                        skipped.push(Skipped { rule_id: r.meta.id.clone(), reason: "needs_update".into() });
                    }
                }
                Status::ListMissing => {
                    if mode == EvalMode::PreSend && !r.test_only && blocks {
                        fail_closed.push(FailClosedRule { rule_id: r.meta.id.clone(), reason: "list_unavailable".into(), requires: String::new() });
                    } else {
                        skipped.push(Skipped { rule_id: r.meta.id.clone(), reason: "list_missing".into() });
                    }
                }
                Status::Invalid(_) => skipped.push(Skipped { rule_id: r.meta.id.clone(), reason: "invalid".into() }),
                Status::Active(m) => {
                    if let Some(h) = m.run(&prep) {
                        let hit = Hit { rule_id: r.meta.id.clone(), detail: h.detail, spans: h.spans };
                        if r.test_only {
                            test_hits.push(hit);
                        } else {
                            if let Matcher::AutoReply { .. } = m {
                                if mode == EvalMode::OnReceipt {
                                    let (t, v, c) = m.reply().unwrap();
                                    replies.push(Reply { rule_id: r.meta.id.clone(), text: t.into(), visibility: v.into(), cooldown_secs: c });
                                }
                            } else {
                                effective.push(idx);
                            }
                            hits.push(hit);
                        }
                    }
                }
            }
        }

        // Behaviour of the matching (non-reply) rules. No actions at all = alert-only (never blocks).
        let behaves = |i: usize| -> (bool, bool, bool) {
            let r = &self.rules[i];
            if r.actions.is_empty() {
                return (false, false, true);
            }
            (r.has_action("block"), r.has_action("hide"), r.has_action("flag"))
        };

        let mut outcome = Outcome::Allow;
        let mut reason_rule: Option<usize> = None;
        match mode {
            EvalMode::PreSend => {
                if !fail_closed.is_empty() {
                    outcome = Outcome::FailClosed;
                } else if let Some(&i) = effective.iter().find(|&&i| behaves(i).0) {
                    outcome = Outcome::Block;
                    reason_rule = Some(i);
                } else if effective.iter().any(|&i| behaves(i).2) {
                    outcome = Outcome::Flag;
                }
            }
            EvalMode::OnReceipt | EvalMode::Verifier => {
                // M2: a receiver can only hide, flag, or ask a verifier. `block` means "hide" here.
                if let Some(&i) = effective.iter().find(|&&i| behaves(i).0 || behaves(i).1) {
                    outcome = Outcome::Hide;
                    reason_rule = Some(i);
                } else if effective.iter().any(|&i| behaves(i).2) {
                    outcome = Outcome::Flag;
                }
            }
        }
        // An oversize message whose middle was not scanned is never a free pass for receivers / verifiers.
        if truncated && mode != EvalMode::PreSend && outcome == Outcome::Allow {
            outcome = Outcome::Flag;
        }
        let alert = mode != EvalMode::PreSend && matches!(outcome, Outcome::Hide | Outcome::Flag);

        let reason = reason_rule.map(|i| {
            let r = &self.rules[i];
            let detail = hits.iter().find(|h| h.rule_id == r.meta.id).map(|h| h.detail.as_str()).unwrap_or("");
            Reason {
                rule_id: r.meta.id.clone(),
                rule_name: r.meta.name.clone(),
                kind: r.meta.kind.clone(),
                default_text: default_text(&r.meta.kind, detail),
                explanation: r.meta.explanation.clone().filter(|e| !e.trim().is_empty()),
            }
        });

        // Actions this mode may carry.
        let mut actions: Vec<ActionOut> = vec![];
        match mode {
            EvalMode::PreSend => {
                for &i in &effective {
                    if behaves(i).0 {
                        actions.push(ActionOut { rule_id: self.rules[i].meta.id.clone(), kind: "self_report".into(), params: serde_json::Value::Null });
                    }
                }
            }
            EvalMode::OnReceipt => {}
            EvalMode::Verifier => {
                let exempt = ctx.author.is_owner || ctx.author.is_admin;
                for &i in &effective {
                    for a in &self.rules[i].actions {
                        if !SERVER_ACTIONS.contains(&a.kind.as_str()) {
                            continue;
                        }
                        if exempt && PUNISH.contains(&a.kind.as_str()) {
                            continue;
                        }
                        if matches!(a.kind.as_str(), "kick" | "ban") && !ctx.allow_content_kick_ban {
                            continue;
                        }
                        let out = ActionOut { rule_id: self.rules[i].meta.id.clone(), kind: a.kind.clone(), params: a.params.clone() };
                        if !actions.contains(&out) {
                            actions.push(out);
                        }
                    }
                }
            }
        }

        Verdict {
            outcome,
            alert,
            reason,
            hits,
            test_hits,
            actions,
            replies,
            fail_closed,
            skipped,
            fingerprint: prep.fingerprint().map(str::to_string),
            truncated,
            rule_set_version: self.version,
        }
    }
}
