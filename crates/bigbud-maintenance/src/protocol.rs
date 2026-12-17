use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolId {
    Codex,
    ClaudeCode,
    OpenCode,
    Copilot,
    CliProxyApi,
    Pi,
    Devin,
    Cursor,
    MuseCode,
    GitHubCli,
    Poppler,
    Tesseract,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallerKind {
    HomebrewFormula,
    HomebrewCask,
    GlobalNpm,
    GlobalPnpm,
    GlobalBun,
    Winget,
    Scoop,
    Chocolatey,
    Native,
    Unsupported,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct HomebrewDiscovery {
    pub installation_id: String,
    pub tool: ToolId,
    pub launcher_path: String,
    pub manager_path: String,
    pub prefix: String,
    pub formula: String,
    pub channel: String,
    pub pinned: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct InstallationProof {
    pub installation_id: String,
    pub tool: ToolId,
    pub installer: InstallerKind,
    pub launcher_path: String,
    pub canonical_target: String,
    pub observed_version: Option<String>,
    pub package_id: Option<String>,
    pub manager_path: Option<String>,
    pub manager_identity: Option<String>,
    pub source: Option<String>,
    pub scope: Option<String>,
    pub prefix: Option<String>,
    pub channel: Option<String>,
    pub pinned: bool,
    pub ownership_proof: String,
    pub evidence_digest: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Candidate {
    pub version: String,
    pub digest: String,
    pub source: String,
    pub channel: String,
    pub compatible: bool,
    pub pinned: bool,
    pub exact_package_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ScheduleInput {
    pub now_unix_seconds: i64,
    pub last_successful_check_unix_seconds: Option<i64>,
    pub interval_days: u8,
    pub window_start_minute: u16,
    pub window_end_minute: u16,
    pub utc_offset_minutes: i16,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct RetryInput {
    pub now_unix_seconds: i64,
    pub attempts_completed: u8,
    pub transient_failure_before_effect: bool,
    pub jitter_seconds: u8,
    pub window_start_minute: u16,
    pub window_end_minute: u16,
    pub utc_offset_minutes: i16,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct RetryResult {
    pub should_retry: bool,
    pub retry_at_unix_seconds: Option<i64>,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FailurePhase {
    Check,
    Download,
    Stage,
    Install,
    Activation,
    Verify,
    Repair,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureEvidence {
    RoutineNoChange,
    Started,
    PayloadReady,
    Verified,
    Waiting,
    Warning,
    Cancelled,
    ConnectionLost,
    PermanentSourceFailure,
    SignatureRejected,
    ExhaustedTransfer,
    UnexpectedUnchangedVersion,
    HealthCheckFailed,
    UncertainWrite,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct FailureInput {
    pub operation_id: String,
    pub attempt_id: String,
    pub phase: FailurePhase,
    pub evidence: FailureEvidence,
    pub reconciliation_complete: bool,
    pub evidence_digest: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureDecision {
    HistoryOnly,
    Started,
    Staged,
    Verified,
    Quiet,
    DeferredUncertain,
    TerminalIncident,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ExecutionGrant {
    pub authorized: bool,
    pub installation_id: String,
    pub candidate_digest: String,
    pub grant_generation: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ExecutionPlan {
    pub installation: InstallationProof,
    pub candidate: Candidate,
    pub expected_evidence_digest: String,
    pub attempt: u8,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "action", content = "input", rename_all = "snake_case")]
pub enum Action {
    NetworkCost,
    Schedule(ScheduleInput),
    Retry(RetryInput),
    ClassifyFailure(FailureInput),
    DiscoverHomebrew(HomebrewDiscovery),
    InspectOwnership(crate::ownership::RecordInput),
    DiscoverCask {
        tool: ToolId,
        token: String,
        launcher_path: String,
        prefix: String,
    },
    DiscoverNpm {
        tool: ToolId,
        launcher_path: String,
        manager_path: String,
    },
    Candidate {
        installation: Box<InstallationProof>,
        metadata: Option<String>,
    },
    Probe(InstallationProof),
    VerifyFormula(InstallationProof),
    AvailableVersions {
        installation: InstallationProof,
        candidates: Vec<Candidate>,
    },
    Execute {
        plan: ExecutionPlan,
        grant: ExecutionGrant,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct MaintenanceRequest {
    pub protocol_version: u16,
    pub request_id: String,
    pub owner_generation: u64,
    #[serde(flatten)]
    pub action: Action,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ScheduleResult {
    pub is_due: bool,
    pub within_window: bool,
    pub next_due_unix_seconds: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct VersionResult {
    pub candidates: Vec<Candidate>,
    pub disabled_reason: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case", tag = "kind", content = "data")]
pub enum Outcome {
    NetworkCost(Option<bool>),
    Scheduled(ScheduleResult),
    Retry(RetryResult),
    FailureClassified(FailureDecision),
    InstallationDiscovered(Box<InstallationProof>),
    OwnershipRecord(crate::ownership::OwnedRecord),
    InstallationProbed { canonical_target: String },
    Versions(VersionResult),
    Installed { version: String },
    ExecutionRejected { reason: String },
    ExecutionUncertain { reason: String },
    Error { code: ErrorCode, message: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    InvalidRequest,
    UnsupportedProtocol,
    InvalidEvidence,
    StaleOwner,
    FrameTooLarge,
    Internal,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct MaintenanceResponse {
    pub protocol_version: u16,
    pub request_id: String,
    pub owner_generation: u64,
    pub outcome: Outcome,
}
