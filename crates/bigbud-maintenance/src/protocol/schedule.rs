use serde::{Deserialize, Serialize};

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
pub struct ScheduleResult {
    pub is_due: bool,
    pub within_window: bool,
    pub next_due_unix_seconds: Option<i64>,
}
