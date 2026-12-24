//! The process-wide pause an in-place host upgrade needs (terminal engine plan, Phase 3).
//!
//! Every operation that moves terminal bytes or changes a terminal's state holds a [`turn`]
//! while it runs. [`Pause`] stops new turns; [`Pause::try_freeze`] succeeds once none is
//! running. From then on nothing is read from or written to a terminal, and every chunk that
//! was read has been recorded. Dropping the [`Frozen`] guard lets everything continue, so a
//! refused upgrade needs no repair.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{PoisonError, RwLock, RwLockReadGuard, RwLockWriteGuard, TryLockError};
use std::time::Duration;

static GATE: RwLock<()> = RwLock::new(());
static PAUSED: AtomicBool = AtomicBool::new(false);

/// One terminal operation in progress. Nested turns are safe: a freeze only ever tries the
/// lock, so it never queues in front of a reader.
pub(super) fn turn() -> RwLockReadGuard<'static, ()> {
    while PAUSED.load(Ordering::Acquire) {
        std::thread::sleep(Duration::from_millis(1));
    }
    nested_turn()
}

/// A turn that does not wait for a pause to end. For control operations: they may run under a
/// lock the freezing thread needs, so they must not wait before the freeze is complete.
pub(super) fn nested_turn() -> RwLockReadGuard<'static, ()> {
    GATE.read().unwrap_or_else(PoisonError::into_inner)
}

/// Keeps terminal readers from starting another read. One owner at a time.
pub struct Pause(());

impl Pause {
    pub fn begin() -> Option<Self> {
        PAUSED
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self(()))
    }

    /// Succeeds when no terminal operation is running. Never waits, so the caller can release
    /// its own locks between attempts.
    pub fn try_freeze(&self) -> Option<Frozen<'_>> {
        match GATE.try_write() {
            Ok(gate) => Some(Frozen {
                _gate: gate,
                _pause: self,
            }),
            Err(TryLockError::Poisoned(poisoned)) => Some(Frozen {
                _gate: poisoned.into_inner(),
                _pause: self,
            }),
            Err(TryLockError::WouldBlock) => None,
        }
    }
}

impl Drop for Pause {
    fn drop(&mut self) {
        PAUSED.store(false, Ordering::Release);
    }
}

/// Proof that no terminal operation is running or can start.
pub struct Frozen<'a> {
    _gate: RwLockWriteGuard<'static, ()>,
    _pause: &'a Pause,
}
