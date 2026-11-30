use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::Duration;

use bigbud_transfer::TransferError;

const MAX_CREDIT_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Default)]
struct FlowState {
    credit_bytes: u64,
    paused: bool,
    cancelled: bool,
}

#[derive(Clone, Default)]
pub struct TransferFlow {
    state: Arc<(Mutex<FlowState>, Condvar)>,
}

impl TransferFlow {
    pub fn with_initial_credit(credit_bytes: u64) -> Self {
        Self {
            state: Arc::new((
                Mutex::new(FlowState {
                    credit_bytes: credit_bytes.min(MAX_CREDIT_BYTES),
                    paused: false,
                    cancelled: false,
                }),
                Condvar::new(),
            )),
        }
    }

    pub fn grant(&self, bytes: u64) {
        let (lock, ready) = &*self.state;
        let mut state = lock.lock().unwrap_or_else(PoisonError::into_inner);
        state.credit_bytes = state
            .credit_bytes
            .saturating_add(bytes)
            .min(MAX_CREDIT_BYTES);
        ready.notify_all();
    }

    pub fn pause(&self) {
        let (lock, _) = &*self.state;
        lock.lock().unwrap_or_else(PoisonError::into_inner).paused = true;
    }

    pub fn resume(&self) {
        let (lock, ready) = &*self.state;
        lock.lock().unwrap_or_else(PoisonError::into_inner).paused = false;
        ready.notify_all();
    }

    pub fn cancel(&self) {
        let (lock, ready) = &*self.state;
        lock.lock()
            .unwrap_or_else(PoisonError::into_inner)
            .cancelled = true;
        ready.notify_all();
    }

    /// Waits at batch boundaries until literal-byte credit is available.
    pub fn acquire(&self, bytes: u64, cancelled: &AtomicBool) -> Result<(), TransferError> {
        if bytes == 0 {
            return Ok(());
        }
        if bytes > MAX_CREDIT_BYTES {
            return Err(TransferError::InvalidOperation);
        }
        let (lock, ready) = &*self.state;
        let mut state = lock.lock().unwrap_or_else(PoisonError::into_inner);
        loop {
            if state.cancelled || cancelled.load(Ordering::Acquire) {
                return Err(TransferError::Cancelled);
            }
            if !state.paused && state.credit_bytes >= bytes {
                state.credit_bytes -= bytes;
                return Ok(());
            }
            let (next, _) = ready
                .wait_timeout(state, Duration::from_millis(100))
                .unwrap_or_else(PoisonError::into_inner);
            state = next;
        }
    }
}
