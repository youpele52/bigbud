//! Pure, deterministic decision primitives for durable delivery.
//!
//! This crate never opens storage, starts runtimes, or performs effects. The
//! dispatcher executable only frames requests and evaluates these decisions.

mod cursor;
mod dispatch_lease;
mod engine;
mod model;
mod recovery;
mod replay;

pub use cursor::{CursorDecision, CursorError, validate_cursor_ack};
pub use dispatch_lease::{
    DispatchLease, FenceDecision, LeaseDecision, LeaseRejectReason, LeaseRequest,
    decide_dispatch_lease, validate_fence,
};
pub use engine::{Decision, DecisionError, decide_ack, decide_batch, retry_delay_ms};
pub use model::*;
pub use recovery::{EffectReceipt, ReclaimDecision, ReclaimParkReason, decide_reclaim};
pub use replay::{ReplayDecision, ReplayError, ReplayRequest, plan_replay};

mod worker;
pub use worker::run_worker;
