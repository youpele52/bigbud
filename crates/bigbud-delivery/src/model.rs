use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION: u16 = 1;
pub const MAX_BATCH_SIZE: usize = 256;
pub const MAX_ATTEMPTS: u32 = 12;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case", tag = "type")]
pub enum JobState {
    Ready,
    Leased,
    Parked,
    Complete,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct JobSnapshot {
    pub job_id: String,
    pub state: JobState,
    pub due_at_ms: u64,
    pub attempt: u32,
    pub lease: Option<Lease>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Lease {
    pub owner_generation: u64,
    pub token: String,
    pub expires_at_ms: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct DispatchBatch {
    pub now_ms: u64,
    pub owner_generation: u64,
    pub lease_ms: u64,
    pub limit: usize,
    pub jobs: Vec<JobSnapshot>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum AckOutcome {
    Delivered { receipt_id: String },
    TransientFailure { retry_after_ms: Option<u64> },
    PermanentFailure { reason: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct AckRequest {
    pub job_id: String,
    pub expected_lease: Lease,
    pub current_lease: Option<Lease>,
    pub owner_generation: u64,
    pub attempt: u32,
    pub now_ms: u64,
    pub outcome: AckOutcome,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case", tag = "operation")]
pub enum Command {
    Schedule {
        batch: DispatchBatch,
        claim_nonce: String,
    },
    Acknowledge {
        ack: AckRequest,
    },
    PlanReplay {
        request: super::ReplayRequest,
    },
    DispatchLease {
        request: super::LeaseRequest,
    },
    ValidateCursor {
        ack: CursorAck,
    },
    ReconcileEffect {
        operation_id: String,
        previous_generation: u64,
        receipt: super::EffectReceipt,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct CursorAck {
    pub expected_generation: u64,
    pub actual_generation: u64,
    pub committed_position: u64,
    pub offered_through: u64,
    pub acknowledged_position: u64,
    pub verified_positions: Vec<u64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Request {
    pub version: u16,
    pub request_id: String,
    pub command: Command,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum JobDecision {
    Claim {
        job_id: String,
        lease: Lease,
        attempt: u32,
    },
    KeepLease {
        job_id: String,
    },
    Defer {
        job_id: String,
        due_at_ms: u64,
    },
    Park {
        job_id: String,
        reason: String,
    },
    Ignore {
        job_id: String,
        reason: IgnoreReason,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IgnoreReason {
    NotDue,
    AlreadyComplete,
    AlreadyParked,
    BatchLimit,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum AckDecision {
    Complete {
        job_id: String,
        receipt_id: String,
    },
    Retry {
        job_id: String,
        due_at_ms: u64,
        attempt: u32,
    },
    Park {
        job_id: String,
        reason: String,
        attempt: u32,
    },
    Reject {
        job_id: String,
        reason: AckRejectReason,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AckRejectReason {
    LeaseMismatch,
    StaleOwner,
    ExpiredLease,
    EmptyReceipt,
    EmptyReason,
    AttemptsExhausted,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case", tag = "result")]
pub enum Output {
    Scheduled { decisions: Vec<JobDecision> },
    Acknowledged { decision: AckDecision },
    Cursor { decision: super::CursorDecision },
    Replay { decision: super::ReplayDecision },
    DispatchLease { decision: super::LeaseDecision },
    ReconcileEffect { decision: super::ReclaimDecision },
    Error { code: String, message: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Response {
    pub version: u16,
    pub request_id: String,
    pub output: Output,
}
