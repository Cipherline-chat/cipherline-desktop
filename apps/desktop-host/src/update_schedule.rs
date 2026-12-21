//! When Next asks "is there a newer version?": a port of `electron/update-check-scheduler.ts`.
//!
//! Next used the schedule Electron dropped on 2026-10-12 ("the clients aren't checking for
//! updates"): one try 20 s after start, then a sleep of 4 h of process time. A failed first try
//! (start at login before the network is up) waited 4 h, sleep stopped the clock, and waking up
//! never triggered a check. Electron's schedule, which this follows:
//!   startup   5 s after start;
//!   interval  60 min of WALL CLOCK since the last attempt, looked at by a 30 s tick, so a
//!             sleep cannot make it late;
//!   resume    45 s after the machine wakes (a tick that comes far too late counts as a wake too);
//!   debounce  automatic checks at most one per 10 min (1 min after a failed one);
//!   manual    "Check now" / Retry always run.
//! One difference: Electron also checks when the network comes back (`net.isOnline`). Next has no
//! such signal, so after a FAILED attempt the tick retries with a growing wait (1, 2, 4, 8 then
//! every 15 min) until one succeeds. "Woke up, no wifi yet, wifi arrives" is then caught within a
//! minute or two, and a feed outage is not hammered by every client once a minute.
//!
//! Pure: the caller passes the wall clock (ms) and runs the check itself.

pub const STARTUP_DELAY_MS: u64 = 5_000;
pub const INTERVAL_MS: u64 = 60 * 60 * 1000;
pub const MIN_GAP_MS: u64 = 10 * 60 * 1000;
pub const ERROR_MIN_GAP_MS: u64 = 60 * 1000;
pub const ERROR_MAX_GAP_MS: u64 = 15 * 60 * 1000;
pub const RESUME_SETTLE_MS: u64 = 45_000;
pub const TICK_MS: u64 = 30_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    Startup,
    Interval,
    Resume,
    Retry,
}

impl Reason {
    pub fn as_str(self) -> &'static str {
        match self {
            Reason::Startup => "startup",
            Reason::Interval => "interval",
            Reason::Resume => "resume",
            Reason::Retry => "retry",
        }
    }
}

#[derive(Debug, Default)]
pub struct Schedule {
    started_at: u64,
    last_attempt: Option<u64>,
    /// Failed attempts in a row (0 = the last one worked).
    failures: u32,
    startup_done: bool,
    resume_at: Option<u64>,
    quiet_until: u64,
    last_tick: u64,
}

impl Schedule {
    pub fn new(now: u64) -> Self {
        Schedule { started_at: now, last_tick: now, ..Default::default() }
    }

    /// The machine woke up: one check after the settle delay, nothing automatic before it.
    pub fn note_resume(&mut self, now: u64) {
        self.resume_at = Some(now + RESUME_SETTLE_MS);
        self.quiet_until = now + RESUME_SETTLE_MS;
    }

    /// The wait after `failures` failed attempts in a row.
    pub fn error_gap(failures: u32) -> u64 {
        (ERROR_MIN_GAP_MS << failures.saturating_sub(1).min(4)).min(ERROR_MAX_GAP_MS)
    }

    /// Called every TICK_MS (and once at STARTUP_DELAY_MS). `blocked` = an automatic check must
    /// not run now (an update is already downloaded, or a check is running). Returns the check to
    /// start, if any; the caller then reports its outcome with `done`.
    pub fn tick(&mut self, now: u64, blocked: bool) -> Option<Reason> {
        // Timers do not run while the machine sleeps: a tick far later than expected is a wake.
        if now.saturating_sub(self.last_tick) > TICK_MS * 3 && self.resume_at.is_none() {
            self.note_resume(now);
        }
        self.last_tick = now;
        if !self.startup_done && now >= self.started_at + STARTUP_DELAY_MS {
            self.startup_done = true;
            // A skipped startup check still starts the clock (started_at), so the hourly one follows.
            return (!blocked).then(|| self.begin(now, Reason::Startup));
        }
        if let Some(at) = self.resume_at {
            if now >= at {
                self.resume_at = None;
                if !blocked && self.debounce_ok(now) {
                    return Some(self.begin(now, Reason::Resume));
                }
                return None;
            }
            return None;
        }
        if blocked || now < self.quiet_until {
            return None;
        }
        let since = self.last_attempt.unwrap_or(self.started_at);
        if self.failures > 0 {
            return (now.saturating_sub(since) >= Self::error_gap(self.failures)).then(|| self.begin(now, Reason::Retry));
        }
        (now.saturating_sub(since) >= INTERVAL_MS).then(|| self.begin(now, Reason::Interval))
    }

    fn debounce_ok(&self, now: u64) -> bool {
        let gap = if self.failures > 0 { ERROR_MIN_GAP_MS } else { MIN_GAP_MS };
        self.last_attempt.is_none_or(|t| now.saturating_sub(t) >= gap)
    }

    fn begin(&mut self, now: u64, r: Reason) -> Reason {
        self.last_attempt = Some(now);
        r
    }

    /// A manual check ("Check now", Retry) ran: it counts as an attempt too.
    pub fn manual(&mut self, now: u64) {
        self.last_attempt = Some(now);
    }

    /// The outcome of the check last started (automatic or manual).
    pub fn done(&mut self, ok: bool) {
        self.failures = if ok { 0 } else { self.failures.saturating_add(1) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: u64 = 1_000_000_000;

    /// Ticks from `from` to `to` every TICK_MS; returns the checks started (and reports `ok`).
    fn run(s: &mut Schedule, from: u64, to: u64, ok: bool) -> Vec<(u64, Reason)> {
        let mut out = vec![];
        let mut t = from;
        while t <= to {
            if let Some(r) = s.tick(t, false) {
                s.done(ok);
                out.push((t - T0, r));
            }
            t += TICK_MS;
        }
        out
    }

    #[test]
    fn startup_then_hourly_by_wall_clock() {
        let mut s = Schedule::new(T0);
        assert_eq!(s.tick(T0 + STARTUP_DELAY_MS, false), Some(Reason::Startup));
        s.done(true);
        let got = run(&mut s, T0 + STARTUP_DELAY_MS + TICK_MS, T0 + 3 * INTERVAL_MS, true);
        let reasons: Vec<_> = got.iter().map(|g| g.1).collect();
        assert_eq!(reasons, vec![Reason::Interval, Reason::Interval]);
        assert!(got[0].0 >= INTERVAL_MS && got[0].0 < INTERVAL_MS + STARTUP_DELAY_MS + TICK_MS);
    }

    #[test]
    fn a_failed_startup_is_retried_within_minutes_with_backoff() {
        let mut s = Schedule::new(T0);
        assert_eq!(s.tick(T0 + STARTUP_DELAY_MS, false), Some(Reason::Startup));
        s.done(false);
        let got = run(&mut s, T0 + STARTUP_DELAY_MS + TICK_MS, T0 + 60 * 60 * 1000, false);
        let gaps: Vec<u64> = std::iter::once((STARTUP_DELAY_MS, Reason::Startup)).chain(got.iter().copied()).collect::<Vec<_>>().windows(2).map(|w| w[1].0 - w[0].0).collect();
        // 1, 2, 4, 8, then 15-minute waits (rounded up to the tick).
        assert!(gaps[0] >= 60_000 && gaps[0] <= 90_000, "{gaps:?}");
        assert!(gaps[1] >= 120_000 && gaps[1] <= 150_000, "{gaps:?}");
        assert!(gaps[2] >= 240_000 && gaps[2] <= 270_000, "{gaps:?}");
        assert!(gaps[3] >= 480_000 && gaps[3] <= 510_000, "{gaps:?}");
        assert!(gaps[4..].iter().all(|g| *g >= ERROR_MAX_GAP_MS && *g <= ERROR_MAX_GAP_MS + TICK_MS), "{gaps:?}");
        // Recovery: back to the hourly clock.
        let t = T0 + 60 * 60 * 1000 + TICK_MS;
        let mut s2 = s;
        let first = run(&mut s2, t, t + 20 * 60 * 1000, true);
        assert_eq!(first.len(), 1, "one retry succeeds, then nothing for an hour: {first:?}");
    }

    #[test]
    fn wake_from_sleep_checks_after_the_settle_delay() {
        let mut s = Schedule::new(T0);
        s.tick(T0 + STARTUP_DELAY_MS, false);
        s.done(true);
        s.tick(T0 + STARTUP_DELAY_MS + TICK_MS, false);
        // Eight hours asleep: the next tick is late, which counts as a wake.
        let wake = T0 + 8 * INTERVAL_MS;
        assert_eq!(s.tick(wake, false), None, "nothing before the network settles");
        assert_eq!(s.tick(wake + TICK_MS, false), None);
        assert_eq!(s.tick(wake + 2 * TICK_MS, false), Some(Reason::Resume));
        s.done(true);
        assert_eq!(run(&mut s, wake + 3 * TICK_MS, wake + 30 * 60 * 1000, true), vec![]);
    }

    #[test]
    fn power_resume_signal_is_debounced_against_a_recent_check() {
        let mut s = Schedule::new(T0);
        s.tick(T0 + STARTUP_DELAY_MS, false);
        s.done(true);
        let t = T0 + STARTUP_DELAY_MS + TICK_MS;
        s.tick(t, false);
        s.note_resume(t);
        assert_eq!(s.tick(t + RESUME_SETTLE_MS, false), None, "a check ran under 10 minutes ago");
        // An hour on: the interval still runs.
        let got = run(&mut s, t + RESUME_SETTLE_MS + TICK_MS, T0 + INTERVAL_MS + 2 * TICK_MS, true);
        assert_eq!(got.len(), 1);
    }

    /// Ticks every TICK_MS from `from` to `to` with `blocked`; the first check started, if any.
    fn first(s: &mut Schedule, from: u64, to: u64, blocked: bool) -> Option<(u64, Reason)> {
        let mut t = from;
        while t <= to {
            if let Some(r) = s.tick(t, blocked) {
                return Some((t - T0, r));
            }
            t += TICK_MS;
        }
        None
    }

    #[test]
    fn blocked_skips_but_keeps_the_clock() {
        let mut s = Schedule::new(T0);
        assert_eq!(first(&mut s, T0 + STARTUP_DELAY_MS, T0 + INTERVAL_MS + TICK_MS, true), None, "an update is already downloaded");
        let (at, r) = first(&mut s, T0 + INTERVAL_MS + 2 * TICK_MS, T0 + 2 * INTERVAL_MS, false).unwrap();
        assert_eq!((at, r), (INTERVAL_MS + 2 * TICK_MS, Reason::Interval), "due since the hour passed: runs on the first unblocked tick");
    }

    #[test]
    fn manual_check_counts_as_the_attempt() {
        let mut s = Schedule::new(T0);
        s.tick(T0 + STARTUP_DELAY_MS, false);
        s.done(true);
        let manual_at = T0 + STARTUP_DELAY_MS + 60 * TICK_MS;
        assert_eq!(first(&mut s, T0 + STARTUP_DELAY_MS + TICK_MS, manual_at, false), None);
        s.manual(manual_at);
        s.done(true);
        let (at, r) = first(&mut s, manual_at + TICK_MS, manual_at + 2 * INTERVAL_MS, false).unwrap();
        assert_eq!(r, Reason::Interval);
        assert!(at + T0 >= manual_at + INTERVAL_MS && at + T0 < manual_at + INTERVAL_MS + TICK_MS, "the hour counts from the manual check");
    }

    #[test]
    fn error_gap_grows_and_caps() {
        assert_eq!(Schedule::error_gap(1), 60_000);
        assert_eq!(Schedule::error_gap(2), 120_000);
        assert_eq!(Schedule::error_gap(4), 480_000);
        assert_eq!(Schedule::error_gap(5), ERROR_MAX_GAP_MS);
        assert_eq!(Schedule::error_gap(50), ERROR_MAX_GAP_MS);
    }
}
