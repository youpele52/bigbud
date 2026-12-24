//! The probe's own model channel: a host named pipe that echoes one connection.
//! It runs on a thread owned by the probing launcher and is woken and joined
//! before the verdict is printed.

use std::fs::File;
use std::io::{Read, Write};
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::thread::JoinHandle;

use windows_sys::Win32::Foundation::{ERROR_PIPE_CONNECTED, GENERIC_READ, GENERIC_WRITE};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_SHARE_NONE, OPEN_EXISTING, PIPE_ACCESS_DUPLEX,
    SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT,
};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS,
    PIPE_TYPE_BYTE, PIPE_WAIT,
};

use crate::error::SandboxError;
use crate::plan::wide;
use crate::windows::sys::{last_error, owned};

const MAX_BYTES: usize = 4096;
const BUFFER: u32 = 4096;

pub struct Echo {
    name: String,
    thread: JoinHandle<()>,
}

fn serve(pipe: OwnedHandle) {
    // SAFETY: `pipe` is an open pipe server handle; a null OVERLAPPED makes this
    // a blocking wait for exactly one client.
    let connected = unsafe { ConnectNamedPipe(pipe.as_raw_handle(), std::ptr::null_mut()) };
    if connected == 0 && last_error() != ERROR_PIPE_CONNECTED {
        return;
    }
    let mut stream = File::from(pipe);
    let mut buffer = [0u8; 256];
    let mut total = 0usize;
    // A broken pipe reads as end of stream; any error just ends the echo.
    while let Ok(read) = stream.read(&mut buffer) {
        let Some(chunk) = buffer.get(..read).filter(|chunk| !chunk.is_empty()) else {
            return;
        };
        if stream.write_all(chunk).is_err() {
            return;
        }
        total = total.saturating_add(read);
        if total >= MAX_BYTES {
            return;
        }
    }
}

/// Creates the only instance of `name` and serves it on a new thread.
pub fn start(name: &str) -> Result<Echo, SandboxError> {
    let wide_name = wide(name);
    // SAFETY: `wide_name` is NUL-terminated and outlives the call; the default
    // security descriptor is used and only one instance may ever exist.
    let pipe = unsafe {
        CreateNamedPipeW(
            wide_name.as_ptr(),
            PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            BUFFER,
            BUFFER,
            0,
            std::ptr::null(),
        )
    };
    // SAFETY: CreateNamedPipeW returned this handle just now; nothing else owns it.
    let pipe = unsafe { owned(pipe, "probe-pipe") }?;
    let thread = std::thread::Builder::new()
        .name("probe-echo".into())
        .spawn(move || serve(pipe))
        .map_err(|error| SandboxError::Setup {
            stage: "probe-echo",
            code: crate::windows::sys::io_code(&error),
        })?;
    Ok(Echo {
        name: name.to_owned(),
        thread,
    })
}

impl Echo {
    /// Wakes a server still waiting for its client, then joins it. Once the
    /// launcher's forwarder is gone the echo reads end of stream and returns.
    pub fn stop(self) {
        let wide_name = wide(&self.name);
        // SAFETY: NUL-terminated name; the handle, if any, is closed at once.
        let wake = unsafe {
            CreateFileW(
                wide_name.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_NONE,
                std::ptr::null(),
                OPEN_EXISTING,
                SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
                std::ptr::null_mut(),
            )
        };
        // Failure means the server already served its one client and is ending.
        // SAFETY: CreateFileW returned this handle just now; nothing else owns it.
        drop(unsafe { owned(wake, "probe-wake") });
        // A panicked echo thread only loses the probe's own channel.
        let _joined = self.thread.join();
    }
}
