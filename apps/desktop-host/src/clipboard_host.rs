//! The one door to the Windows clipboard. Host actions run on a pool of threads, and two of them
//! reading at the same moment corrupts the heap: the process dies with no error, no dump and no
//! panic (reproduced 2026-12-24 with the same Win32 calls; coming back to the code boxes fired two
//! reads at once). Every use goes through `with`, so there is only ever one.

use std::sync::{Mutex, PoisonError};

static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

pub(crate) fn with<T>(f: impl FnOnce(&mut arboard::Clipboard) -> Result<T, arboard::Error>) -> Result<T, arboard::Error> {
    let _held = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    arboard::Clipboard::new().and_then(|mut c| f(&mut c))
}
