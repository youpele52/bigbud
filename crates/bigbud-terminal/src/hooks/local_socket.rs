//! Portable local stream sockets (`AF_UNIX`) for hook IPC on Unix and Windows 10 1803+.
//!
//! Windows has no Unix-socket support in `std`, so both platforms use `socket2`. Access
//! control is the owner-only parent directory; callers must create the socket inside it.
//! Every read and write is bounded by an explicit deadline.
use socket2::{Domain, SockAddr, Socket, Type};
use std::io::{self, Read, Write};
use std::path::Path;
use std::time::{Duration, Instant};

const POLL: Duration = Duration::from_millis(5);

#[path = "local_socket.private.rs"]
mod private;
pub use private::{SocketIdentity, bind_private, remove_private};

fn remaining(deadline: Instant) -> io::Result<Duration> {
    let left = deadline.saturating_duration_since(Instant::now());
    if left.is_zero() {
        Err(io::ErrorKind::TimedOut.into())
    } else {
        Ok(left)
    }
}

/// macOS refuses socket options with `EINVAL` once the peer has closed. Reads then return
/// buffered bytes or end of stream without blocking, so the timeout is not needed.
fn set_timeout(result: io::Result<()>) -> io::Result<()> {
    match result {
        Err(error) if error.kind() == io::ErrorKind::InvalidInput => Ok(()),
        other => other,
    }
}

fn retryable(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut | io::ErrorKind::Interrupted
    )
}

/// A non-blocking listener; `accept` returns `WouldBlock` when no client is waiting.
pub struct LocalListener {
    socket: Socket,
}

impl LocalListener {
    pub fn bind(path: &Path) -> io::Result<Self> {
        let socket = Socket::new(Domain::UNIX, Type::STREAM, None)?;
        socket.bind(&SockAddr::unix(path)?)?;
        socket.listen(64)?;
        socket.set_nonblocking(true)?;
        Ok(Self { socket })
    }

    pub fn accept(&self) -> io::Result<LocalStream> {
        let (socket, _) = self.socket.accept()?;
        socket.set_nonblocking(false)?;
        Ok(LocalStream { socket })
    }
}

/// A connected stream whose operations never outlive the caller's deadline.
pub struct LocalStream {
    socket: Socket,
}

impl LocalStream {
    pub fn connect(path: &Path, deadline: Instant) -> io::Result<Self> {
        let socket = Socket::new(Domain::UNIX, Type::STREAM, None)?;
        socket.connect_timeout(&SockAddr::unix(path)?, remaining(deadline)?)?;
        Ok(Self { socket })
    }

    /// Fill `output` completely, or fail at the deadline or on early end of stream.
    pub fn read_exact_before(&mut self, output: &mut [u8], deadline: Instant) -> io::Result<()> {
        let mut filled = 0;
        while filled < output.len() {
            set_timeout(
                self.socket
                    .set_read_timeout(Some(remaining(deadline)?.min(Duration::from_millis(100)))),
            )?;
            let rest = output
                .get_mut(filled..)
                .ok_or(io::ErrorKind::InvalidInput)?;
            match (&self.socket).read(rest) {
                Ok(0) => return Err(io::ErrorKind::UnexpectedEof.into()),
                Ok(read) => filled += read,
                Err(error) if retryable(&error) => std::thread::sleep(POLL),
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    /// Succeeds only if the peer closed its write side with no further bytes.
    pub fn expect_end_before(&mut self, deadline: Instant) -> io::Result<()> {
        let mut extra = [0u8; 1];
        loop {
            set_timeout(
                self.socket
                    .set_read_timeout(Some(remaining(deadline)?.min(Duration::from_millis(100)))),
            )?;
            match (&self.socket).read(&mut extra) {
                Ok(0) => return Ok(()),
                Ok(_) => return Err(io::ErrorKind::InvalidData.into()),
                Err(error) if retryable(&error) => std::thread::sleep(POLL),
                Err(error) => return Err(error),
            }
        }
    }

    pub fn write_all_before(&mut self, mut bytes: &[u8], deadline: Instant) -> io::Result<()> {
        while !bytes.is_empty() {
            set_timeout(self.socket.set_write_timeout(Some(remaining(deadline)?)))?;
            match (&self.socket).write(bytes) {
                Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
                Ok(written) => bytes = bytes.get(written..).ok_or(io::ErrorKind::InvalidInput)?,
                Err(error) if retryable(&error) => std::thread::sleep(POLL),
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    pub fn shutdown_write(&self) -> io::Result<()> {
        self.socket.shutdown(std::net::Shutdown::Write)
    }

    /// One bounded line, without the newline; `InvalidData` past `limit` bytes.
    pub fn read_line_before(&mut self, limit: usize, deadline: Instant) -> io::Result<Vec<u8>> {
        let mut line = Vec::new();
        let mut byte = [0u8; 1];
        loop {
            self.read_exact_before(&mut byte, deadline)?;
            if byte[0] == b'\n' {
                return Ok(line);
            }
            if line.len() >= limit {
                return Err(io::ErrorKind::InvalidData.into());
            }
            line.push(byte[0]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exchanges_a_bounded_request_and_reply_with_half_close() {
        let result = exercise();
        assert!(result.is_ok(), "{result:?}");
    }

    fn exercise() -> io::Result<()> {
        let dir = std::env::temp_dir().join(format!("bbls-{}", std::process::id()));
        std::fs::create_dir_all(&dir)?;
        let path = dir.join("s");
        let _ = std::fs::remove_file(&path);
        let listener = LocalListener::bind(&path)?;
        let deadline = Instant::now() + Duration::from_secs(5);
        let client = std::thread::spawn(move || -> io::Result<Vec<u8>> {
            let mut stream = LocalStream::connect(&path, deadline)?;
            stream.write_all_before(b"ping", deadline)?;
            stream.shutdown_write()?;
            let mut reply = [0u8; 4];
            stream.read_exact_before(&mut reply, deadline)?;
            Ok(reply.to_vec())
        });
        let mut server = loop {
            match listener.accept() {
                Ok(stream) => break stream,
                Err(error) if retryable(&error) => std::thread::sleep(POLL),
                Err(error) => return Err(error),
            }
        };
        let mut request = [0u8; 4];
        server.read_exact_before(&mut request, deadline)?;
        server.expect_end_before(deadline)?;
        server.write_all_before(b"pong", deadline)?;
        let reply = client
            .join()
            .map_err(|_| io::Error::other("client panicked"))??;
        std::fs::remove_dir_all(&dir)?;
        if request != *b"ping" || reply != b"pong" {
            return Err(io::Error::other("unexpected exchange"));
        }
        Ok(())
    }
}
