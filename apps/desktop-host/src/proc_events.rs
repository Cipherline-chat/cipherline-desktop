//! WebView2 process failures, the pure half: ports of Electron's `electron/gpu-restart.ts`
//! and `electron/crashLoopPolicy.ts`. The host maps WebView2's ProcessFailed into the
//! child-process-gone shapes these take (`process_host.rs`).
//!
//! `tests/fixtures/gpu_restart.json` holds Electron's own answers (`tools/gpu-restart-fixture.mjs`).

use serde_json::{json, Map, Value};

/// Chromium exits the GPU process with this code to recover from a lost D3D device.
pub const GPU_EXIT_ON_CONTEXT_LOST: i64 = 34;
/// 0xC000026B: a child killed by Windows logging off / shutting down.
pub const STATUS_DLL_INIT_FAILED_LOGOFF: i64 = -1_073_741_205;
pub const GPU_GONE_REASONS: [&str; 6] = ["crashed", "abnormal-exit", "killed", "oom", "launch-failed", "integrity-failure"];
pub const MAX_GPU_RESTART_SEQ: i64 = 1_000_000;
pub const GPU_RECOVERY_OUTCOMES: [&str; 3] = ["recovered", "restart_prompted", "not_in_call"];

fn as_int(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_f64().filter(|f| f.fract() == 0.0 && f.is_finite()).map(|f| f as i64))
}

/// `gpuRestartFromChildGone`: the `gpu:process-restarted` payload, or None.
pub fn gpu_restart_payload(details: &Value, seq: &Value, quitting: bool) -> Option<Value> {
    if quitting || details.get("exitCode").and_then(Value::as_f64) == Some(STATUS_DLL_INIT_FAILED_LOGOFF as f64) {
        return None;
    }
    if details.get("type").and_then(Value::as_str) != Some("GPU") {
        return None;
    }
    let reason = details.get("reason").and_then(Value::as_str).filter(|r| GPU_GONE_REASONS.contains(r))?;
    let seq = as_int(seq).filter(|s| (1..=MAX_GPU_RESTART_SEQ).contains(s))?;
    let exit = details.get("exitCode").and_then(Value::as_f64).filter(|f| f.is_finite()).map(|f| f.trunc() as i64);
    Some(json!({ "v": 1, "seq": seq, "reason": reason, "exit_code": exit, "ctx_lost": exit == Some(GPU_EXIT_ON_CONTEXT_LOST) }))
}

/// `parseGpuRecoveryReport`: exactly `{ seq, outcome }`, validated; anything else None.
pub fn parse_recovery_report(v: &Value) -> Option<(i64, &'static str)> {
    let o: &Map<String, Value> = v.as_object()?;
    if o.len() != 2 {
        return None;
    }
    let seq = o.get("seq").filter(|s| s.is_number()).and_then(as_int).filter(|s| (1..=MAX_GPU_RESTART_SEQ).contains(s))?;
    let outcome = o.get("outcome").and_then(Value::as_str)?;
    GPU_RECOVERY_OUTCOMES.iter().find(|x| **x == outcome).map(|x| (seq, *x))
}

/// `GpuRestartLedger`: seq numbering and which crash record each restart belongs to.
#[derive(Default)]
pub struct GpuRestartLedger {
    seq: i64,
    open: Vec<(i64, Option<String>)>,
}
impl GpuRestartLedger {
    pub fn next(&self) -> i64 {
        self.seq + 1
    }
    pub fn issued(&mut self, seq: i64, signature: Option<String>) {
        if seq != self.seq + 1 {
            return;
        }
        self.seq = seq;
        self.open.push((seq, signature));
        while self.open.len() > 8 {
            self.open.remove(0);
        }
    }
    pub fn resolve(&mut self, seq: i64) -> Option<Option<String>> {
        let i = self.open.iter().position(|(s, _)| *s == seq)?;
        Some(self.open.remove(i).1)
    }
}

/// `shouldGiveUpOnCrashLoop`: more than `threshold` crashes within `window_ms`.
pub fn should_give_up_on_crash_loop(ts: &mut Vec<f64>, now: f64, window_ms: f64, threshold: usize) -> bool {
    while ts.first().is_some_and(|&t| now - t > window_ms) {
        ts.remove(0);
    }
    ts.push(now);
    ts.len() > threshold
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_electron_gpu_restart_and_crash_loop() {
        let f: Value = serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/gpu_restart.json")).unwrap()).unwrap();
        let mut payloads = 0;
        for g in f["gone"].as_array().unwrap() {
            let mut d = g["d"].clone();
            if d["exitCode"] == "NaN" {
                d["exitCode"] = json!(f64::NAN);
            }
            let got = gpu_restart_payload(&d, &g["seq"], g["quitting"].as_bool().unwrap());
            assert_eq!(got.clone().unwrap_or(Value::Null), g["out"], "{g}");
            payloads += got.is_some() as usize;
        }
        assert!(payloads > 50);
        for r in f["reports"].as_array().unwrap() {
            let want = if r["out"].is_null() { None } else { Some((r["out"]["seq"].as_i64().unwrap(), r["out"]["outcome"].as_str().unwrap().to_owned())) };
            assert_eq!(parse_recovery_report(&r["r"]).map(|(s, o)| (s, o.to_owned())), want, "{}", r["r"]);
        }
        let mut ts = Vec::new();
        for s in f["loop"].as_array().unwrap() {
            assert_eq!(should_give_up_on_crash_loop(&mut ts, s["t"].as_f64().unwrap(), 60_000.0, 3), s["giveUp"].as_bool().unwrap(), "{s}");
        }
        let mut l = GpuRestartLedger::default();
        assert_eq!(l.next(), 1);
        l.issued(1, Some("sig".into()));
        l.issued(3, None); // out of order: ignored
        assert_eq!(l.next(), 2);
        assert_eq!(l.resolve(1), Some(Some("sig".into())));
        assert_eq!(l.resolve(1), None, "resolved once");
    }
}
