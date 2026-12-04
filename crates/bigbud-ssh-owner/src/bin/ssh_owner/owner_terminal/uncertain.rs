//! A terminal start whose outcome is unknown, kept so the owner can later confirm the
//! child is gone (Phase 7 verification, item 3). The owner fences the target on such a
//! start; a confirmed reap through this record lifts the fence for that target only.

use super::{ErrorCode, POLL, PtyHandle, close, pending_cleanup_settled};
use std::cell::RefCell;
use std::sync::Arc;
use std::thread;
use std::time::Instant;

/// What is known about an unconfirmed start's child.
pub(crate) enum UncertainLaunch {
    /// The PTY child exists and its handle still fences it: reaping is confirmable.
    Child(Arc<PtyHandle>),
    /// Post-fork setup failed; the shared PTY cleanup registry owns the child.
    SetupCleanup,
}

impl UncertainLaunch {
    /// The child is confirmed gone (no signal is sent).
    pub(crate) fn settled(&self) -> bool {
        match self {
            Self::Child(handle) => handle.child_reaped(),
            Self::SetupCleanup => pending_cleanup_settled(),
        }
    }

    /// Terminates the child and waits, bounded, for a confirmed reap.
    pub(crate) fn reap(&self) -> bool {
        match self {
            Self::Child(handle) => close(handle).is_ok(),
            Self::SetupCleanup => {
                let deadline = PtyHandle::close_deadline();
                while !pending_cleanup_settled() {
                    let remaining = deadline.saturating_duration_since(Instant::now());
                    if remaining.is_zero() {
                        return false;
                    }
                    thread::sleep(remaining.min(POLL));
                }
                true
            }
        }
    }
}

/// A start whose post-fork setup failed: the shared PTY owner keeps the child in its
/// cleanup registry. Not retryable until settled; past the close bound the outcome is
/// unknown and the registry is recorded as this start's child.
pub(super) fn settle_failed_launch() -> ErrorCode {
    let deadline = PtyHandle::close_deadline();
    loop {
        if pending_cleanup_settled() {
            return ErrorCode::OwnerUnavailable;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            record(UncertainLaunch::SetupCleanup);
            return ErrorCode::OutcomeUnknown;
        }
        thread::sleep(remaining.min(POLL));
    }
}

thread_local! {
    // The owner serves its session on one thread: the start that just failed on this
    // thread left this record, and the owner takes it right after the failure.
    static LAST: RefCell<Option<UncertainLaunch>> = const { RefCell::new(None) };
}

pub(super) fn record(launch: UncertainLaunch) {
    LAST.with(|last| *last.borrow_mut() = Some(launch));
}

/// The record of the start that just ended `outcome_unknown` on this thread, if any.
pub(crate) fn take_uncertain_launch() -> Option<UncertainLaunch> {
    LAST.with(|last| last.borrow_mut().take())
}

/// `test-faults` builds only (a VM harness check, never in dev or release owners): when the owner's
/// state directory holds the one-shot marker, the start that just succeeded is reported
/// `outcome_unknown` with its child left running and recorded, as a real ambiguous start.
#[cfg(feature = "test-faults")]
pub(crate) fn fault_unknown_start(
    state_dir: Option<&std::path::Path>,
    lease: super::TerminalLease,
) -> Result<super::TerminalLease, ErrorCode> {
    const MARKER: &str = "fault-terminal-start-outcome-unknown";
    let Some(marker) = state_dir.map(|dir| dir.join(MARKER)) else {
        return Ok(lease);
    };
    if std::fs::remove_file(marker).is_err() {
        return Ok(lease);
    }
    record(UncertainLaunch::Child(Arc::clone(&lease.handle)));
    // The child keeps running: only the recorded handle can now confirm its reap.
    std::mem::forget(lease);
    Err(ErrorCode::OutcomeUnknown)
}
