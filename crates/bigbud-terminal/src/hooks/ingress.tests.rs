use super::*;
use crate::hooks::Fact;
use crate::hooks::frame::Frame;
use std::fs;
use std::io::{Read, Write};
use std::net::Shutdown;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

static NEXT_DIRECTORY: AtomicU64 = AtomicU64::new(1);

struct PrivateDirectory(PathBuf);

impl PrivateDirectory {
    fn new() -> Option<Self> {
        let suffix = NEXT_DIRECTORY.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "bigbud-terminal-ingress-{}-{suffix}",
            std::process::id()
        ));
        if fs::create_dir(&path).is_err() {
            return None;
        }
        if fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).is_err() {
            return None;
        }
        Some(Self(path))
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

fn submit(path: &Path, credential: &LaunchCredential, launch: u64, fact: Fact) -> Option<u8> {
    let mut stream = UnixStream::connect(path).ok()?;
    let token = decode_hex(&credential.capability_hex())?;
    stream.write_all(&token).ok()?;
    Frame { launch, fact }.write_to(&mut stream).ok()?;
    stream.shutdown(Shutdown::Write).ok()?;
    let mut reply = [0];
    stream.read_exact(&mut reply).ok()?;
    Some(reply[0])
}

fn decode_hex(encoded: &str) -> Option<Vec<u8>> {
    encoded
        .as_bytes()
        .chunks_exact(2)
        .map(|pair| {
            let digits = std::str::from_utf8(pair).ok()?;
            u8::from_str_radix(digits, 16).ok()
        })
        .collect()
}

#[test]
fn authenticates_launch_and_delivers_only_registered_pane() {
    let directory = PrivateDirectory::new();
    assert!(
        directory.is_some(),
        "private test directory creation failed"
    );
    let Some(directory) = directory else { return };
    let path = directory.socket();
    let result = Ingress::bind(&path);
    assert!(result.is_ok());
    let Ok(ingress) = result else { return };
    let result = ingress.register(4, 7);
    assert!(result.is_ok());
    let Ok(credential) = result else { return };
    assert_eq!(credential.capability_hex().len(), 64);
    assert!(!format!("{credential:?}").contains(&credential.capability_hex()));
    let metadata_result = fs::symlink_metadata(&path);
    assert!(
        metadata_result.is_ok(),
        "bound socket metadata is available"
    );
    let Ok(socket_metadata) = metadata_result else {
        return;
    };
    assert_eq!(socket_metadata.permissions().mode() & 0o777, 0o600);

    assert_eq!(
        submit(&path, &credential, 7, Fact::Started { turn: 1 }),
        Some(1)
    );
    assert_eq!(
        ingress.try_recv().ok().flatten(),
        Some(IngressEvent {
            pane: 4,
            launch: 7,
            fact: Fact::Started { turn: 1 },
        })
    );
    assert_eq!(
        submit(&path, &credential, 8, Fact::Started { turn: 2 }),
        Some(0)
    );
    assert_eq!(ingress.try_recv().ok().flatten(), None);
}

#[test]
fn replacement_and_revocation_invalidate_old_capabilities() {
    let directory = PrivateDirectory::new();
    assert!(
        directory.is_some(),
        "private test directory creation failed"
    );
    let Some(directory) = directory else { return };
    let path = directory.socket();
    let result = Ingress::bind(&path);
    assert!(result.is_ok());
    let Ok(ingress) = result else { return };
    let result = ingress.register(11, 2);
    assert!(result.is_ok());
    let Ok(old) = result else { return };
    assert_eq!(submit(&path, &old, 2, Fact::Started { turn: 1 }), Some(1));
    let result = ingress.register(11, 3);
    assert!(result.is_ok());
    let Ok(current) = result else { return };
    assert_eq!(ingress.try_recv().ok().flatten(), None);

    assert_eq!(submit(&path, &old, 2, Fact::Started { turn: 1 }), Some(0));
    assert_eq!(
        submit(&path, &current, 3, Fact::Started { turn: 1 }),
        Some(1)
    );
    assert!(!ingress.revoke(11, 2));
    assert_eq!(
        submit(&path, &current, 3, Fact::Started { turn: 2 }),
        Some(1)
    );
    assert!(ingress.revoke(11, 3));
    assert_eq!(
        submit(&path, &current, 3, Fact::Completed { turn: 2 }),
        Some(0)
    );
    assert_eq!(ingress.try_recv().ok().flatten(), None);
}

#[test]
fn incomplete_connections_hit_the_bounded_deadline() {
    let directory = PrivateDirectory::new();
    assert!(
        directory.is_some(),
        "private test directory creation failed"
    );
    let Some(directory) = directory else { return };
    let path = directory.socket();
    let result = Ingress::bind(&path);
    assert!(result.is_ok());
    let Ok(ingress) = result else { return };
    let started = Instant::now();
    let result = UnixStream::connect(&path);
    assert!(result.is_ok());
    let Ok(mut stream) = result else { return };
    assert!(stream.write_all(&[0; 12]).is_ok());
    assert!(stream.shutdown(Shutdown::Write).is_ok());
    let mut reply = [0];
    assert!(stream.read_exact(&mut reply).is_ok());
    assert_eq!(reply[0], 0);
    assert!(started.elapsed() < Duration::from_millis(500));
    assert!(ingress.is_running());
}

#[test]
fn rejects_overlong_requests() {
    let directory = PrivateDirectory::new();
    assert!(
        directory.is_some(),
        "private test directory creation failed"
    );
    let Some(directory) = directory else { return };
    let path = directory.socket();
    let result = Ingress::bind(&path);
    assert!(result.is_ok());
    let Ok(ingress) = result else { return };
    let result = ingress.register(21, 8);
    assert!(result.is_ok());
    let Ok(credential) = result else { return };
    let token = decode_hex(&credential.capability_hex());
    assert!(token.is_some());
    let Some(token) = token else { return };
    let mut stream = UnixStream::connect(&path).ok();
    assert!(stream.is_some());
    let Some(mut stream) = stream.take() else {
        return;
    };
    assert!(stream.write_all(&token).is_ok());
    assert!(
        Frame {
            launch: 8,
            fact: Fact::Started { turn: 1 }
        }
        .write_to(&mut stream)
        .is_ok()
    );
    assert!(stream.write_all(&[1]).is_ok());
    assert!(stream.shutdown(Shutdown::Write).is_ok());
    let mut reply = [0];
    assert!(stream.read_exact(&mut reply).is_ok());
    assert_eq!(reply[0], 0);
    assert_eq!(ingress.try_recv().ok().flatten(), None);
}

#[test]
fn rejects_non_private_socket_directories() {
    let directory = PrivateDirectory::new();
    assert!(
        directory.is_some(),
        "private test directory creation failed"
    );
    let Some(directory) = directory else { return };
    assert!(fs::set_permissions(&directory.0, fs::Permissions::from_mode(0o755)).is_ok());
    assert_eq!(
        Ingress::bind(directory.socket())
            .err()
            .map(|error| error.kind()),
        Some(std::io::ErrorKind::PermissionDenied)
    );
}

#[test]
fn dropping_listener_removes_its_socket() {
    let directory = PrivateDirectory::new();
    assert!(
        directory.is_some(),
        "private test directory creation failed"
    );
    let Some(directory) = directory else { return };
    let path = directory.socket();
    let result = Ingress::bind(&path);
    assert!(result.is_ok());
    let Ok(ingress) = result else { return };
    assert!(path.exists());
    drop(ingress);
    assert!(!path.exists());
}

#[test]
fn ingress_queue_and_registration_table_are_bounded() {
    let directory = PrivateDirectory::new();
    assert!(
        directory.is_some(),
        "private test directory creation failed"
    );
    let Some(directory) = directory else { return };
    let path = directory.socket();
    let result = Ingress::bind(&path);
    assert!(result.is_ok());
    let Ok(ingress) = result else { return };

    for pane in 0..MAX_REGISTERED_LAUNCHES as u64 {
        let result = ingress.register(pane, 1);
        assert!(result.is_ok());
    }
    assert_eq!(
        ingress
            .register(MAX_REGISTERED_LAUNCHES as u64, 1)
            .err()
            .map(|e| e.kind()),
        Some(std::io::ErrorKind::WouldBlock)
    );
    let result = ingress.register(0, 2);
    assert!(result.is_ok());
    let Ok(credential) = result else { return };

    for turn in 1..=129 {
        let expected = if turn <= 128 { Some(1) } else { Some(0) };
        assert_eq!(
            submit(&path, &credential, 2, Fact::Started { turn }),
            expected
        );
    }
    for _ in 0..128 {
        assert!(ingress.try_recv().ok().flatten().is_some());
    }
    assert_eq!(ingress.try_recv().ok().flatten(), None);
}
