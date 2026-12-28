//! Keeps one stuck screen-capture method from taking the whole share with it (platform neutral, unit tested on any host).
//!
//! Why this exists (a member's report on 0.2.6-136, Windows 10 build 19044, 2026-12-25): every share "started, crashed,
//! restarted, crashed". Nothing crashed; the capture threads were waiting for each other for good:
//!
//!   * Windows 10 raises `FrameArrived` while it HOLDS the D3D11 device's multithread lock (others saw it in a debugger; the report's
//!     timings fit it and nothing else we know of). Our callback did all its work in there.
//!   * Hardware share: the callback waited (up to 10 s) for the encoder's thread to open an encoder on that same device. That thread needs the
//!     device lock, which the callback was holding. When the 10 s were over, the long-replaced capture method ended the session that had
//!     been running fine on the next method since second 3.
//!   * Normal share: the read-back thread took the lane and the share's output lock and then asked the device for the picture, while the
//!     next callback, holding the device, waited for the lane. The output lock never came free again, and since every method delivers through
//!     it, Desktop Duplication and GDI could not deliver a frame either. Three methods x 3 s later the share ended, was restarted, and again.
//!
//! The rules this module gives the Windows code in `share.rs`:
//!   1. `FrameArrived` only rings a [`Bell`]; everything that touches the GPU runs on the worker of [`spawn_frame_worker`].
//!   2. A method the supervisor replaced is retired ([`Health::retire`]): whatever it still does, it cannot end, re-announce or feed the share.
//!   3. Every step that can hang is named while it runs ([`Health::enter`]), so a report says WHERE it hung ([`Health::stuck_in`]).

use crate::capture_plan::Observed;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::mpsc::{sync_channel, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// A named piece of work that can hang.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Step {
    Idle = 0,
    /// Taking a captured picture: copy, scale, convert.
    Frame = 1,
    /// Waiting for a hardware encoder to open.
    Encoder = 2,
    /// Reading a finished picture back and handing it on.
    Readback = 3,
}

impl Step {
    pub fn name(self) -> &'static str {
        match self {
            Step::Idle => "idle",
            Step::Frame => "frame",
            Step::Encoder => "encoder",
            Step::Readback => "readback",
        }
    }
    fn from_u8(v: u8) -> Step {
        match v {
            1 => Step::Frame,
            2 => Step::Encoder,
            3 => Step::Readback,
            _ => Step::Idle,
        }
    }
}

/// A step still running after this long is stuck, not slow (the slowest healthy one is an encoder opening: 65 ms in the report above).
pub const STUCK_AFTER: Duration = Duration::from_millis(1500);

/// One method's health, written by its threads and read by the supervisor.
pub struct Health {
    pub started: Instant,
    frames: AtomicU64,
    arrived: AtomicU64,
    consecutive_errors: AtomicU64,
    last_frame_us: AtomicU64, // since `started`, +1; 0 = never
    pub fatal: AtomicBool,
    pub closed: AtomicBool,
    step: AtomicU8,
    step_since_us: AtomicU64,
    /// The first picture is owed from here on (moved forward when an encoder finishes opening: that wait is not the capture's).
    owed_from_us: AtomicU64,
    /// true once the supervisor replaced this method. A lock and not a flag: see [`Health::while_live`].
    retired: Mutex<bool>,
}

impl Health {
    #[allow(clippy::new_ret_no_self)]
    pub fn new() -> Arc<Self> {
        Arc::new(Health {
            started: Instant::now(),
            frames: AtomicU64::new(0),
            arrived: AtomicU64::new(0),
            consecutive_errors: AtomicU64::new(0),
            last_frame_us: AtomicU64::new(0),
            fatal: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            step: AtomicU8::new(Step::Idle as u8),
            step_since_us: AtomicU64::new(0),
            owed_from_us: AtomicU64::new(0),
            retired: Mutex::new(false),
        })
    }

    fn now_us(&self) -> u64 {
        self.started.elapsed().as_micros() as u64
    }

    /// A picture went out.
    pub fn ok(&self) {
        self.frames.fetch_add(1, Ordering::SeqCst);
        self.consecutive_errors.store(0, Ordering::SeqCst);
        self.last_frame_us.store(self.now_us() + 1, Ordering::SeqCst);
    }

    /// A picture failed; returns how many in a row.
    pub fn err(&self) -> u64 {
        self.consecutive_errors.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// Windows handed us a picture (it may still fail or hang on its way out).
    pub fn note_arrival(&self) {
        self.arrived.fetch_add(1, Ordering::SeqCst);
    }

    pub fn arrived(&self) -> u64 {
        self.arrived.load(Ordering::SeqCst)
    }

    pub fn observed(&self) -> Observed {
        let l = self.last_frame_us.load(Ordering::SeqCst);
        Observed {
            since_start: self.started.elapsed(),
            frames: self.frames.load(Ordering::SeqCst),
            consecutive_errors: self.consecutive_errors.load(Ordering::SeqCst),
            fatal: self.fatal.load(Ordering::SeqCst),
            last_frame_at: (l > 0).then(|| Duration::from_micros(l - 1)),
            opening_encoder: self.step.load(Ordering::SeqCst) == Step::Encoder as u8,
            owed_from: Duration::from_micros(self.owed_from_us.load(Ordering::SeqCst)),
        }
    }

    /// Name the work that starts now; the previous step is back when the guard goes.
    pub fn enter(&self, step: Step) -> StepGuard<'_> {
        let before = self.step.swap(step as u8, Ordering::SeqCst);
        self.step_since_us.store(self.now_us(), Ordering::SeqCst);
        StepGuard { health: self, step, before }
    }

    /// The step that has been running for longer than [`STUCK_AFTER`], if any.
    pub fn stuck_in(&self) -> Option<Step> {
        self.stuck_longer_than(STUCK_AFTER)
    }

    pub fn stuck_longer_than(&self, limit: Duration) -> Option<Step> {
        let s = Step::from_u8(self.step.load(Ordering::SeqCst));
        let since = Duration::from_micros(self.step_since_us.load(Ordering::SeqCst));
        (s != Step::Idle && self.started.elapsed().saturating_sub(since) >= limit).then_some(s)
    }

    /// The supervisor replaced this method: from here on nothing it does reaches the share.
    pub fn retire(&self) {
        *self.retired.lock().unwrap_or_else(|e| e.into_inner()) = true;
    }

    pub fn retired(&self) -> bool {
        *self.retired.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Run `f` only if this method is still the share's own, and keep it so until `f` is done: `retire` waits for it, so the next method
    /// can never be announced first and then ended by this one. `f` must be short and must not wait for the GPU.
    pub fn while_live<R>(&self, f: impl FnOnce() -> R) -> Option<R> {
        let g = self.retired.lock().unwrap_or_else(|e| e.into_inner());
        (!*g).then(f)
    }
}

pub struct StepGuard<'a> {
    health: &'a Health,
    step: Step,
    before: u8,
}

impl Drop for StepGuard<'_> {
    fn drop(&mut self) {
        let now = self.health.now_us();
        if self.step == Step::Encoder {
            self.health.owed_from_us.store(now, Ordering::SeqCst);
        }
        self.health.step_since_us.store(now, Ordering::SeqCst);
        self.health.step.store(self.before, Ordering::SeqCst);
    }
}

// ── The hand-off ──────────────────────────────────────────────────────────

/// What the capture callback holds. Ringing never waits, whatever the worker is doing: a ring while one is pending is the same ring.
pub struct Bell(SyncSender<()>);

impl Bell {
    pub fn ring(&self) {
        let _ = self.0.try_send(());
    }
}

/// The worker's side of a capture method.
pub trait FrameWork: Send + 'static {
    /// Take one waiting picture and process it. false = none is waiting.
    fn take_frame(&mut self) -> bool;
    /// Send what is finished; returns how long the worker may sleep if nobody rings.
    fn tick(&mut self) -> Duration;
}

/// Pictures taken on one ring before the finished ones are sent (a frame pool holds two).
pub const FRAMES_PER_RING: usize = 4;

/// The thread that owns everything of a capture method that touches the GPU. Ends when `stop` is set (seen within `tick`'s sleep) or when
/// the [`Bell`] is dropped.
pub fn spawn_frame_worker<W: FrameWork>(name: &str, stop: Arc<AtomicBool>, on_start: fn(), mut work: W) -> std::io::Result<Bell> {
    let (tx, rx) = sync_channel::<()>(1);
    std::thread::Builder::new().name(name.into()).spawn(move || {
        on_start();
        let mut wait = Duration::from_millis(200);
        loop {
            if let Err(RecvTimeoutError::Disconnected) = rx.recv_timeout(wait) {
                break;
            }
            let mut taken = 0;
            while taken < FRAMES_PER_RING {
                if stop.load(Ordering::SeqCst) {
                    return;
                }
                if !work.take_frame() {
                    break;
                }
                taken += 1;
            }
            if stop.load(Ordering::SeqCst) {
                return;
            }
            wait = work.tick();
            if taken == FRAMES_PER_RING {
                wait = Duration::ZERO; // more may be waiting, and their ring is already used up
            }
        }
    })?;
    Ok(Bell(tx))
}

#[cfg(test)]
mod tests {
    //! A fake Windows 10: a device with one recursive lock (`ID3D11Multithread`) and a frame pool that raises its event with that lock held.
    //! The old wiring of `share.rs` is rebuilt on it and fails exactly as the report did; the new one, on the same fake, runs the real
    //! `Bell` / `spawn_frame_worker` / `Health` (and the real `share_encode::Shared` session) and delivers.
    use super::*;
    use crate::share_encode::{Out, Shared};
    use serde_json::Value;
    use std::collections::VecDeque;
    use std::sync::mpsc::channel;
    use std::sync::Condvar;
    use std::thread::{current, sleep, spawn, JoinHandle, ThreadId};

    const MS: fn(u64) -> Duration = Duration::from_millis;

    #[derive(Default)]
    struct Device {
        owner: Mutex<(Option<ThreadId>, u32)>,
        free: Condvar,
        /// Ends every wait at the end of a test, so that a proven deadlock does not leave threads behind.
        over: AtomicBool,
    }
    struct Held<'a>(&'a Device);
    impl Device {
        fn new() -> Arc<Device> {
            Arc::new(Device::default())
        }
        /// None only when the test is over.
        fn lock(&self) -> Option<Held<'_>> {
            let me = current().id();
            let mut g = self.owner.lock().unwrap();
            while g.0.is_some_and(|o| o != me) {
                if self.over.load(Ordering::SeqCst) {
                    return None;
                }
                g = self.free.wait_timeout(g, MS(5)).unwrap().0;
            }
            *g = (Some(me), g.1 + 1);
            Some(Held(self))
        }
        fn end(&self) {
            self.over.store(true, Ordering::SeqCst);
        }
    }
    impl Drop for Held<'_> {
        fn drop(&mut self) {
            let mut g = self.0.owner.lock().unwrap();
            g.1 -= 1;
            if g.1 == 0 {
                g.0 = None;
                self.0.free.notify_all();
            }
        }
    }

    /// The frame pool: two buffers, and a thread that raises the event for the waiting pictures one after the other WITHOUT letting the device
    /// go in between (the order in which the report's PC lost every time; with a gap it would be a race).
    struct Pool {
        waiting: Mutex<VecDeque<u32>>,
        stop: AtomicBool,
    }
    impl Pool {
        fn next(&self) -> Option<u32> {
            self.waiting.lock().unwrap().pop_front()
        }
        fn run(dev: &Arc<Device>, on_frame: impl Fn(&Pool) + Send + 'static) -> (Arc<Pool>, JoinHandle<()>) {
            let p = Arc::new(Pool { waiting: Mutex::new(VecDeque::new()), stop: AtomicBool::new(false) });
            let (dev, p2) = (dev.clone(), p.clone());
            let t = spawn(move || {
                let mut n = 0;
                while !p2.stop.load(Ordering::SeqCst) {
                    let Some(_held) = dev.lock() else { return };
                    for _ in 0..2 {
                        let mut w = p2.waiting.lock().unwrap();
                        if w.len() < 2 {
                            n += 1;
                            w.push_back(n);
                        }
                        drop(w);
                        on_frame(&p2);
                    }
                    drop(_held);
                    sleep(MS(2));
                }
            });
            (p, t)
        }
    }

    /// The encoder's thread needs the device to open; whoever asked waits up to `limit`.
    fn open_encoder(dev: &Arc<Device>, limit: Duration) -> Result<(), String> {
        let (tx, rx) = channel();
        let dev = dev.clone();
        spawn(move || {
            if let Some(_held) = dev.lock() {
                let _ = tx.send(());
            }
        });
        rx.recv_timeout(limit).map_err(|_| "encoder_open_timeout".to_string())
    }

    fn session() -> (Arc<Shared>, Arc<Mutex<Vec<String>>>) {
        let events = Arc::new(Mutex::new(Vec::new()));
        let e2 = events.clone();
        let sh = Shared::new(30, 8_000_000, Box::new(move |o| {
            if let Out::Event(v) = o {
                let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
                e2.lock().unwrap().push(format!("{} {}", s("event"), s("reason")).trim().to_string());
            }
        }));
        (Arc::new(sh), events)
    }

    fn wait_for(limit: Duration, mut done: impl FnMut() -> bool) -> bool {
        let t = Instant::now();
        while t.elapsed() < limit {
            if done() {
                return true;
            }
            sleep(MS(2));
        }
        done()
    }

    // ── The hardware share ──

    /// The report's first share. The first method opens its encoder; if it has not delivered after `FIRST`, the supervisor goes to a second
    /// method with a device of its own, whose encoder opens at once. Returns what the page was told.
    fn hardware_share(handoff: bool, retire: bool) -> Vec<String> {
        const FIRST: u64 = 250;
        const OPEN_LIMIT: u64 = 800;
        let dev = Device::new();
        let (sh, events) = session();
        let health = Health::new();
        let opened = Arc::new(AtomicBool::new(false));
        let submit = {
            let (dev, sh, health, opened) = (dev.clone(), sh.clone(), health.clone(), opened.clone());
            move || {
                if !opened.load(Ordering::SeqCst) && !sh.dead.load(Ordering::SeqCst) {
                    let r = {
                        let _step = health.enter(Step::Encoder);
                        open_encoder(&dev, MS(OPEN_LIMIT))
                    };
                    opened.store(true, Ordering::SeqCst);
                    let tell = || match &r {
                        Ok(()) => sh.format((640, 360), (640, 360), "first", ""),
                        Err(e) => sh.end(&format!("encoder_unavailable:{e}")),
                    };
                    if retire { health.while_live(tell); } else { tell() }
                    if r.is_err() { return; }
                }
                health.ok();
            }
        };
        let (pool, thread) = if handoff {
            struct Work<F>(Arc<Mutex<Option<Arc<Pool>>>>, F);
            impl<F: Fn() + Send + 'static> FrameWork for Work<F> {
                fn take_frame(&mut self) -> bool {
                    let p = self.0.lock().unwrap().clone();
                    let got = p.and_then(|p| p.next()).is_some();
                    if got { (self.1)(); }
                    got
                }
                fn tick(&mut self) -> Duration { MS(20) }
            }
            let slot = Arc::new(Mutex::new(None));
            let bell = spawn_frame_worker("test-worker", Arc::new(AtomicBool::new(false)), || {}, Work(slot.clone(), submit)).unwrap();
            let (p, t) = Pool::run(&dev, move |_| bell.ring());
            *slot.lock().unwrap() = Some(p.clone());
            (p, t)
        } else {
            Pool::run(&dev, move |p| if p.next().is_some() { submit() })
        };
        if !wait_for(MS(FIRST), || health.observed().frames > 0) {
            if retire { health.retire(); }
            let own = Device::new();
            open_encoder(&own, MS(OPEN_LIMIT)).unwrap();
            sh.format((640, 360), (640, 360), "second", "");
        }
        sleep(MS(OPEN_LIMIT + 100));
        pool.stop.store(true, Ordering::SeqCst);
        dev.end();
        thread.join().unwrap();
        let e = events.lock().unwrap().clone();
        e
    }

    #[test]
    fn the_old_way_ends_a_running_hardware_share_when_the_replaced_method_times_out() {
        // Word for word what the member's report holds: the share is announced (by the second method), runs, and is ended by the first.
        assert_eq!(hardware_share(false, false), ["format", "fatal encoder_unavailable:encoder_open_timeout"]);
    }

    #[test]
    fn with_the_worker_the_encoder_opens_and_nothing_ends_the_share() {
        assert_eq!(hardware_share(true, true), ["format"]);
    }

    #[test]
    fn a_replaced_method_cannot_end_the_share_even_if_it_hung() {
        assert_eq!(hardware_share(false, true), ["format"]);
    }

    // ── The normal share ──

    /// What every method of a share delivers through.
    type Sink = Arc<Mutex<Vec<&'static str>>>;

    #[test]
    fn the_old_way_blocks_every_method_of_a_normal_share() {
        let dev = Device::new();
        let sink: Sink = Arc::default();
        let lane = Arc::new(Mutex::new(()));
        let (kick, kicked) = channel::<()>();
        // The read-back thread as it was: lane, then the output, then the device (`Map`).
        let reader = {
            let (dev, sink, lane) = (dev.clone(), sink.clone(), lane.clone());
            spawn(move || {
                while kicked.recv().is_ok() {
                    let _lane = lane.lock().unwrap();
                    let mut out = sink.lock().unwrap();
                    let Some(_held) = dev.lock() else { return };
                    out.push("wgc");
                }
            })
        };
        let (pool, thread) = {
            let lane = lane.clone();
            Pool::run(&dev, move |p| {
                if p.next().is_some() {
                    {
                        let _lane = lane.lock().unwrap();
                        let _ = kick.send(());
                    }
                    sleep(MS(10)); // the rest of the callback: the read-back thread gets the lane first, as it did on that PC
                }
            })
        };
        // GDI, three seconds later on the real thing: nothing wrong with it, and it cannot hand on a single picture.
        sleep(MS(100));
        assert!(!wait_for(MS(300), || sink.try_lock().is_ok()), "the output never comes free");
        pool.stop.store(true, Ordering::SeqCst);
        dev.end();
        thread.join().unwrap();
        reader.join().unwrap();
        assert!(sink.lock().unwrap().is_empty(), "not one picture");
    }

    /// The new wiring of a method: everything on the worker, the output taken only once the device has answered.
    struct Lane {
        dev: Arc<Device>,
        pool: Arc<Mutex<Option<Arc<Pool>>>>,
        sink: Sink,
        health: Arc<Health>,
        finished: u32,
    }
    impl FrameWork for Lane {
        fn take_frame(&mut self) -> bool {
            let p = self.pool.lock().unwrap().clone();
            if p.and_then(|p| p.next()).is_none() {
                return false;
            }
            self.health.note_arrival();
            let _step = self.health.enter(Step::Frame);
            if self.dev.lock().is_some() {
                self.finished += 1;
            }
            true
        }
        fn tick(&mut self) -> Duration {
            let _step = self.health.enter(Step::Readback);
            while self.finished > 0 {
                self.finished -= 1;
                if self.dev.lock().is_none() {
                    return MS(20);
                }
                let mut out = self.sink.lock().unwrap();
                if self.health.while_live(|| out.push("wgc")).is_some() {
                    self.health.ok();
                }
            }
            MS(20)
        }
    }
    fn start(dev: &Arc<Device>, sink: &Sink, stop: &Arc<AtomicBool>) -> (Arc<Health>, Arc<Pool>, JoinHandle<()>) {
        let health = Health::new();
        let slot = Arc::new(Mutex::new(None));
        let work = Lane { dev: dev.clone(), pool: slot.clone(), sink: sink.clone(), health: health.clone(), finished: 0 };
        let bell = spawn_frame_worker("test-worker", stop.clone(), || {}, work).unwrap();
        let (p, t) = Pool::run(dev, move |_| bell.ring());
        *slot.lock().unwrap() = Some(p.clone());
        (health, p, t)
    }

    #[test]
    fn with_the_worker_the_same_windows_delivers() {
        let (dev, sink, stop) = (Device::new(), Sink::default(), Arc::new(AtomicBool::new(false)));
        let (health, pool, thread) = start(&dev, &sink, &stop);
        assert!(wait_for(MS(3000), || health.observed().frames >= 50), "{} pictures", health.observed().frames);
        assert_eq!(health.stuck_longer_than(MS(1000)), None);
        pool.stop.store(true, Ordering::SeqCst);
        stop.store(true, Ordering::SeqCst);
        thread.join().unwrap();
        dev.end();
    }

    #[test]
    fn a_device_that_hangs_for_good_stops_its_own_method_only() {
        let (dev, sink, stop) = (Device::new(), Sink::default(), Arc::new(AtomicBool::new(false)));
        let (health, pool, thread) = start(&dev, &sink, &stop);
        assert!(wait_for(MS(3000), || health.observed().frames >= 1));
        // Another thread (a driver) takes the device and keeps it.
        let hold = Arc::new(AtomicBool::new(true));
        let (taken, has_it) = channel();
        let driver = {
            let (dev, hold) = (dev.clone(), hold.clone());
            spawn(move || {
                let _held = dev.lock();
                taken.send(()).unwrap();
                while hold.load(Ordering::SeqCst) {
                    sleep(MS(2));
                }
            })
        };
        has_it.recv().unwrap();
        // A picture that was already waiting (the pool's own thread is blocked now and brings no more): the worker gets stuck on it.
        pool.waiting.lock().unwrap().push_back(u32::MAX);
        assert!(wait_for(MS(3000), || health.stuck_longer_than(MS(50)).is_some()), "the report can name the step");
        health.retire();
        // The next method delivers through the same output, and the old one adds nothing, not even when the device comes back.
        sink.lock().unwrap().clear();
        for _ in 0..3 {
            assert!(wait_for(MS(500), || sink.try_lock().map(|mut o| o.push("gdi")).is_ok()));
        }
        hold.store(false, Ordering::SeqCst);
        driver.join().unwrap();
        sleep(MS(100));
        assert_eq!(*sink.lock().unwrap(), ["gdi"; 3]);
        pool.stop.store(true, Ordering::SeqCst);
        stop.store(true, Ordering::SeqCst);
        dev.end();
        thread.join().unwrap();
    }

    // ── The parts ──

    #[test]
    fn ringing_never_waits_and_the_worker_ends_with_the_bell() {
        struct Slow(Arc<AtomicU64>, Arc<AtomicBool>);
        impl FrameWork for Slow {
            fn take_frame(&mut self) -> bool { false }
            fn tick(&mut self) -> Duration {
                self.0.fetch_add(1, Ordering::SeqCst);
                sleep(MS(50));
                MS(5000)
            }
        }
        impl Drop for Slow {
            fn drop(&mut self) { self.1.store(true, Ordering::SeqCst); }
        }
        let (ticks, gone) = (Arc::new(AtomicU64::new(0)), Arc::new(AtomicBool::new(false)));
        let bell = spawn_frame_worker("test-worker", Arc::new(AtomicBool::new(false)), || {}, Slow(ticks.clone(), gone.clone())).unwrap();
        let t = Instant::now();
        for _ in 0..10_000 {
            bell.ring();
        }
        assert!(t.elapsed() < MS(50), "{:?}", t.elapsed());
        assert!(wait_for(MS(1000), || ticks.load(Ordering::SeqCst) >= 2), "a ring during the work is not lost");
        drop(bell);
        assert!(wait_for(MS(1000), || gone.load(Ordering::SeqCst)));
    }

    #[test]
    fn steps_nest_and_an_opened_encoder_moves_the_first_picture() {
        let h = Health::new();
        assert_eq!(h.stuck_longer_than(Duration::ZERO), None, "idle is not stuck");
        {
            let _frame = h.enter(Step::Frame);
            assert!(!h.observed().opening_encoder);
            {
                let _enc = h.enter(Step::Encoder);
                assert!(h.observed().opening_encoder);
                sleep(MS(20));
                assert_eq!(h.stuck_longer_than(MS(10)), Some(Step::Encoder));
            }
            assert!(!h.observed().opening_encoder);
            assert!(h.observed().owed_from >= MS(20));
            assert_eq!(h.stuck_longer_than(Duration::ZERO), Some(Step::Frame));
        }
        assert_eq!(h.stuck_longer_than(Duration::ZERO), None);
    }

    #[test]
    fn retiring_waits_for_what_is_being_said() {
        let h = Health::new();
        let said = Arc::new(AtomicBool::new(false));
        let t = {
            let (h, said) = (h.clone(), said.clone());
            let (tx, rx) = channel();
            let t = spawn(move || {
                h.while_live(|| {
                    tx.send(()).unwrap();
                    sleep(MS(50));
                    said.store(true, Ordering::SeqCst);
                })
            });
            rx.recv().unwrap();
            t
        };
        h.retire();
        assert!(said.load(Ordering::SeqCst), "retire came back in the middle of it");
        assert!(t.join().unwrap().is_some());
        assert_eq!(h.while_live(|| 1), None);
    }
}
