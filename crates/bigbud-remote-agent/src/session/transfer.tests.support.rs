#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use bigbud_protocol::v1;

static NEXT_ROOT: AtomicU64 = AtomicU64::new(0);

pub(super) struct TestRoot(pub(super) PathBuf);

impl TestRoot {
    pub(super) fn new() -> Self {
        loop {
            let sequence = NEXT_ROOT.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "bigbud-transfer-session-{}-{sequence}",
                std::process::id()
            ));
            match fs::create_dir(&path) {
                Ok(()) => return Self(path),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => panic!("create test root: {error}"),
            }
        }
    }
}

impl Drop for TestRoot {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) fn transfer_open(
    id: &[u8],
    role: i32,
    destination: &[u8],
    sources: Vec<Vec<u8>>,
) -> v1::TransferOpenRequest {
    v1::TransferOpenRequest {
        request_id: "open-1".to_owned(),
        transfer_id: id.to_vec(),
        role,
        workspace_handle: "workspace-1".to_owned(),
        destination: destination.to_vec(),
        sources,
        placement: 1,
        resume: false,
        limits: Some(v1::TransferLimits {
            max_entries: 1000,
            max_total_bytes: 1024 * 1024,
            credit_bytes: 8 * 1024 * 1024,
        }),
    }
}
