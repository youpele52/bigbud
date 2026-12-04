//! Bounded input for the passive command-hook producer.
use std::io::{self, Read};
#[cfg(unix)]
use std::os::fd::AsRawFd;
use std::time::Instant;

const MAX_INPUT_BYTES: usize = 256 * 1024;

/// Windows has no `poll` on a console or pipe handle: read on a helper thread and stop
/// waiting at the deadline. The hook process exits right after, so a stalled read never leaks.
#[cfg(not(unix))]
pub(crate) fn read(
    mut input: impl Read + Send + 'static,
    deadline: Instant,
) -> io::Result<Vec<u8>> {
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut payload = Vec::new();
        let result = (&mut input)
            .take(MAX_INPUT_BYTES as u64 + 1)
            .read_to_end(&mut payload)
            .map(|_| payload);
        let _ = sender.send(result);
    });
    let left = deadline.saturating_duration_since(Instant::now());
    match receiver.recv_timeout(left) {
        Ok(Ok(payload)) if payload.len() <= MAX_INPUT_BYTES => Ok(payload),
        Ok(Ok(_)) => Err(io::ErrorKind::InvalidData.into()),
        Ok(Err(error)) => Err(error),
        Err(_) => Err(io::ErrorKind::TimedOut.into()),
    }
}

#[cfg(unix)]
pub(crate) fn read(mut input: impl Read + AsRawFd, deadline: Instant) -> io::Result<Vec<u8>> {
    let mut payload = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        let mut fd = libc::pollfd {
            fd: input.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: this descriptor is borrowed from input and the pollfd lives across the call.
        let ready = unsafe { libc::poll(&mut fd, 1, left.as_millis().clamp(1, 100) as i32) };
        if ready < 0 {
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(error);
        }
        if ready == 0 {
            continue;
        }
        if fd.revents & (libc::POLLIN | libc::POLLHUP) == 0 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        match input.read(&mut chunk) {
            Ok(0) => return Ok(payload),
            Ok(n) if n <= MAX_INPUT_BYTES - payload.len() => {
                let bytes = chunk.get(..n).ok_or(io::ErrorKind::InvalidData)?;
                payload.extend_from_slice(bytes);
            }
            Ok(_) => return Err(io::ErrorKind::InvalidData.into()),
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock
                ) => {}
            Err(error) => return Err(error),
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::Shutdown;
    use std::os::unix::net::UnixStream;
    use std::time::Duration;

    #[test]
    fn reads_closed_payload_and_times_out_without_eof() {
        let pair = UnixStream::pair();
        assert!(pair.is_ok());
        let Ok((reader, mut writer)) = pair else {
            return;
        };
        assert!(writer.write_all(b"{}").is_ok());
        assert!(writer.shutdown(Shutdown::Write).is_ok());
        assert_eq!(
            read(reader, Instant::now() + Duration::from_secs(1)).ok(),
            Some(b"{}".to_vec())
        );
        let pair = UnixStream::pair();
        assert!(pair.is_ok());
        let Ok((reader, _writer)) = pair else { return };
        assert_eq!(
            read(reader, Instant::now() + Duration::from_millis(20))
                .err()
                .map(|e| e.kind()),
            Some(io::ErrorKind::TimedOut)
        );
    }

    #[test]
    fn rejects_oversized_input() {
        let pair = UnixStream::pair();
        assert!(pair.is_ok());
        let Ok((reader, mut writer)) = pair else {
            return;
        };
        let sender = std::thread::spawn(move || writer.write_all(&vec![0; MAX_INPUT_BYTES + 1]));
        assert_eq!(
            read(reader, Instant::now() + Duration::from_secs(2))
                .err()
                .map(|e| e.kind()),
            Some(io::ErrorKind::InvalidData)
        );
        assert!(sender.join().is_ok());
    }
}
