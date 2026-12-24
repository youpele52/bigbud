//! The probe's own model channel: a Unix socket that echoes each connection.
//! It runs in a forked process owned by the probing launcher and is killed with it.

use std::io::{self, Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::time::Duration;

const MAX_BYTES: usize = 4096;

fn echo(mut stream: UnixStream) -> io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut buffer = [0u8; 256];
    let mut total = 0usize;
    loop {
        let read = stream.read(&mut buffer)?;
        let Some(chunk) = buffer.get(..read) else {
            return Ok(());
        };
        if read == 0 {
            return Ok(());
        }
        stream.write_all(chunk)?;
        total = total.saturating_add(read);
        if total >= MAX_BYTES {
            return Ok(());
        }
    }
}

/// Serves connections one at a time until the process is killed. A failed
/// connection never stops the server; a failed accept ends it.
pub fn serve(listener: &UnixListener) -> io::Error {
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                // A misbehaving client only loses its own connection.
                if let Err(error) = echo(stream) {
                    let _ignored = error;
                }
            }
            Err(error) => return error,
        }
    }
}
