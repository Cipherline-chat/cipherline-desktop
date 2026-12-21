//! The near helper's stdin (`near_host.rs`): one writer thread fed by a bounded queue, so no caller ever blocks on pipe
//! IO, or holds the near lock across it. Lines go out whole, in the order queued. Dropping the writer closes the pipe
//! once the queue has drained. `tests/near_pipe.rs` compiles this file on its own (the host binary needs Windows).

use std::io::Write;
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use zeroize::Zeroizing;

/// Lines that may wait. A healthy helper never has more than a few; the commands are at most 64 KiB each.
pub const QUEUE_LINES: usize = 64;

#[derive(Debug, PartialEq, Eq)]
pub enum SendError {
    /// The reader stopped taking input.
    Full,
    /// A write failed earlier: the pipe is gone.
    Closed,
}

pub struct LineWriter {
    tx: SyncSender<Zeroizing<String>>,
}

impl LineWriter {
    /// `on_fail` runs on the writer thread if a write fails.
    pub fn spawn<W: Write + Send + 'static>(mut w: W, on_fail: impl FnOnce() + Send + 'static) -> std::io::Result<Self> {
        let (tx, rx) = sync_channel::<Zeroizing<String>>(QUEUE_LINES);
        std::thread::Builder::new().name("cl-near-in".into()).spawn(move || {
            while let Ok(line) = rx.recv() {
                if w.write_all(line.as_bytes()).and_then(|_| w.flush()).is_err() {
                    drop(rx); // later sends answer `Closed` before anyone hears of the failure
                    on_fail();
                    return;
                }
            }
        })?;
        Ok(LineWriter { tx })
    }

    /// Queue one line (newline included). Never blocks.
    pub fn send(&self, line: Zeroizing<String>) -> Result<(), SendError> {
        self.tx.try_send(line).map_err(|e| match e {
            TrySendError::Full(_) => SendError::Full,
            TrySendError::Disconnected(_) => SendError::Closed,
        })
    }
}
