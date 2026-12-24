use super::*;
use std::{
    io::{Read, Write},
    sync::{
        Arc,
        atomic::{AtomicU32, Ordering},
    },
};
use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

fn event() -> io::Result<OwnedHandle> {
    // SAFETY: private unnamed manual-reset event; no inherited handles.
    owned(unsafe { CreateEventW(ptr::null(), 1, 0, ptr::null()) })
}

pub(in crate::supervisor::core) struct Stream {
    pipe: Arc<OwnedHandle>,
    stopped: Arc<OwnedHandle>,
    timeout: AtomicU32,
}
impl Stream {
    pub(super) fn new(pipe: OwnedHandle) -> io::Result<Self> {
        Ok(Self {
            pipe: Arc::new(pipe),
            stopped: Arc::new(event()?),
            timeout: AtomicU32::new(INFINITE),
        })
    }
    pub(in crate::supervisor::core) fn try_clone(&self) -> io::Result<Self> {
        Ok(Self {
            pipe: self.pipe.clone(),
            stopped: self.stopped.clone(),
            timeout: AtomicU32::new(self.timeout.load(Ordering::Relaxed)),
        })
    }
    pub(in crate::supervisor::core) fn set_read_timeout(
        &self,
        value: Option<Duration>,
    ) -> io::Result<()> {
        self.timeout.store(
            value.map_or(INFINITE, |d| {
                d.as_millis().clamp(1, u128::from(INFINITE - 1)) as u32
            }),
            Ordering::Relaxed,
        );
        Ok(())
    }
    pub(in crate::supervisor::core) fn set_write_timeout(
        &self,
        value: Option<Duration>,
    ) -> io::Result<()> {
        self.set_read_timeout(value)
    }
    pub(in crate::supervisor::core) fn shutdown(
        &self,
        _both: std::net::Shutdown,
    ) -> io::Result<()> {
        // SAFETY: all clones retain this event; wakes both outstanding and future waits.
        if unsafe { SetEvent(self.stopped.as_raw_handle()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
    pub(super) fn accept(&self) -> io::Result<()> {
        self.operation(|handle, op| {
            // SAFETY: operation owns the handle and OVERLAPPED until settled.
            unsafe { ConnectNamedPipe(handle, op) }
        })
        .map(|_| ())
        .or_else(|e| {
            if e.raw_os_error() == Some(ERROR_PIPE_CONNECTED as i32) {
                Ok(())
            } else {
                Err(e)
            }
        })
    }
    fn operation(&self, start: impl FnOnce(HANDLE, *mut OVERLAPPED) -> i32) -> io::Result<usize> {
        let handle = self.pipe.as_raw_handle();
        let done = event()?;
        let waits = [self.stopped.as_raw_handle(), done.as_raw_handle()];
        // SAFETY: the stop event is shared with every outstanding operation. A
        // synchronously completing read/write must also observe prior shutdown.
        match unsafe { WaitForSingleObject(self.stopped.as_raw_handle(), 0) } {
            WAIT_OBJECT_0 => return Err(io::ErrorKind::BrokenPipe.into()),
            WAIT_TIMEOUT => (),
            _ => return Err(io::Error::last_os_error()),
        }
        let mut op = OVERLAPPED {
            hEvent: done.as_raw_handle(),
            ..Default::default()
        };
        let mut failure = None;
        if start(handle, &mut op) == 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(ERROR_IO_PENDING as i32) {
                return Err(error);
            }
            // SAFETY: both event handles stay live through the wait and completion.
            let wait = unsafe {
                WaitForMultipleObjects(2, waits.as_ptr(), 0, self.timeout.load(Ordering::Relaxed))
            };
            if wait != WAIT_OBJECT_0 + 1 {
                failure = Some(match wait {
                    WAIT_TIMEOUT => io::ErrorKind::TimedOut.into(),
                    WAIT_OBJECT_0 => io::ErrorKind::BrokenPipe.into(),
                    _ => io::Error::last_os_error(),
                });
                // SAFETY: cancel only this operation; completion can race cancellation.
                unsafe {
                    CancelIoEx(handle, &op);
                }
            }
        }
        let mut transferred = 0;
        // SAFETY: settle even after cancellation before the stack or caller's buffer goes away.
        // A racing successful write MUST report progress, never retry already delivered bytes.
        if unsafe { GetOverlappedResult(handle, &op, &mut transferred, 1) } == 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() == Some(ERROR_OPERATION_ABORTED as i32)
                && let Some(reason) = failure
            {
                return Err(reason);
            }
            return Err(error);
        }
        Ok(transferred as usize)
    }
}
impl Read for Stream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.operation(|handle, op| {
            // SAFETY: exclusive writable slice lives through operation settlement.
            unsafe {
                ReadFile(
                    handle,
                    buf.as_mut_ptr(),
                    buf.len().min(65536) as u32,
                    ptr::null_mut(),
                    op,
                )
            }
        })
        .or_else(|e| {
            if e.kind() == io::ErrorKind::BrokenPipe {
                Ok(0)
            } else {
                Err(e)
            }
        })
    }
}
impl Write for Stream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.operation(|handle, op| {
            // SAFETY: immutable bytes live through operation settlement.
            unsafe {
                WriteFile(
                    handle,
                    buf.as_ptr(),
                    buf.len().min(65536) as u32,
                    ptr::null_mut(),
                    op,
                )
            }
        })
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
