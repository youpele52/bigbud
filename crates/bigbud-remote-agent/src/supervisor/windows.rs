use crate::inspect_local::control;
use std::{
    io,
    mem::size_of,
    os::windows::{
        ffi::OsStringExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    ptr,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::*,
    Security::SECURITY_ATTRIBUTES,
    Storage::FileSystem::*,
    System::{Pipes::*, Threading::*},
};
#[path = "windows.stream.rs"]
mod stream;
pub(super) use stream::Stream;

fn owned(raw: HANDLE) -> io::Result<OwnedHandle> {
    if raw.is_null() || raw == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: callers transfer a fresh, valid kernel handle exactly once.
    Ok(unsafe { OwnedHandle::from_raw_handle(raw) })
}

fn name(path: &Path) -> io::Result<Vec<u16>> {
    let value = path.to_str().ok_or(io::ErrorKind::InvalidInput)?;
    if !value
        .strip_prefix(r"\\.\pipe\bigbud-terminal-")
        .is_some_and(|id| id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid terminal pipe name",
        ));
    }
    Ok(value.encode_utf16().chain(Some(0)).collect())
}

fn create(name: &[u16], first: bool) -> io::Result<Stream> {
    let descriptor = control::pipe_descriptor()?;
    let attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor.0,
        bInheritHandle: 0,
    };
    // SAFETY: validated NUL-terminated name and owner-only descriptor live through creation.
    let pipe = owned(unsafe {
        CreateNamedPipeW(
            name.as_ptr(),
            PIPE_ACCESS_DUPLEX
                | FILE_FLAG_OVERLAPPED
                | if first {
                    FILE_FLAG_FIRST_PIPE_INSTANCE
                } else {
                    0
                },
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            PIPE_UNLIMITED_INSTANCES,
            65536,
            65536,
            5000,
            &attributes,
        )
    })?;
    Stream::new(pipe)
}

pub(super) struct Listener {
    name: Vec<u16>,
    next: Stream,
}
impl Listener {
    pub(super) fn bind(path: &Path) -> io::Result<Self> {
        let name = name(path)?;
        let next = create(&name, true)?;
        Ok(Self { name, next })
    }
    pub(super) fn incoming(mut self) -> impl Iterator<Item = io::Result<Stream>> {
        std::iter::from_fn(move || Some(self.accept()))
    }
    fn accept(&mut self) -> io::Result<Stream> {
        loop {
            let result = self.next.accept();
            // Never drop the last instance between clients, even on an early disconnect.
            let replacement = create(&self.name, false)?;
            let connected = std::mem::replace(&mut self.next, replacement);
            match result {
                Ok(()) => return Ok(connected),
                Err(e)
                    if matches!(
                        e.raw_os_error().map(|n| n as u32),
                        Some(ERROR_NO_DATA | ERROR_BROKEN_PIPE | ERROR_PIPE_NOT_CONNECTED)
                    ) =>
                {
                    continue;
                }
                Err(e) => return Err(e),
            }
        }
    }
}

pub(super) fn connect(path: &Path) -> io::Result<Stream> {
    // SAFETY: the pseudo handle is only borrowed for an image-name query.
    let expected = image_path(unsafe { GetCurrentProcess() })?;
    connect_expected(path, &expected)
}
fn connect_expected(path: &Path, expected: &Path) -> io::Result<Stream> {
    let name = name(path)?;
    let began = Instant::now();
    let pipe = loop {
        // SAFETY: validated local name; an unverified server may not impersonate the proxy.
        match owned(unsafe {
            CreateFileW(
                name.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                0,
                ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
                ptr::null_mut(),
            )
        }) {
            Ok(pipe) => break pipe,
            Err(e)
                if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32)
                    && began.elapsed() < Duration::from_secs(5) =>
            {
                // SAFETY: same live name; retry only opening, never replay requests.
                unsafe {
                    WaitNamedPipeW(name.as_ptr(), 100);
                }
            }
            Err(e) => return Err(e),
        }
    };
    verify(&pipe, expected)?;
    Stream::new(pipe)
}

fn verify(pipe: &OwnedHandle, expected: &Path) -> io::Result<()> {
    let mut pid = 0;
    // SAFETY: connected pipe and valid output storage. No bytes forwarded yet.
    if unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut pid) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: only query the server identified by the connected handle.
    let process = owned(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) })?;
    // Compare paths from the same API. Never open or canonicalize a path supplied
    // by an untrusted server (it may even point at a network share).
    if !control::same_account(process.as_raw_handle())?
        || image_path(process.as_raw_handle())? != expected
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "terminal pipe server identity rejected",
        ));
    }
    Ok(())
}

fn image_path(process: HANDLE) -> io::Result<PathBuf> {
    let mut buffer = vec![0u16; 32768];
    let mut size = buffer.len() as u32;
    // SAFETY: live process handle and writable buffer with capacity in wide characters.
    if unsafe { QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut size) } == 0 {
        return Err(io::Error::last_os_error());
    }
    buffer.truncate(size as usize);
    Ok(PathBuf::from(std::ffi::OsString::from_wide(&buffer)))
}

#[cfg(test)]
#[path = "windows.tests.rs"]
mod tests;
