//! The model channel. The launcher connects to the caller's host named pipe and
//! gives the child two anonymous pipe ends: one it reads, one it writes. Two
//! copy threads relay between them. There is exactly one host connection per
//! launch, so concurrency is bounded at two threads. Stopping sets an event that
//! cancels any pending host I/O, so shutdown never waits on the host.

use std::fs::File;
use std::io::{self, Read, Write};
use std::os::windows::io::{AsHandle, AsRawHandle, OwnedHandle};
use std::ptr;
use std::sync::Arc;
use std::thread::JoinHandle;

use windows_sys::Win32::Foundation::{
    ERROR_IO_PENDING, ERROR_OPERATION_ABORTED, ERROR_PIPE_BUSY, GENERIC_READ, GENERIC_WRITE,
    HANDLE, WAIT_OBJECT_0,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FILE_FLAG_OVERLAPPED, FILE_SHARE_NONE, OPEN_EXISTING, ReadFile,
    SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT, WriteFile,
};
use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
use windows_sys::Win32::System::Pipes::{CreatePipe, WaitNamedPipeW};
use windows_sys::Win32::System::Threading::{
    CreateEventW, INFINITE, SetEvent, WaitForMultipleObjects,
};

use super::process::inheritable;
use super::sys::{check, io_code, last_error, owned, setup};
use crate::error::SandboxError;
use crate::plan::{ModelHandles, wide};

const PIPE_BUFFER: u32 = 64 * 1024;
const CHUNK: usize = 16 * 1024;
const BUSY_WAIT_MS: u32 = 5_000;

/// The child's ends, inheritable. Dropped by the launcher right after launch.
pub struct ChildEnds {
    pub reads: OwnedHandle,
    pub writes: OwnedHandle,
}

impl ChildEnds {
    pub fn handles(&self) -> ModelHandles {
        ModelHandles {
            child_reads: self.reads.as_raw_handle() as usize,
            child_writes: self.writes.as_raw_handle() as usize,
        }
    }
}

/// The launcher's side of the channel, ready before the child exists.
pub struct HostSide {
    host: OwnedHandle,
    to_child: OwnedHandle,
    from_child: OwnedHandle,
}

fn connect_host(name: &str) -> Result<OwnedHandle, SandboxError> {
    let wide_name = wide(name);
    let open = || {
        // SAFETY: NUL-terminated name; identification-level impersonation only,
        // so the host pipe server cannot act as this user.
        unsafe {
            CreateFileW(
                wide_name.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_NONE,
                ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
                ptr::null_mut(),
            )
        }
    };
    // SAFETY (both calls): CreateFileW returned the handle just now and nothing
    // else owns it.
    match unsafe { owned(open(), "model-pipe") } {
        Err(SandboxError::Setup { code, .. }) if code == ERROR_PIPE_BUSY => {
            // SAFETY: NUL-terminated name and a bounded timeout.
            check(
                unsafe { WaitNamedPipeW(wide_name.as_ptr(), BUSY_WAIT_MS) },
                "model-pipe",
            )?;
            unsafe { owned(open(), "model-pipe") }
        }
        other => other,
    }
}

pub fn anonymous_pipe() -> Result<(OwnedHandle, OwnedHandle), SandboxError> {
    let (mut read, mut write): (HANDLE, HANDLE) = (ptr::null_mut(), ptr::null_mut());
    // SAFETY: valid out-parameters; default (non-inheritable) security.
    check(
        unsafe { CreatePipe(&raw mut read, &raw mut write, ptr::null(), PIPE_BUFFER) },
        "model-channel",
    )?;
    // SAFETY: CreatePipe succeeded, so both handles are new and owned only here.
    let (read, write) = unsafe { (owned(read, "model-channel"), owned(write, "model-channel")) };
    Ok((read?, write?))
}

/// Connects to the host pipe and creates the child's pipe pair.
pub fn open(name: &str) -> Result<(ChildEnds, HostSide), SandboxError> {
    let host = connect_host(name)?;
    let (child_reads, to_child) = anonymous_pipe()?;
    let (from_child, child_writes) = anonymous_pipe()?;
    // Inheritable duplicates go to the child; the originals close here.
    let child = ChildEnds {
        reads: inheritable(child_reads.as_handle(), "model-channel")?,
        writes: inheritable(child_writes.as_handle(), "model-channel")?,
    };
    Ok((
        child,
        HostSide {
            host,
            to_child,
            from_child,
        },
    ))
}

/// One overlapped transfer on the host handle that a set `stop` event cancels.
fn host_io(
    host: HANDLE,
    event: &OwnedHandle,
    stop: HANDLE,
    buffer: *mut u8,
    length: u32,
    read: bool,
) -> io::Result<usize> {
    let mut overlapped = OVERLAPPED {
        hEvent: event.as_raw_handle(),
        ..OVERLAPPED::default()
    };
    // SAFETY: `buffer` holds `length` bytes and, like `overlapped`, stays alive
    // until GetOverlappedResult below has waited for the operation to finish.
    let started = unsafe {
        if read {
            ReadFile(host, buffer, length, ptr::null_mut(), &raw mut overlapped)
        } else {
            WriteFile(host, buffer, length, ptr::null_mut(), &raw mut overlapped)
        }
    };
    if started == 0 && last_error() != ERROR_IO_PENDING {
        return Err(io::Error::last_os_error());
    }
    let handles = [event.as_raw_handle(), stop];
    // SAFETY: two open event handles; waits for the I/O or for stop.
    let woke = unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, INFINITE) };
    let stopped = woke != WAIT_OBJECT_0;
    if stopped {
        // SAFETY: cancels only this operation; completion is awaited below.
        let _cancelled = unsafe { CancelIoEx(host, &raw const overlapped) };
    }
    let mut moved = 0u32;
    // SAFETY: waits until the operation has completed or been cancelled, after
    // which the kernel no longer touches `buffer` or `overlapped`.
    let finished = unsafe { GetOverlappedResult(host, &raw const overlapped, &raw mut moved, 1) };
    if finished == 0 {
        return Err(io::Error::last_os_error());
    }
    if stopped {
        return Err(io::Error::from_raw_os_error(ERROR_OPERATION_ABORTED as i32));
    }
    Ok(moved as usize)
}

fn event() -> io::Result<OwnedHandle> {
    // SAFETY: an unnamed manual-reset event, initially unsignalled, owned here.
    unsafe { owned(CreateEventW(ptr::null(), 1, 0, ptr::null()), "event") }
        .map_err(|_| io::Error::last_os_error())
}

/// Host to child: stops on host end-of-stream, child exit or `stop`.
fn downstream(host: &OwnedHandle, to_child: OwnedHandle, stop: HANDLE) -> io::Result<()> {
    let event = event()?;
    let mut child = File::from(to_child);
    let mut buffer = vec![0u8; CHUNK];
    loop {
        let read = host_io(
            host.as_raw_handle(),
            &event,
            stop,
            buffer.as_mut_ptr(),
            CHUNK as u32,
            true,
        )?;
        let Some(chunk) = buffer.get(..read).filter(|chunk| !chunk.is_empty()) else {
            return Ok(());
        };
        child.write_all(chunk)?;
    }
}

/// Child to host: stops when the child's write end closes (it exited) or `stop`.
fn upstream(host: &OwnedHandle, from_child: OwnedHandle, stop: HANDLE) -> io::Result<()> {
    let event = event()?;
    let mut child = File::from(from_child);
    let mut buffer = vec![0u8; CHUNK];
    loop {
        // A broken pipe (the child is gone) reads as end of stream.
        let read = child.read(&mut buffer)?;
        let Some(chunk) = buffer.get_mut(..read).filter(|chunk| !chunk.is_empty()) else {
            return Ok(());
        };
        let mut sent = 0usize;
        while let Some(rest) = chunk.get_mut(sent..).filter(|rest| !rest.is_empty()) {
            let length = rest.len() as u32;
            let wrote = host_io(
                host.as_raw_handle(),
                &event,
                stop,
                rest.as_mut_ptr(),
                length,
                false,
            )?;
            if wrote == 0 {
                return Err(io::Error::from(io::ErrorKind::WriteZero));
            }
            sent = sent.saturating_add(wrote);
        }
    }
}

/// The running relay. `stop` cancels pending host I/O and joins both threads.
pub struct Relay {
    stop: OwnedHandle,
    threads: Vec<JoinHandle<()>>,
}

/// Starts the relay threads. Call only after the child's ends are closed in the
/// launcher: `upstream` ends when the child's write end closes, so `stop` after
/// the child exited is bounded.
pub fn start(channel: HostSide) -> Result<Relay, SandboxError> {
    // SAFETY: an unnamed manual-reset event, initially unsignalled, owned here.
    let stop = unsafe { owned(CreateEventW(ptr::null(), 1, 0, ptr::null()), "model-relay") }?;
    let stop_raw = stop.as_raw_handle() as usize;
    let host = Arc::new(channel.host);
    let mut threads = Vec::with_capacity(2);
    let (down_host, up_host) = (Arc::clone(&host), host);
    let (to_child, from_child) = (channel.to_child, channel.from_child);
    let spawned = std::thread::Builder::new()
        .name("model-down".into())
        .spawn(move || {
            // The stop event outlives this thread: Relay::stop joins before closing it.
            let ended = downstream(&down_host, to_child, stop_raw as HANDLE);
            let _ended = ended;
        });
    threads.push(spawned.map_err(|error| setup("model-relay", io_code(&error)))?);
    let spawned = std::thread::Builder::new()
        .name("model-up".into())
        .spawn(move || {
            let ended = upstream(&up_host, from_child, stop_raw as HANDLE);
            let _ended = ended;
        });
    let relay = Relay { stop, threads };
    match spawned {
        Ok(thread) => {
            let mut relay = relay;
            relay.threads.push(thread);
            Ok(relay)
        }
        Err(error) => {
            relay.stop();
            Err(setup("model-relay", io_code(&error)))
        }
    }
}

impl Relay {
    pub fn stop(self) {
        // SAFETY: an open event handle owned by this relay.
        let _signalled = unsafe { SetEvent(self.stop.as_raw_handle()) };
        for thread in self.threads {
            // A panicked relay thread only lost its own direction.
            let _joined = thread.join();
        }
        drop(self.stop);
    }
}
