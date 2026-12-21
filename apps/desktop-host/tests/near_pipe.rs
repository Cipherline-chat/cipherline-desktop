//! `src/near_pipe.rs`, the near helper's stdin writer, compiled on its own: `near_host.rs` belongs to the Windows binary.

#[path = "../src/near_pipe.rs"]
mod near_pipe;

use near_pipe::{LineWriter, SendError, QUEUE_LINES};
use std::io::{self, Write};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::time::Duration;
use zeroize::Zeroizing;

const WAIT: Duration = Duration::from_secs(10);

fn line(s: impl Into<String>) -> Zeroizing<String> {
    Zeroizing::new(s.into())
}

/// A pipe that takes one write per permit: with no permit it is full, as a wedged helper's is. Dropping the permit
/// sender breaks it.
struct Gated {
    entered: Sender<()>,
    permit: Receiver<()>,
    out: Sender<Vec<u8>>,
}

impl Write for Gated {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> {
        let _ = self.entered.send(());
        self.permit.recv().map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
        let _ = self.out.send(b.to_vec());
        Ok(b.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[allow(clippy::type_complexity)]
fn gated() -> (LineWriter, Receiver<()>, Sender<()>, Receiver<Vec<u8>>, Receiver<()>) {
    let (entered, in_write) = channel();
    let (allow, permit) = channel();
    let (out, written) = channel();
    let (fail, failed) = channel();
    let w = LineWriter::spawn(Gated { entered, permit, out }, move || {
        let _ = fail.send(());
    })
    .unwrap();
    (w, in_write, allow, written, failed)
}

#[test]
fn a_wedged_pipe_never_blocks_the_sender_and_order_is_kept() {
    let (w, in_write, allow, written, _failed) = gated();
    w.send(line("0\n")).unwrap();
    in_write.recv_timeout(WAIT).unwrap(); // the writer thread is now stuck in `write`
    for i in 1..=QUEUE_LINES {
        w.send(line(format!("{i}\n"))).unwrap();
    }
    assert_eq!(w.send(line("over\n")), Err(SendError::Full));
    drop(w); // closing still lets what was queued go out, then drops the pipe
    for _ in 0..=QUEUE_LINES {
        allow.send(()).unwrap();
    }
    for i in 0..=QUEUE_LINES {
        assert_eq!(written.recv_timeout(WAIT).unwrap(), format!("{i}\n").into_bytes());
    }
    assert!(written.recv_timeout(WAIT).is_err(), "nothing extra, and the pipe was dropped");
}

#[test]
fn a_failed_write_reports_once_and_closes() {
    let (w, in_write, allow, _written, failed) = gated();
    w.send(line("x\n")).unwrap();
    in_write.recv_timeout(WAIT).unwrap();
    drop(allow); // broken pipe
    failed.recv_timeout(WAIT).unwrap();
    assert_eq!(w.send(line("y\n")), Err(SendError::Closed));
}
