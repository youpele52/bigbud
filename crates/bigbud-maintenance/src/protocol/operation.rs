use serde::{Deserialize, Serialize};

use super::{Candidate, InstallationProof};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ExecutionGrant {
    pub authorized: bool,
    pub installation_id: String,
    pub candidate_digest: String,
    pub grant_generation: u64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StepKind {
    Refresh,
    Preview,
    Snapshot,
    Install,
    Verify,
    RestartService,
    Restore,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct StepInput {
    pub kind: StepKind,
    pub installation: InstallationProof,
    pub candidate: Candidate,
    #[serde(default)]
    pub approved_digest: Option<String>,
    #[serde(default)]
    pub grant: Option<ExecutionGrant>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct BeginInput {
    pub operation_id: String,
    pub attempt: u32,
    pub step: StepInput,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeKind {
    Requested,
    Dependency,
    Dependent,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Change {
    pub name: String,
    /// Null for a package that is not installed yet.
    pub from: Option<String>,
    pub to: String,
    pub kind: ChangeKind,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum KeptCopy {
    VersionFolder,
    Copy,
    None,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RestartStatus {
    Restarted,
    AlreadyCurrent,
    NotRunning,
    NotOwned,
}

/// Serialized without a tag: the step kind already says which shape applies.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(untagged)]
pub enum StepResult {
    Preview {
        changes: Vec<Change>,
        services: Vec<String>,
        services_shared: bool,
        digest: String,
        keeps_old_copy: bool,
    },
    Snapshot {
        kept: KeptCopy,
    },
    Verify {
        version: String,
        newer_than_approved: bool,
        proof: Box<InstallationProof>,
    },
    Restart {
        status: RestartStatus,
        version: Option<String>,
    },
    Restore {
        version: String,
    },
    Finished {},
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct StepFailure {
    pub code: String,
    pub stage: String,
    pub exit_code: Option<i32>,
    /// Already redacted; safe to show and to put in a repair prompt.
    pub output: Option<String>,
    pub truncated: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StepState {
    Absent,
    Running,
    Succeeded,
    Failed,
    /// Started, but its process is gone and no exit status was recorded.
    Unknown,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct StepStatus {
    pub operation_id: String,
    pub step: Option<StepKind>,
    pub attempt: u32,
    pub state: StepState,
    pub started_at_ms: Option<u64>,
    /// The `StepResult` of this step kind.
    pub result: Option<serde_json::Value>,
    pub failure: Option<StepFailure>,
}
