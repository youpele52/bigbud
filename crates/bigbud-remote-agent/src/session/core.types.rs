use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

use bigbud_protocol::v1;

pub(super) struct AcceptedOperation {
    pub request_digest: Vec<u8>,
    pub expires_at: Instant,
    /// SHA-256 of the bytes a write operation put on disk, recorded only after it succeeded;
    /// answers `workspace.write` 1.2 receipt queries.
    pub result_sha256: Option<String>,
}

#[derive(Clone)]
pub struct ProcessJob {
    pub request_id: String,
    pub operation_id: String,
    pub workspace_root: std::path::PathBuf,
    pub command: String,
    pub args: Vec<String>,
    pub environment: Vec<(String, String)>,
    pub stdin: Vec<u8>,
    pub timeout: Duration,
    pub max_output_bytes: usize,
    pub cancellation: Arc<AtomicBool>,
}

pub struct PreparedProcess {
    pub responses: Vec<v1::Frame>,
    pub job: Option<ProcessJob>,
}
