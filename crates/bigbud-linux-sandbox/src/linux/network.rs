//! The sandbox's network: a fresh namespace with only loopback up. The model
//! channel is the one way out: a forwarder outside the agent's mount view accepts
//! on `127.0.0.1:<port>` inside the namespace and relays to the host Unix socket.

use std::io;
use std::net::{Shutdown, TcpListener, TcpStream};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

use super::sys::check_int;
use crate::error::SandboxError;

const SIOCGIFFLAGS: libc::c_ulong = 0x8913;
const SIOCSIFFLAGS: libc::c_ulong = 0x8914;
const MAX_CONNECTIONS: usize = 32;

#[repr(C)]
struct InterfaceFlags {
    name: [u8; 16],
    flags: libc::c_short,
    padding: [u8; 22],
}

/// Brings up `lo` in the current (new) network namespace.
pub fn loopback_up() -> Result<(), SandboxError> {
    // SAFETY: plain socket creation; the descriptor is closed below.
    let fd = check_int(
        unsafe { libc::socket(libc::AF_INET, libc::SOCK_DGRAM | libc::SOCK_CLOEXEC, 0) },
        "loopback-socket",
    )?;
    let mut request = InterfaceFlags {
        name: [0; 16],
        flags: 0,
        padding: [0; 22],
    };
    if let Some(slot) = request.name.get_mut(..2) {
        slot.copy_from_slice(b"lo");
    }
    // SAFETY: `request` matches the kernel's ifreq layout for flag requests and
    // stays valid for both calls.
    let result = unsafe {
        let got = libc::ioctl(fd, SIOCGIFFLAGS as _, &raw mut request);
        if got == -1 {
            got
        } else {
            request.flags |= libc::IFF_UP as libc::c_short;
            libc::ioctl(fd, SIOCSIFFLAGS as _, &raw const request)
        }
    };
    let errno = super::sys::errno();
    // SAFETY: `fd` is the socket created above and is not used again.
    unsafe { libc::close(fd) };
    if result == -1 {
        Err(SandboxError::Setup {
            stage: "loopback-up",
            errno,
        })
    } else {
        Ok(())
    }
}

pub fn listen(port: u16) -> Result<TcpListener, SandboxError> {
    TcpListener::bind(("127.0.0.1", port)).map_err(|error| SandboxError::Setup {
        stage: "model-listen",
        errno: error.raw_os_error().unwrap_or(-1),
    })
}

fn relay(mut from: impl io::Read, mut to: impl io::Write, closer: impl FnOnce()) {
    // A broken relay only ends this connection; both directions are shut down.
    if let Err(error) = io::copy(&mut from, &mut to) {
        let _ignored = error;
    }
    closer();
}

/// Accepts until the listener fails. Each connection gets one Unix connection
/// and two copy threads; at most [`MAX_CONNECTIONS`] are open at once and extra
/// connections are closed immediately (bounded, never queued).
pub fn forward(listener: TcpListener, socket: PathBuf) -> io::Error {
    let open = Arc::new(AtomicUsize::new(0));
    loop {
        let inside = match listener.accept() {
            Ok((stream, _)) => stream,
            Err(error) => return error,
        };
        if open.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
            open.fetch_sub(1, Ordering::SeqCst);
            drop(inside);
            continue;
        }
        let (slot, socket) = (Arc::clone(&open), socket.clone());
        let spawned = thread::Builder::new()
            .name("model-forward".into())
            .spawn(move || {
                if let Err(error) = connect_pair_blocking(inside, &socket) {
                    let _ignored = error;
                }
                slot.fetch_sub(1, Ordering::SeqCst);
            });
        // Without a thread the connection was dropped with the closure; free its slot.
        if spawned.is_err() {
            open.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

/// Relays one connection in both directions and returns when both are done.
fn connect_pair_blocking(inside: TcpStream, socket: &Path) -> io::Result<()> {
    let outside = UnixStream::connect(socket)?;
    let (inside_read, outside_write) = (inside.try_clone()?, outside.try_clone()?);
    let outside_closer = outside.try_clone()?;
    let upstream = thread::Builder::new()
        .name("model-up".into())
        .spawn(move || {
            relay(inside_read, outside_write, move || {
                let _ignored = outside_closer.shutdown(Shutdown::Write);
            });
        })?;
    let inside_closer = inside.try_clone()?;
    relay(outside, inside, move || {
        let _ignored = inside_closer.shutdown(Shutdown::Write);
    });
    upstream
        .join()
        .map_err(|_| io::Error::from(io::ErrorKind::Other))
}
