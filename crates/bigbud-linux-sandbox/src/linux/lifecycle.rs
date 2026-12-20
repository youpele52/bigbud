//! Process-tree lifetime: cancellation, parent death and reaping. A cancel that
//! arrives before the holder exists is remembered and acted on as soon as it does.

use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};

use super::sys::{check_int, errno};
use crate::error::SandboxError;

static HOLDER: AtomicI32 = AtomicI32::new(0);
static CANCELLED: AtomicBool = AtomicBool::new(false);

extern "C" fn cancel(_signal: libc::c_int) {
    CANCELLED.store(true, Ordering::SeqCst);
    let holder = HOLDER.load(Ordering::SeqCst);
    if holder > 0 {
        // SAFETY: kill is async-signal-safe and takes integers only.
        unsafe { libc::kill(holder, libc::SIGKILL) };
    }
}

/// Installs the cancel handlers. Call before forking the holder.
pub fn install_cancel() {
    for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
        // SAFETY: `cancel` only performs async-signal-safe work.
        unsafe { libc::signal(signal, cancel as *const () as libc::sighandler_t) };
    }
}

/// Records the holder; if a cancel already arrived, kills it at once.
pub fn set_holder(pid: libc::pid_t) {
    HOLDER.store(pid, Ordering::SeqCst);
    if CANCELLED.load(Ordering::SeqCst) {
        // SAFETY: integer-only kill of our own child.
        unsafe { libc::kill(pid, libc::SIGKILL) };
    }
}

pub fn clear_holder() {
    HOLDER.store(0, Ordering::SeqCst);
}

/// Waits for `pid`; returns its exit code, or 128 + signal if it was killed.
pub fn wait(pid: libc::pid_t) -> Result<i32, SandboxError> {
    let mut status = 0;
    loop {
        // SAFETY: `status` is a valid out-parameter.
        let result = unsafe { libc::waitpid(pid, &raw mut status, 0) };
        if result == pid {
            break;
        }
        if result == -1 && errno() != libc::EINTR {
            return Err(SandboxError::Setup {
                stage: "wait",
                errno: errno(),
            });
        }
    }
    if libc::WIFEXITED(status) {
        Ok(libc::WEXITSTATUS(status))
    } else {
        Ok(128 + libc::WTERMSIG(status))
    }
}

/// Arms the parent-death signal and fails if the parent is already gone.
pub fn die_with_parent(parent: libc::pid_t) -> Result<(), SandboxError> {
    arm_parent_death()?;
    // SAFETY: getppid has no failure mode.
    if unsafe { libc::getppid() } != parent {
        return Err(SandboxError::Setup {
            stage: "parent-exited",
            errno: libc::ESRCH,
        });
    }
    Ok(())
}

fn arm_parent_death() -> Result<(), SandboxError> {
    // SAFETY: integer-only prctl.
    check_int(
        unsafe { libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL, 0, 0, 0) },
        "parent-death-signal",
    )
    .map(|_| ())
}

/// A pipe whose write end only the holder keeps open. The agent's parent is
/// outside its pid namespace, so `getppid` cannot tell whether the holder died
/// before the parent-death signal was armed; a hung-up pipe can.
pub struct Alive {
    pub read: OwnedFd,
    pub write: OwnedFd,
}

pub fn alive_pipe() -> Result<Alive, SandboxError> {
    let mut fds = [0 as RawFd; 2];
    // SAFETY: `fds` is a valid two-element array for pipe2 to fill.
    check_int(
        unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC) },
        "alive-pipe",
    )?;
    // SAFETY: pipe2 succeeded; both descriptors are new and owned here.
    Ok(unsafe {
        Alive {
            read: OwnedFd::from_raw_fd(fds[0]),
            write: OwnedFd::from_raw_fd(fds[1]),
        }
    })
}

/// In the agent: arm the parent-death signal, then refuse to continue if the
/// holder already exited (its write end hung up).
pub fn agent_die_with_holder(alive: Alive) -> Result<(), SandboxError> {
    drop(alive.write);
    arm_parent_death()?;
    let mut poll = libc::pollfd {
        fd: alive.read.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    // SAFETY: one valid pollfd and a zero timeout.
    let ready = check_int(unsafe { libc::poll(&raw mut poll, 1, 0) }, "holder-alive")?;
    if ready > 0 && poll.revents & (libc::POLLHUP | libc::POLLERR) != 0 {
        return Err(SandboxError::Setup {
            stage: "holder-exited",
            errno: libc::ESRCH,
        });
    }
    Ok(())
}
