use std::io;
use std::sync::Mutex;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Exit {
    pub code: Option<i32>,
    pub signal: Option<i32>,
}
enum Authority {
    Live,
    Reaping,
    Reaped(Exit),
    Unknown,
}

/// The unreaped direct leader anchors this PID/PGID's identity. No other path
/// may waitpid it. Signals and authority invalidation/reap share one permit.
/// Linux termination also retains this anchor until session jobs have exited.
pub(super) struct Child {
    pid: i32,
    authority: Mutex<Authority>,
    #[cfg(target_os = "linux")]
    stopping: Mutex<Option<session::Session>>,
}
impl Child {
    pub fn new(pid: i32) -> Self {
        Self {
            pid,
            authority: Mutex::new(Authority::Live),
            #[cfg(target_os = "linux")]
            stopping: Mutex::new(None),
        }
    }
    /// A child taken over by an in-place upgrade; `exit` when it was already reaped.
    #[cfg(unix)]
    pub fn adopted(pid: i32, exit: Option<Exit>) -> Self {
        let child = Self::new(pid);
        match exit {
            None => child,
            Some(exit) => Self {
                authority: Mutex::new(Authority::Reaped(exit)),
                ..child
            },
        }
    }
    pub fn exit(&self) -> Option<Exit> {
        match *self.authority.lock().ok()? {
            Authority::Reaped(exit) => Some(exit),
            _ => None,
        }
    }
    pub fn reaped(&self) -> bool {
        self.authority
            .lock()
            .is_ok_and(|state| matches!(*state, Authority::Reaped(_)))
    }
    pub fn signal(&self, signal: i32) -> io::Result<()> {
        self.signal_with(|pid| {
            #[cfg(target_os = "linux")]
            if matches!(signal, libc::SIGTERM | libc::SIGKILL | libc::SIGHUP) {
                let mut stopping = self
                    .stopping
                    .lock()
                    .map_err(|_| io::Error::other("PTY session cleanup poisoned"))?;
                // Install the fence BEFORE fallible discovery/signalling. Failure
                // cannot turn a later direct-child reap into tree-exit evidence.
                return stopping
                    .get_or_insert_with(session::Session::new)
                    .signal(pid, signal);
            }
            // SAFETY: permit holds an unreaped, exclusively owned forkpty leader;
            // its positive PID cannot be reused until our serialized reap.
            if unsafe { libc::kill(-pid, signal) } == 0 {
                Ok(())
            } else {
                let error = io::Error::last_os_error();
                if error.raw_os_error() != Some(libc::ESRCH) {
                    return Err(error);
                }
                // forkpty may not have established the child's process group yet
                // on an early setup failure. The unreaped leader still anchors
                // the positive PID, so retain a direct-child cancellation path.
                // SAFETY: same exclusive live-child authority as the group call.
                if unsafe { libc::kill(pid, signal) } == 0 {
                    Ok(())
                } else {
                    let error = io::Error::last_os_error();
                    if error.raw_os_error() == Some(libc::ESRCH) {
                        Ok(())
                    } else {
                        Err(error)
                    }
                }
            }
        })
    }
    fn signal_with(&self, call: impl FnOnce(i32) -> io::Result<()>) -> io::Result<()> {
        let authority = self
            .authority
            .lock()
            .map_err(|_| io::Error::other("child authority poisoned"))?;
        match *authority {
            Authority::Live => call(self.pid),
            Authority::Reaped(_) => Ok(()), // Retained handles have no native authority.
            _ => Err(io::Error::other("child cleanup outcome unknown")),
        }
    }
    pub fn poll(&self) -> io::Result<Option<Exit>> {
        self.poll_with(|pid| {
            #[cfg(target_os = "linux")]
            {
                let mut stopping = self
                    .stopping
                    .lock()
                    .map_err(|_| io::Error::other("PTY session cleanup poisoned"))?;
                if stopping.is_none() {
                    if !session::leader_exited(pid)? {
                        // Do not race this observation with a reaping waitpid:
                        // the leader could exit/fork a final job between calls.
                        return Ok(None);
                    }
                    // Natural shell exit is not session completion either. Keep
                    // the SID anchor for surviving jobs and a later explicit Stop;
                    // observation mode never signals them. No /proc scan is needed
                    // on the ordinary running-shell polling path.
                    *stopping = Some(session::Session::new());
                }
                if let Some(stopping) = stopping.as_mut() {
                    match stopping.settled(pid) {
                        Ok(true) => {}
                        // Discovery/identity failure is explicitly NOT exit evidence.
                        // Retain the unreaped anchor and retry observation; callers'
                        // bounded Stop wait stays uncertain, with escalation available.
                        Ok(false) | Err(_) => return Ok(None),
                    }
                }
            }
            let mut status = 0;
            // SAFETY: this is the only reaper, under the same signal permit.
            // Authority is invalidated BEFORE waitpid can release/reuse the PID.
            let result = unsafe { libc::waitpid(pid, &mut status, libc::WNOHANG) };
            if result == 0 {
                return Ok(None);
            }
            if result == -1 {
                return Err(io::Error::last_os_error());
            }
            if result != pid {
                return Err(io::Error::other("unexpected direct-child wait identity"));
            }
            // A traced/stopped notification is not reap evidence. Only final
            // exit/signal status releases the leader's lifetime anchor.
            if !libc::WIFEXITED(status) && !libc::WIFSIGNALED(status) {
                return Ok(None);
            }
            Ok(Some(Exit {
                code: if libc::WIFEXITED(status) {
                    Some(libc::WEXITSTATUS(status))
                } else {
                    None
                },
                signal: if libc::WIFSIGNALED(status) {
                    Some(libc::WTERMSIG(status))
                } else {
                    None
                },
            }))
        })
    }
    pub(super) fn poll_with(
        &self,
        call: impl FnOnce(i32) -> io::Result<Option<Exit>>,
    ) -> io::Result<Option<Exit>> {
        let mut authority = self
            .authority
            .lock()
            .map_err(|_| io::Error::other("child authority poisoned"))?;
        match *authority {
            Authority::Reaped(exit) => return Ok(Some(exit)),
            Authority::Unknown | Authority::Reaping => {
                return Err(io::Error::other("child cleanup unknown"));
            }
            Authority::Live => {}
        }
        *authority = Authority::Reaping;
        match call(self.pid) {
            Ok(Some(exit)) => {
                *authority = Authority::Reaped(exit);
                Ok(Some(exit))
            }
            Ok(None) => {
                *authority = Authority::Live;
                Ok(None)
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {
                *authority = Authority::Live;
                Ok(None)
            }
            Err(error) => {
                *authority = Authority::Unknown;
                Err(error)
            }
        }
    }
}

#[cfg(test)]
#[path = "child.tests.rs"]
mod tests;

#[cfg(target_os = "linux")]
#[path = "child.session.rs"]
mod session;
