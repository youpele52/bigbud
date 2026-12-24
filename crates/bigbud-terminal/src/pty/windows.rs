use super::*;
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::sync::atomic::{AtomicBool, Ordering};
use windows_sys::Win32::{
    Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::{
        JobObjects::TerminateJobObject,
        Threading::{GetExitCodeProcess, WaitForSingleObject},
    },
};

#[path = "windows.console.rs"]
mod console;
#[path = "windows.environment.rs"]
mod environment;
#[path = "windows.process.rs"]
mod process;
pub(super) use console::available;

fn check(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[derive(Clone, Copy)]
pub(super) struct Exit {
    pub code: Option<i32>,
    pub signal: Option<i32>,
}

pub(super) struct Child {
    job: OwnedHandle,
    process: OwnedHandle,
    console: Mutex<console::Console>,
    exit: Mutex<Option<Exit>>,
    reaped: AtomicBool,
}
impl Child {
    pub fn job(&self) -> std::os::windows::io::BorrowedHandle<'_> {
        std::os::windows::io::AsHandle::as_handle(&self.job)
    }
    pub fn reaped(&self) -> bool {
        self.reaped.load(Ordering::Acquire)
    }
    pub fn settled(&self) -> bool {
        self.console.try_lock().is_ok_and(|mut c| c.settled())
    }
    pub fn close_console(&self) -> Result<(), PtyError> {
        self.console.lock().map_err(|_| poisoned())?.close();
        Ok(())
    }
    pub fn kill(&self) -> io::Result<()> {
        if self.reaped() {
            return Ok(());
        }
        // SAFETY: this unnamed job owns only this PTY's process tree.
        check(unsafe { TerminateJobObject(self.job.as_raw_handle(), 1) })
    }
    pub fn poll(&self) -> io::Result<Option<Exit>> {
        let mut exit = self
            .exit
            .lock()
            .map_err(|_| io::Error::other("PTY exit lock poisoned"))?;
        if exit.is_some() {
            return Ok(*exit);
        }
        // SAFETY: owned process handle remains valid throughout the nonblocking wait.
        match unsafe { WaitForSingleObject(self.process.as_raw_handle(), 0) } {
            WAIT_TIMEOUT => return Ok(None),
            WAIT_OBJECT_0 => {}
            _ => return Err(io::Error::last_os_error()),
        }
        let mut code = 0;
        // SAFETY: signaled process and valid output; even STILL_ACTIVE is now a real code.
        check(unsafe { GetExitCodeProcess(self.process.as_raw_handle(), &mut code) })?;
        if process::active(&self.job)? != 0 {
            self.kill()?;
            return Ok(None);
        }
        // A concurrent resize can itself require output to be drained.
        match self.console.try_lock() {
            Ok(mut console) => console.close(),
            Err(std::sync::TryLockError::WouldBlock) => return Ok(None),
            Err(_) => return Err(io::Error::other("PTY console lock poisoned")),
        }
        *exit = Some(Exit {
            code: Some(code as i32),
            signal: None,
        });
        self.reaped.store(true, Ordering::Release);
        Ok(*exit)
    }
}

impl PtyHandle {
    pub fn spawn_with_launch(
        id: String,
        cwd: &Path,
        shell: &str,
        args: &[String],
        size: (u16, u16),
        entries: &[(String, String)],
        local_launch: bool,
    ) -> Result<PtyJob, PtyError> {
        // Only a local desktop host may request ConPTY; never silently upgrade
        // a remote launch (including the legacy spawn entry point).
        if !local_launch {
            return Err(PtyError::Unsupported);
        }
        if id.is_empty() {
            return Err(PtyError::MissingId);
        }
        if shell.is_empty() {
            return Err(PtyError::MissingShell);
        }
        let mut reservation = cleanup::Reservation::reserve(&id).map_err(PtyError::Io)?;
        let env = environment::environment(entries).map_err(PtyError::Io)?;
        let job = process::job().map_err(PtyError::Io)?;
        let (console, reader, mut writer) = console::Console::create(size).map_err(PtyError::Io)?;
        let input = input::InputWriter::start(
            format!("{}/{}", console.raw(), id).into_bytes(),
            move |bytes| console::write(&mut writer, bytes),
        )
        .map_err(PtyError::Io)?;
        let (process, pid) =
            process::launch(&console, &job, cwd, shell, args, &env).map_err(PtyError::Io)?;
        let child = Arc::new(Child {
            process,
            job,
            console: Mutex::new(console),
            exit: Mutex::new(None),
            reaped: AtomicBool::new(false),
        });
        reservation.retain(child.clone()).map_err(PtyError::Io)?;
        let handle = Self::running(
            id,
            pid,
            child,
            LaunchOutcome::Unconfirmed(LaunchUnknown::ChannelClosed),
            input,
        );
        reservation.transfer();
        Ok(PtyJob { handle, reader })
    }
    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), PtyError> {
        self.inner
            .child
            .console
            .lock()
            .map_err(|_| poisoned())?
            .resize((cols, rows))
            .map_err(PtyError::Io)
    }
    pub fn terminate(&self) -> Result<(), PtyError> {
        self.inner.state.lock().map_err(|_| poisoned())?.state = PtyState::Closed;
        self.inner.input.cancel();
        self.inner.child.kill().map_err(PtyError::Io)?;
        self.inner.close_deadline.get_or_init(Self::close_deadline);
        Ok(())
    }
}

#[cfg(test)]
#[path = "windows.tests.rs"]
mod tests;
