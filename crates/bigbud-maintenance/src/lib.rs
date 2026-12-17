//! Provider-neutral maintenance decisions and bounded local-process protocol.
//!
//! Persistence, authorization, network access, and package-manager selection
//! remain owned by the authenticated application process.

mod brew;
mod network;
mod npm;
pub mod ownership;
mod process;
mod protocol;
mod schedule;
mod selection;

pub use brew::discovery::DiscoveryInput;
pub use process::{handle_frame, handle_request, read_bounded_frame};
pub use protocol::{
    Action, Candidate, ErrorCode, ExecutionGrant, ExecutionPlan, HomebrewDiscovery,
    InstallationProof, InstallerKind, MaintenanceRequest, MaintenanceResponse, Outcome, RetryInput,
    RetryResult, ScheduleInput, ScheduleResult, ToolId, VersionResult,
};
pub use schedule::{evaluate_retry, evaluate_schedule};
pub use selection::{CandidateDecision, probe_selected_installation, validate_candidate};

pub const PROTOCOL_VERSION: u16 = 1;
pub const MAX_FRAME_BYTES: usize = 64 * 1024;
