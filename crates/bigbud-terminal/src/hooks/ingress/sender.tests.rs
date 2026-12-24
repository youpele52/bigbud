use super::*;
use crate::hooks::Fact;
use std::fs;
use std::io::{Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;

static NEXT_DIRECTORY: AtomicU64 = AtomicU64::new(1);

struct PrivateDirectory(PathBuf);

impl PrivateDirectory {
    fn new() -> io::Result<Self> {
        let suffix = NEXT_DIRECTORY.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "bigbud-terminal-sender-{}-{suffix}",
            std::process::id()
        ));
        fs::create_dir(&path)?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700))?;
        Ok(Self(path))
    }

    fn socket(&self) -> PathBuf {
        self.0.join("ingress.sock")
    }
}

impl Drop for PrivateDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn frame() -> Frame {
    Frame {
        launch: 7,
        fact: Fact::Started { turn: 1 },
    }
}

fn invalid_data(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

#[test]
fn rejects_malformed_capability_before_connecting() {
    let directory = PrivateDirectory::new();
    assert!(directory.is_ok(), "private test directory creation failed");
    let Ok(directory) = directory else { return };
    let result = send(directory.socket(), "not-a-capability", frame());
    assert_eq!(
        result.err().map(|error| error.kind()),
        Some(io::ErrorKind::InvalidInput)
    );
}

#[test]
fn absent_receiver_returns_without_retrying() {
    let directory = PrivateDirectory::new();
    assert!(directory.is_ok(), "private test directory creation failed");
    let Ok(directory) = directory else { return };
    let started = Instant::now();
    let result = send(
        directory.socket(),
        &"0".repeat(CAPABILITY_HEX_BYTES),
        frame(),
    );
    assert_eq!(
        result.err().map(|error| error.kind()),
        Some(io::ErrorKind::NotFound)
    );
    assert!(started.elapsed() < Duration::from_millis(500));
}

#[test]
fn deadline_covers_waiting_for_receiver_reply() {
    let directory = PrivateDirectory::new();
    assert!(directory.is_ok(), "private test directory creation failed");
    let Ok(directory) = directory else { return };
    let path = directory.socket();
    let listener = UnixListener::bind(&path);
    assert!(listener.is_ok(), "test receiver bind failed");
    let Ok(listener) = listener else { return };
    let receiver = thread::spawn(move || -> io::Result<()> {
        let (mut stream, _) = listener.accept()?;
        let mut request = [0u8; CAPABILITY_BYTES + FRAME_BYTES];
        stream.read_exact(&mut request)?;
        let mut extra = [0u8; 1];
        if stream.read(&mut extra)? != 0 {
            return Err(invalid_data("sender did not half-close request"));
        }
        thread::sleep(SEND_DEADLINE + Duration::from_millis(50));
        Ok(())
    });

    let started = Instant::now();
    let result = send(path, &"0".repeat(CAPABILITY_HEX_BYTES), frame());
    assert_eq!(
        result.err().map(|error| error.kind()),
        Some(io::ErrorKind::TimedOut)
    );
    assert!(started.elapsed() < Duration::from_millis(500));
    let joined = receiver.join();
    assert!(joined.is_ok(), "test receiver panicked");
    assert!(matches!(joined, Ok(Ok(()))), "test receiver failed");
}

#[test]
fn sends_capability_and_frame_once_then_reads_admission() {
    let directory = PrivateDirectory::new();
    assert!(directory.is_ok(), "private test directory creation failed");
    let Ok(directory) = directory else { return };
    let path = directory.socket();
    let listener = UnixListener::bind(&path);
    assert!(listener.is_ok(), "test receiver bind failed");
    let Ok(listener) = listener else { return };
    let receiver = thread::spawn(move || -> io::Result<()> {
        let (mut stream, _) = listener.accept()?;
        let mut request = [0u8; CAPABILITY_BYTES + FRAME_BYTES];
        stream.read_exact(&mut request)?;
        let Some(capability) = request.get(..CAPABILITY_BYTES) else {
            return Err(invalid_data("truncated test capability"));
        };
        if capability != [0xabu8; CAPABILITY_BYTES] {
            return Err(invalid_data("sender changed capability bytes"));
        }
        let Some(encoded_frame) = request.get(CAPABILITY_BYTES..) else {
            return Err(invalid_data("truncated test frame"));
        };
        let decoded = Frame::read_from(encoded_frame)?;
        if decoded != frame() {
            return Err(invalid_data("sender changed normalized frame"));
        }
        let mut extra = [0u8; 1];
        if stream.read(&mut extra)? != 0 {
            return Err(invalid_data("sender did not half-close request"));
        }
        stream.write_all(&[1])
    });

    let sent = send(path, &"ab".repeat(CAPABILITY_BYTES), frame());
    assert!(matches!(sent, Ok(true)), "sender did not report admission");
    let joined = receiver.join();
    assert!(joined.is_ok(), "test receiver panicked");
    assert!(matches!(joined, Ok(Ok(()))), "test receiver failed");
}
