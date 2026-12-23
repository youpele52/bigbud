//! Moving a PTY to the next program of an in-place upgrade. The process keeps its ID, so the
//! shell stays our child; only the master descriptor and this bookkeeping have to survive.

use super::freeze::Frozen;
use super::input::InputTransfer;
use super::*;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};

/// A PTY's state at the moment every terminal operation stopped.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PtyTransfer {
    pub id: String,
    pub pid: u32,
    pub state: PtyState,
    pub launch_outcome: LaunchOutcome,
    pub next_sequence: u64,
    pub first_retained_sequence: u64,
    pub retention_bytes: usize,
    pub output: Vec<PtyOutputChunk>,
    pub exit_code: Option<i32>,
    pub signal: Option<i32>,
    /// The child was reaped, but its exit was not delivered yet: `(code, signal)`.
    pub reaped: Option<(Option<i32>, Option<i32>)>,
    pub input: InputTransfer,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum TransferError {
    #[error("a terminal is closing")]
    Closing,
    #[error("terminal input is still being written")]
    InputPending,
    #[error("terminal state is unavailable")]
    Unavailable,
}

/// An adopted PTY. `reader` is absent once the exit was delivered.
pub struct AdoptedPty {
    pub handle: Arc<PtyHandle>,
    pub reader: Option<std::fs::File>,
}

impl PtyHandle {
    /// The transfer record and, while the shell may still run, its master descriptor.
    pub fn export(
        &self,
        _frozen: &Frozen<'_>,
    ) -> Result<(PtyTransfer, Option<RawFd>), TransferError> {
        let state = self
            .inner
            .state
            .lock()
            .map_err(|_| TransferError::Unavailable)?;
        let delivered = state.exit_code.is_some() || state.signal.is_some();
        if state.state == PtyState::Closed && !delivered {
            // The close escalation runs on this program's threads.
            return Err(TransferError::Closing);
        }
        let running = state.state == PtyState::Running;
        let master = if running {
            let master = self
                .inner
                .master
                .lock()
                .map_err(|_| TransferError::Unavailable)?;
            Some(
                master
                    .as_ref()
                    .ok_or(TransferError::Unavailable)?
                    .as_raw_fd(),
            )
        } else {
            None
        };
        let transfer = PtyTransfer {
            id: self.id.clone(),
            pid: self.pid,
            state: state.state,
            launch_outcome: self.inner.launch_outcome,
            next_sequence: state.next_sequence,
            first_retained_sequence: state.first_retained_sequence,
            retention_bytes: state.retention_bytes,
            output: state.output.iter().cloned().collect(),
            exit_code: state.exit_code,
            signal: state.signal,
            reaped: self.inner.child.exit().map(|exit| (exit.code, exit.signal)),
            input: self
                .inner
                .input
                .export()
                .ok_or(TransferError::InputPending)?,
        };
        Ok((transfer, master))
    }

    /// Rebuilds a PTY in the program that replaced the exporting one. Only that program may
    /// call this: `transfer.pid` must still be this process's own child.
    pub fn adopt(transfer: PtyTransfer, master: Option<OwnedFd>) -> Result<AdoptedPty, PtyError> {
        let invalid = |what| PtyError::Io(io::Error::new(io::ErrorKind::InvalidData, what));
        let running = transfer.state == PtyState::Running;
        if running != master.is_some() {
            return Err(invalid("PTY descriptor does not match its state"));
        }
        let pid = i32::try_from(transfer.pid).map_err(|_| invalid("PTY process ID"))?;
        let master = master
            .map(|fd| platform::adopt_master(fd, pid, transfer.reaped.is_some()))
            .transpose()
            .map_err(PtyError::Io)?;
        let exit = transfer
            .reaped
            .or((!running).then_some((transfer.exit_code, transfer.signal)))
            .map(|(code, signal)| child::Exit { code, signal });
        let child = Arc::new(child::Child::adopted(pid, exit));
        let (reader, mut input_fd) = match &master {
            Some(master) => (
                Some(master.try_clone().map_err(PtyError::Io)?),
                Some(master.try_clone().map_err(PtyError::Io)?),
            ),
            None => (None, None),
        };
        let input = input::InputWriter::adopt(transfer.input, move |bytes| match &mut input_fd {
            Some(fd) => std::io::Write::write(fd, bytes),
            None => Err(io::ErrorKind::BrokenPipe.into()),
        })
        .map_err(PtyError::Io)?;
        if !running {
            input.cancel();
        }
        let retained_bytes = transfer.output.iter().map(|chunk| chunk.bytes.len()).sum();
        let handle = Arc::new(Self {
            id: transfer.id,
            pid: transfer.pid,
            inner: Arc::new(PtyInner {
                master: Mutex::new(master),
                child,
                launch_outcome: transfer.launch_outcome,
                input,
                terminating: std::sync::atomic::AtomicBool::new(false),
                outcome_unknown: std::sync::atomic::AtomicBool::new(false),
                state: Mutex::new(PtyStateRecord {
                    state: transfer.state,
                    next_sequence: transfer.next_sequence,
                    first_retained_sequence: transfer.first_retained_sequence,
                    retained_bytes,
                    retention_bytes: transfer.retention_bytes,
                    output: transfer.output.into(),
                    exit_code: transfer.exit_code,
                    signal: transfer.signal,
                }),
            }),
        });
        Ok(AdoptedPty { handle, reader })
    }

    /// The terminal's current `(cols, rows)`, or `None` once the master is closed.
    pub fn window_size(&self) -> Option<(u16, u16)> {
        let master = self.inner.master.lock().ok()?;
        platform::window_size(master.as_ref()?).ok()
    }
}

/// Descriptors that stay open across `exec`. Holds the spawn gate, so no child started
/// meanwhile can inherit them; dropping it (the `exec` failed) protects them again.
pub struct InheritedDescriptors {
    descriptors: Vec<RawFd>,
    _gate: std::sync::MutexGuard<'static, ()>,
}

impl InheritedDescriptors {
    /// Every descriptor must stay open in this program until the guard is dropped.
    pub fn allow(descriptors: Vec<RawFd>) -> io::Result<Self> {
        let gate = crate::spawn_gate::lock()?;
        // Built first: a failure half way restores the descriptors already changed.
        let inherited = Self {
            descriptors,
            _gate: gate,
        };
        for fd in &inherited.descriptors {
            platform::set_cloexec(*fd, false)?;
        }
        Ok(inherited)
    }
}

impl Drop for InheritedDescriptors {
    fn drop(&mut self) {
        for fd in &self.descriptors {
            if let Err(error) = platform::set_cloexec(*fd, true) {
                eprintln!("terminal descriptor could not be protected again: {error}");
            }
        }
    }
}

/// Takes ownership of a descriptor number the previous program left open for this one.
/// Fails when it is not open. Each number may be claimed once.
pub fn claim_inherited(fd: RawFd) -> io::Result<OwnedFd> {
    if fd <= libc::STDERR_FILENO {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    platform::set_cloexec(fd, true)?;
    // SAFETY: the descriptor is open (fcntl succeeded). It was left open across exec for this
    // program only, and startup claims each recorded number once, before other work opens any.
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

#[cfg(test)]
#[path = "handle.transfer.tests.rs"]
mod tests;
