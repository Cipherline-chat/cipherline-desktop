//! Performance log (Settings → Advanced): port of Electron's `electron/freeze-monitor.ts`.
//!
//! A bounded, in-memory, privacy-safe record of "the app stopped responding" moments,
//! kept in the HOST so it survives a page reload (the freeze you want is often the one
//! that made you reload). Not written to disk. Three rings so a chatty source can never
//! push the others out:
//! - stalls: the host UI thread blocked (`source: 'main'`), and page long tasks the
//!   page reports (`'renderer'`, re-validated here: a trust boundary);
//! - events: lifecycle moments (`'event'`), and the page's `call:*` breadcrumbs;
//! - metrics: per-process CPU/memory summaries (`'metrics'`).
//!
//! Labels and details are static, code-chosen words (LABEL_RE / DETAIL_RE): no message
//! content, ids or names can get in. A value that fails its pattern is dropped, never
//! coerced. `tests/fixtures/freeze.json` holds the real TS class's answers to 7,200
//! scripted operations (`tools/freeze-fixture.mjs`); the tests replay them.
//!
//! Not ported: V8 GC notes and per-handler sync timing (no JS heap in the host).

use serde_json::{json, Value};

pub const STALL_THRESHOLD_MS: f64 = 200.0;
pub const CAPTURE_STALL_THRESHOLD_MS: f64 = 100.0;
pub const CLOCK_JUMP_MS: f64 = 30_000.0;
pub const MAX_ENTRIES: usize = 300;
pub const MAX_EVENTS: usize = 300;
pub const MAX_METRICS: usize = 160;
pub const BREADCRUMB_MAX: usize = 20;
pub const BREADCRUMB_WINDOW_MS: f64 = 10_000.0;
const ACTIVITY_MEMORY_MS: f64 = 60_000.0;
const MAX_ACTIVITY_HISTORY: usize = 400;

/// `/^[a-z][a-z0-9_.:-]{0,63}$/i`
pub fn is_label(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 64 && b[0].is_ascii_alphabetic() && b[1..].iter().all(|&c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b':' | b'-'))
}

/// `/^[a-z0-9 _.:=%,/()+|-]{0,240}$/i`
pub fn is_detail(s: &str) -> bool {
    s.len() <= 240 && s.bytes().all(|c| c.is_ascii_alphanumeric() || b" _.:=%,/()+|-".contains(&c))
}

/// `/^call:[a-z][a-z0-9_]{0,39}$/` (case-sensitive)
fn is_breadcrumb_name(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("call:") else { return false };
    let b = rest.as_bytes();
    !b.is_empty() && b.len() <= 40 && b[0].is_ascii_lowercase() && b[1..].iter().all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
}

/// JS `Math.round` (halves round toward +infinity).
fn js_round(x: f64) -> f64 {
    let r = (x + 0.5).floor();
    if r == 0.0 { 0.0 } else { r }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub at: f64,
    pub source: &'static str,
    pub ms: f64,
    pub activity: String,
}

impl Entry {
    pub fn to_json(&self) -> Value {
        json!({ "at": self.at, "source": self.source, "ms": self.ms, "activity": self.activity })
    }
}

struct Span {
    id: u64,
    label: String,
    start: f64,
    end: Option<f64>,
}

#[derive(Default)]
pub struct FreezeMonitor {
    entries: Vec<Entry>,
    events: Vec<Entry>,
    metric_rows: Vec<Entry>,
    spans: Vec<Span>,
    next_span: u64,
    crumb_times: Vec<f64>,
    capture_until: f64,
}

fn push_capped(v: &mut Vec<Entry>, e: Entry, max: usize) {
    v.push(e);
    if v.len() > max {
        let n = v.len() - max;
        v.drain(..n);
    }
}

impl FreezeMonitor {
    /// Begin a named activity (an invalid label becomes "unlabelled"); pass the id to `end`.
    pub fn begin(&mut self, label: &str, now: f64) -> u64 {
        let label = if is_label(label) { label.to_owned() } else { "unlabelled".to_owned() };
        self.next_span += 1;
        self.spans.push(Span { id: self.next_span, label, start: now, end: None });
        let cutoff = now - ACTIVITY_MEMORY_MS;
        if self.spans.len() > MAX_ACTIVITY_HISTORY || self.spans.first().is_some_and(|s| s.end.is_some_and(|e| e < cutoff)) {
            self.spans.retain(|s| s.end.is_none_or(|e| e >= cutoff));
            let n = self.spans.len().saturating_sub(MAX_ACTIVITY_HISTORY);
            self.spans.drain(..n);
        }
        self.next_span
    }
    pub fn end(&mut self, id: u64, now: f64) {
        if let Some(s) = self.spans.iter_mut().find(|s| s.id == id && s.end.is_none()) {
            s.end = Some(now);
        }
    }

    /// Labels of activities that overlapped [from, to], most recent first (at most 4), or "idle".
    pub fn activity_during(&self, from: f64, to: f64) -> String {
        let mut out: Vec<&str> = Vec::new();
        for s in self.spans.iter().rev() {
            let end = s.end.unwrap_or(f64::INFINITY);
            if s.start <= to && end >= from && !out.contains(&s.label.as_str()) && out.len() < 4 {
                out.push(&s.label);
            }
        }
        if out.is_empty() { "idle".into() } else { out.join(", ") }
    }

    pub fn record(&mut self, e: Entry) {
        push_capped(&mut self.entries, e, MAX_ENTRIES);
    }

    /// `recordFromRenderer`: long-task rows from the page, every field re-validated.
    pub fn record_from_renderer(&mut self, rows: &Value) -> usize {
        let Some(rows) = rows.as_array() else { return 0 };
        let mut stored = 0;
        for r in rows.iter().take(50) {
            if !(r.is_object() || r.is_array()) {
                continue;
            }
            let (Some(at), Some(ms), Some(activity)) = (r.get("at").and_then(Value::as_f64), r.get("ms").and_then(Value::as_f64), r.get("activity").and_then(Value::as_str)) else { continue };
            if !at.is_finite() || !ms.is_finite() || !(0.0..=600_000.0).contains(&ms) || activity.encode_utf16().count() > 300 {
                continue;
            }
            if !activity.split(", ").all(|l| l == "idle" || is_label(l)) {
                continue;
            }
            self.record(Entry { at: js_round(at), source: "renderer", ms: js_round(ms), activity: activity.to_owned() });
            stored += 1;
        }
        stored
    }

    /// A lifecycle event: `name` a static label, `detail` static words (dropped if not).
    pub fn event(&mut self, name: &str, ms: f64, detail: Option<&str>, now: f64) {
        if !is_label(name) {
            return;
        }
        let detail = detail.filter(|d| is_detail(d));
        let ms = if ms.is_finite() && ms >= 0.0 { ms } else { 0.0 };
        let activity = match detail {
            Some(d) if !d.is_empty() => format!("{name} {d}"),
            _ => name.to_owned(),
        };
        push_capped(&mut self.events, Entry { at: now, source: "event", ms: js_round(ms), activity }, MAX_EVENTS);
    }

    /// A page `call:<kind>` breadcrumb; at most 20 per 10 s. Returns whether it was stored.
    pub fn breadcrumb(&mut self, name: &Value, detail: &Value, now: f64) -> bool {
        let Some(name) = name.as_str().filter(|n| is_breadcrumb_name(n)) else { return false };
        let d = detail.as_str().filter(|d| !d.is_empty());
        if d.is_some_and(|d| !is_detail(d)) {
            return false;
        }
        self.crumb_times.retain(|&x| now - x < BREADCRUMB_WINDOW_MS);
        if self.crumb_times.len() >= BREADCRUMB_MAX {
            return false;
        }
        self.crumb_times.push(now);
        self.event(name, 0.0, d, now);
        true
    }

    pub fn metrics(&mut self, summary: &str, now: f64) {
        if is_detail(summary) {
            push_capped(&mut self.metric_rows, Entry { at: now, source: "metrics", ms: 0.0, activity: summary.to_owned() }, MAX_METRICS);
        }
    }

    /// Newest first; stalls, events and metrics interleaved by time (stable for ties).
    pub fn snapshot(&self) -> Vec<Entry> {
        let mut all: Vec<Entry> = self.entries.iter().chain(&self.events).chain(&self.metric_rows).cloned().collect();
        all.sort_by(|a, b| b.at.partial_cmp(&a.at).unwrap_or(std::cmp::Ordering::Equal));
        all
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.events.clear();
        self.metric_rows.clear();
    }

    /// "Run a 60-second freeze capture": stalls count from 100 ms until it ends.
    pub fn start_capture(&mut self, ms: f64, now: f64) {
        self.capture_until = now + ms;
        self.event("capture:start", ms, None, now);
    }
    pub fn capture_active(&self, now: f64) -> bool {
        now < self.capture_until
    }

    /// One tick of the UI-thread watchdog: a 100 ms probe that ran `lag` ms late,
    /// due at `from`. Returns the stall length when one was recorded.
    pub fn loop_lag(&mut self, from: f64, lag: f64, now: f64) -> Option<f64> {
        let threshold = if self.capture_active(now) { CAPTURE_STALL_THRESHOLD_MS } else { STALL_THRESHOLD_MS };
        if lag >= CLOCK_JUMP_MS {
            self.event("main:loop-gap", lag, Some("sleep or suspended process"), now);
            None
        } else if lag >= threshold {
            let activity = self.activity_during(from, now);
            self.record(Entry { at: from, source: "main", ms: js_round(lag), activity });
            Some(lag)
        } else {
            None
        }
    }
}

/// One process for `summarize_metrics`.
pub struct ProcMetric {
    /// "Host" (this process) or WebView2's kind: Browser, Tab, GPU, Utility, Other.
    pub kind: &'static str,
    pub cpu_percent: f64,
    pub working_set_kb: u64,
    pub private_kb: Option<u64>,
}

/// `summarizeAppMetrics` (electron/lifecycle-diagnostics.ts): CPU and memory summed per
/// process type, e.g. `host 0.4% 38MB | browser 1.2% 95MB | tab(2) 3.0% 210MB | total 343MB private 280MB`.
pub fn summarize_metrics(ms: &[ProcMetric]) -> String {
    const ORDER: [&str; 5] = ["Host", "Browser", "Tab", "GPU", "Utility"];
    let mut by: Vec<(&str, usize, f64, u64)> = Vec::new();
    for m in ms {
        match by.iter_mut().find(|e| e.0 == m.kind) {
            Some(e) => {
                e.1 += 1;
                e.2 += if m.cpu_percent.is_finite() { m.cpu_percent } else { 0.0 };
                e.3 += m.working_set_kb;
            }
            None => by.push((m.kind, 1, if m.cpu_percent.is_finite() { m.cpu_percent } else { 0.0 }, m.working_set_kb)),
        }
    }
    by.sort_by(|a, b| {
        let ia = ORDER.iter().position(|k| *k == a.0).unwrap_or(99);
        let ib = ORDER.iter().position(|k| *k == b.0).unwrap_or(99);
        ia.cmp(&ib).then_with(|| a.0.cmp(b.0))
    });
    let mut total = 0u64;
    let parts: Vec<String> = by
        .iter()
        .map(|(k, n, cpu, kb)| {
            total += kb;
            let label = format!("{}{}", k.to_lowercase(), if *n > 1 { format!("({n})") } else { String::new() });
            format!("{label} {cpu:.1}% {}MB", (*kb as f64 / 1024.0).round() as u64)
        })
        .collect();
    let privs: Vec<u64> = ms.iter().filter_map(|m| m.private_kb).collect();
    let priv_part = if privs.is_empty() { String::new() } else { format!(" private {}MB", (privs.iter().sum::<u64>() as f64 / 1024.0).round() as u64) };
    format!("{} | total {}MB{priv_part}", parts.join(" | "), (total as f64 / 1024.0).round() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn num(v: &Value) -> f64 {
        v.as_f64().unwrap_or(f64::NAN)
    }

    #[test]
    fn replays_electron_freeze_monitor_fixture() {
        let scripts: Vec<Vec<Value>> =
            serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/freeze.json")).unwrap()).unwrap();
        let mut checked = 0;
        for (si, steps) in scripts.iter().enumerate() {
            let mut t = 1_000_000.0;
            let mut m = FreezeMonitor::default();
            for (i, st) in steps.iter().enumerate() {
                let op = st["op"].as_array().unwrap();
                let where_ = format!("script {si} step {i} {:?}", op[0]);
                match op[0].as_str().unwrap() {
                    "event" => {
                        let ms = if op[2].is_null() { 0.0 } else { num(&op[2]) };
                        m.event(op[1].as_str().unwrap(), ms, op[3].as_str(), t);
                    }
                    "recordFromRenderer" => assert_eq!(m.record_from_renderer(&op[1]) as u64, op[2].as_u64().unwrap(), "{where_}"),
                    "breadcrumb" => assert_eq!(m.breadcrumb(&op[1], &op[2], t), op[3].as_bool().unwrap(), "{where_}"),
                    "metrics" => m.metrics(op[1].as_str().unwrap(), t),
                    "startCapture" => m.start_capture(if op[1].is_null() { 60_000.0 } else { num(&op[1]) }, t),
                    "clear" => m.clear(),
                    "advance" => t += num(&op[1]),
                    o => panic!("unknown op {o}"),
                }
                assert_eq!(m.capture_active(t), st["captureActive"].as_bool().unwrap(), "{where_}: captureActive");
                let snap = m.snapshot();
                assert_eq!(snap.len() as u64, st["len"].as_u64().unwrap(), "{where_}: snapshot length");
                if let Some(want) = st.get("snapshot").and_then(Value::as_array) {
                    for (got, w) in snap.iter().zip(want) {
                        assert_eq!(got.at, num(&w["at"]), "{where_}: at");
                        assert_eq!(got.source, w["source"].as_str().unwrap(), "{where_}: source");
                        assert_eq!(got.ms, num(&w["ms"]), "{where_}: ms");
                        assert_eq!(got.activity, w["activity"].as_str().unwrap(), "{where_}: activity");
                    }
                    checked += 1;
                }
            }
        }
        assert!(checked >= 700, "only {checked} snapshots compared");
    }

    #[test]
    fn loop_watchdog_thresholds_and_activity() {
        let mut m = FreezeMonitor::default();
        assert_eq!(m.loop_lag(0.0, 150.0, 250.0), None, "150 ms is not a stall normally");
        let id = m.begin("ipc:share_start", 100.0);
        assert_eq!(m.loop_lag(100.0, 250.0, 350.0), Some(250.0));
        m.end(id, 400.0);
        m.start_capture(60_000.0, 500.0);
        assert_eq!(m.loop_lag(500.0, 150.0, 650.0), Some(150.0), "capture lowers the threshold to 100 ms");
        assert_eq!(m.loop_lag(700.0, 40_000.0, 40_800.0), None, "a sleep is an event, not a stall");
        let snap = m.snapshot();
        assert!(snap.iter().any(|e| e.source == "main" && e.ms == 250.0 && e.activity == "ipc:share_start"));
        assert!(snap.iter().any(|e| e.source == "main" && e.ms == 150.0 && e.activity == "idle"));
        assert!(snap.iter().any(|e| e.activity == "main:loop-gap sleep or suspended process"));
    }

    #[test]
    fn metrics_summary_shape() {
        let s = summarize_metrics(&[
            ProcMetric { kind: "Tab", cpu_percent: 2.0, working_set_kb: 100 * 1024, private_kb: Some(80 * 1024) },
            ProcMetric { kind: "Host", cpu_percent: 0.44, working_set_kb: 38 * 1024, private_kb: Some(20 * 1024) },
            ProcMetric { kind: "Tab", cpu_percent: 1.0, working_set_kb: 110 * 1024, private_kb: None },
            ProcMetric { kind: "Browser", cpu_percent: 1.2, working_set_kb: 95 * 1024, private_kb: None },
        ]);
        assert_eq!(s, "host 0.4% 38MB | browser 1.2% 95MB | tab(2) 3.0% 210MB | total 343MB private 100MB");
        assert!(is_detail(&s));
    }
}
