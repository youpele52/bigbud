use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::sync::MutexGuard;

/// Called while ALL production process spawns hold the same gate. On failure
/// the unprotected descriptor is closed before releasing that gate. Cleanup
/// ownership was reserved before fork and is separate from this short FD gate.
pub(super) fn configure_master(
    fd: i32,
    gate: MutexGuard<'static, ()>,
) -> io::Result<std::fs::File> {
    // SAFETY: successful forkpty transfers one owned valid master descriptor.
    let master = unsafe { std::fs::File::from_raw_fd(fd) };
    #[cfg(test)]
    tests::before_setup(fd)?;
    let setup = (|| {
        // SAFETY: master keeps fd valid; these fcntl calls only use integer flags.
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags == -1 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: exclusively owned live fd, serialized against every other spawn.
        if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } == -1 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: same descriptor; nonblocking applies to its reader/writer clones.
        if unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } == -1 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    })();
    if let Err(error) = setup {
        drop(master);
        drop(gate);
        return Err(error);
    }
    drop(gate);
    Ok(master)
}

/// Sets or clears close-on-exec. Clearing it is only safe under the spawn gate.
pub(super) fn set_cloexec(fd: RawFd, enabled: bool) -> io::Result<()> {
    let flags = if enabled { libc::FD_CLOEXEC } else { 0 };
    // SAFETY: fcntl with an integer flag; a closed descriptor only reports EBADF.
    if unsafe { libc::fcntl(fd, libc::F_SETFD, flags) } == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// The terminal's `(cols, rows)`; fails for a descriptor that is not a terminal.
pub(super) fn window_size(terminal: &impl AsRawFd) -> io::Result<(u16, u16)> {
    let mut window = libc::winsize {
        ws_row: 0,
        ws_col: 0,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    // SAFETY: a borrowed live descriptor and an exactly sized winsize for the call to fill.
    if unsafe { libc::ioctl(terminal.as_raw_fd(), libc::TIOCGWINSZ, &mut window) } == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok((window.ws_col, window.ws_row))
}

/// Checks that an inherited descriptor is a terminal master and `pid` is our own child.
pub(super) fn adopt_master(fd: OwnedFd, pid: i32, reaped: bool) -> io::Result<std::fs::File> {
    window_size(&fd)?;
    if !reaped {
        let id = libc::id_t::try_from(pid).map_err(io::Error::other)?;
        // SAFETY: siginfo_t is plain data; zeroed is a valid value for waitid to overwrite.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let options = libc::WEXITED | libc::WNOHANG | libc::WNOWAIT;
        // SAFETY: WNOWAIT only observes; it fails with ECHILD when `pid` is not our child.
        if unsafe { libc::waitid(libc::P_PID, id, &mut info, options) } == -1 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(fd.into())
}

#[cfg(test)]
#[path = "platform.tests.rs"]
mod tests;
