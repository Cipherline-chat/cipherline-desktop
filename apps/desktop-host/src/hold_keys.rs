//! The armed push-to-talk / push-to-mute keys, shared with the one poller thread. The poller sleeps on a condition
//! variable while nothing is armed instead of waking four times a second forever.

use std::sync::{Arc, Condvar, Mutex, MutexGuard};

/// One key combo: groups of virtual-key codes (see `hotkeys`).
pub type Groups = Arc<Vec<Vec<u16>>>;
pub type Slots = [Option<Groups>; crate::hotkeys::HOLD_SLOTS.len()];

pub struct HoldKeys {
    slots: Mutex<Slots>,
    armed: Condvar,
}

impl Default for HoldKeys {
    fn default() -> Self {
        Self::new()
    }
}

impl HoldKeys {
    pub const fn new() -> Self {
        HoldKeys { slots: Mutex::new([const { None }; crate::hotkeys::HOLD_SLOTS.len()]), armed: Condvar::new() }
    }

    fn lock(&self) -> MutexGuard<'_, Slots> {
        self.slots.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn set(&self, slot: usize, keys: Option<Vec<Vec<u16>>>) {
        self.lock()[slot] = keys.map(Arc::new);
        self.armed.notify_all();
    }

    /// Cheap: clones two reference counts.
    pub fn snapshot(&self) -> Slots {
        self.lock().clone()
    }

    /// Returns at once when a key is armed, otherwise blocks until one is.
    pub fn wait_until_armed(&self) {
        let _g = self.armed.wait_while(self.lock(), |s| s.iter().all(Option::is_none)).unwrap_or_else(|p| p.into_inner());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn parks_while_nothing_is_armed_and_wakes_on_arming() {
        let k = Arc::new(HoldKeys::new());
        let (tx, rx) = mpsc::channel();
        let k2 = k.clone();
        std::thread::spawn(move || {
            k2.wait_until_armed();
            tx.send(()).unwrap();
        });
        assert!(rx.recv_timeout(Duration::from_millis(100)).is_err(), "parked");
        k.set(0, None); // a disarm is not an arming
        assert!(rx.recv_timeout(Duration::from_millis(100)).is_err(), "still parked");
        k.set(1, Some(vec![vec![0x20]]));
        rx.recv_timeout(Duration::from_secs(5)).expect("woken");
        k.wait_until_armed(); // already armed: immediate
        assert!(k.snapshot()[1].is_some() && k.snapshot()[0].is_none());
    }
}
