use super::check;
use std::fs::File;
use std::io::{self, Write};
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::ptr;
use std::sync::mpsc;
use std::thread::JoinHandle;
use windows_sys::Win32::System::{Console::*, Pipes::*};

fn pipe() -> io::Result<(File, File)> {
    let mut read = ptr::null_mut();
    let mut write = ptr::null_mut();
    // SAFETY: distinct writable outputs; null security makes both ends non-inheritable.
    check(unsafe { CreatePipe(&mut read, &mut write, ptr::null(), 65536) })?;
    // SAFETY: successful CreatePipe transfers both distinct handles exactly once.
    Ok(unsafe { (File::from_raw_handle(read), File::from_raw_handle(write)) })
}

pub fn available(reader: &File) -> io::Result<u32> {
    let mut bytes = 0;
    // SAFETY: borrowed reader remains open. Only request the available byte count.
    check(unsafe {
        PeekNamedPipe(
            reader.as_raw_handle(),
            ptr::null_mut(),
            0,
            ptr::null_mut(),
            &mut bytes,
            ptr::null_mut(),
        )
    })?;
    Ok(bytes)
}

pub(super) fn write(writer: &mut File, bytes: &[u8]) -> io::Result<usize> {
    match writer.write(bytes) {
        // A nonblocking byte pipe accepts a prefix or zero when full. Let the
        // shared writer enforce its existing cancellation and delivery deadlines.
        Ok(0) => Err(io::ErrorKind::WouldBlock.into()),
        result => result,
    }
}

fn coord((cols, rows): (u16, u16)) -> COORD {
    let bound = |n: u16| n.clamp(1, i16::MAX as u16) as i16;
    COORD {
        X: bound(cols),
        Y: bound(rows),
    }
}

fn status(hr: i32) -> io::Result<()> {
    if hr < 0 {
        Err(io::Error::other(format!("ConPTY HRESULT {hr:#x}")))
    } else {
        Ok(())
    }
}

struct OwnedConsole(HPCON);
impl Drop for OwnedConsole {
    fn drop(&mut self) {
        // SAFETY: sole owner from successful creation, no outstanding resize or launch.
        unsafe { ClosePseudoConsole(self.0) };
    }
}

pub(super) struct Console {
    raw: HPCON,
    lease: Option<mpsc::Sender<()>>,
    closer: Option<JoinHandle<()>>,
}
impl Console {
    pub fn create(size: (u16, u16)) -> io::Result<(Self, File, File)> {
        let (input, writer) = pipe()?;
        let (reader, output) = pipe()?;
        // Only the host writer is nonblocking. ConPTY requires synchronous pipe ends.
        // SAFETY: live pipe, valid mode pointer, no optional output parameters.
        check(unsafe {
            SetNamedPipeHandleState(
                writer.as_raw_handle(),
                &PIPE_NOWAIT,
                ptr::null(),
                ptr::null(),
            )
        })?;
        let mut raw = 0;
        // SAFETY: both synchronous ends remain live through creation, raw is writable.
        status(unsafe {
            CreatePseudoConsole(
                coord(size),
                input.as_raw_handle(),
                output.as_raw_handle(),
                0,
                &mut raw,
            )
        })?;
        let owner = OwnedConsole(raw);
        drop((input, output));
        // Before Windows 11 24H2 ClosePseudoConsole can block flushing output.
        // Reserve its worker BEFORE launching. The reader continues draining until
        // EOF, and dropping the reader breaks the pipe on abandoned setup.
        let (lease, stop) = mpsc::channel();
        let closer = std::thread::Builder::new()
            .name("pty-console-close".into())
            .spawn(move || {
                let _disconnected = stop.recv(); // Only lease release wakes this worker.
                drop(owner);
            })?;
        Ok((
            Self {
                raw,
                lease: Some(lease),
                closer: Some(closer),
            },
            reader,
            writer,
        ))
    }
    pub fn raw(&self) -> HPCON {
        self.raw
    }
    pub fn resize(&self, size: (u16, u16)) -> io::Result<()> {
        if self.lease.is_none() {
            return Err(io::ErrorKind::BrokenPipe.into());
        }
        // SAFETY: lease keeps HPCON live; call is serialized against close.
        status(unsafe { ResizePseudoConsole(self.raw, coord(size)) })
    }
    pub fn close(&mut self) {
        drop(self.lease.take());
    }
    pub fn settled(&mut self) -> bool {
        if self
            .closer
            .as_ref()
            .is_some_and(|worker| !worker.is_finished())
        {
            return false;
        }
        self.closer
            .take()
            .is_none_or(|worker| worker.join().is_ok())
    }
}
impl Drop for Console {
    fn drop(&mut self) {
        self.close();
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(500);
        while !self.settled() {
            if std::time::Instant::now() >= deadline {
                eprintln!("PTY console close unconfirmed");
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }
}
