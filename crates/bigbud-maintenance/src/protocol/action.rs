use serde::{Deserialize, Serialize};

use super::{
    BeginInput, FailureDecision, FailureInput, Identified, IdentifyInput, InstallationProof,
    Offered, RetryInput, RetryResult, ScheduleInput, ScheduleResult, StepStatus, Usage,
};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "action", content = "input", rename_all = "snake_case")]
pub enum Action {
    NetworkCost,
    Schedule(ScheduleInput),
    Retry(RetryInput),
    ClassifyFailure(FailureInput),
    Identify(IdentifyInput),
    Offer {
        installation: Box<InstallationProof>,
        metadata: Option<String>,
    },
    Usage {
        installation: Box<InstallationProof>,
        server_pid: u32,
    },
    Begin(Box<BeginInput>),
    Status {
        operation_id: String,
    },
    Acknowledge {
        operation_id: String,
        purge_output: bool,
        purge_snapshot: bool,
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
#[serde(rename_all = "snake_case", tag = "kind", content = "data")]
pub enum Outcome {
    NetworkCost(Option<bool>),
    Scheduled(ScheduleResult),
    Retry(RetryResult),
    FailureClassified(FailureDecision),
    Identified(Box<Identified>),
    Offered(Offered),
    Usage(Usage),
    Step(Box<StepStatus>),
    Acknowledged {},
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
