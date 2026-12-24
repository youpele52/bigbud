use serde::{Deserialize, Serialize};

const MAX_ID_BYTES: usize = 256;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum EffectReceipt {
    Resume {
        operation_id: String,
    },
    Missing {
        operation_id: String,
    },
    Applied {
        operation_id: String,
        receipt_id: String,
    },
    ProvenAbsent {
        operation_id: String,
        previous_generation: u64,
        previous_owner_stopped: bool,
    },
    Uncertain {
        operation_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum ReclaimDecision {
    Resume,
    Execute,
    Complete { receipt_id: String },
    Park { reason: ReclaimParkReason },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReclaimParkReason {
    InvalidOperationId,
    ReceiptMismatch,
    MissingReceipt,
    PreviousGenerationUnknown,
    PreviousGenerationMismatch,
    PreviousOwnerActive,
    UncertainEffect,
}

pub fn decide_reclaim(
    operation_id: &str,
    previous_generation: u64,
    receipt: &EffectReceipt,
) -> ReclaimDecision {
    if operation_id.is_empty() || operation_id.len() > MAX_ID_BYTES {
        return ReclaimDecision::Park {
            reason: ReclaimParkReason::InvalidOperationId,
        };
    }
    let receipt_operation_id = match receipt {
        EffectReceipt::Resume { operation_id }
        | EffectReceipt::Missing { operation_id }
        | EffectReceipt::Applied { operation_id, .. }
        | EffectReceipt::ProvenAbsent { operation_id, .. }
        | EffectReceipt::Uncertain { operation_id } => operation_id,
    };
    if receipt_operation_id != operation_id {
        return ReclaimDecision::Park {
            reason: ReclaimParkReason::ReceiptMismatch,
        };
    }
    match receipt {
        EffectReceipt::Resume { .. } if previous_generation > 0 => ReclaimDecision::Resume,
        EffectReceipt::Resume { .. } => ReclaimDecision::Park {
            reason: ReclaimParkReason::PreviousGenerationUnknown,
        },
        EffectReceipt::Applied { receipt_id, .. } if receipt_id == operation_id => {
            ReclaimDecision::Complete {
                receipt_id: receipt_id.clone(),
            }
        }
        EffectReceipt::Applied { .. } => ReclaimDecision::Park {
            reason: ReclaimParkReason::ReceiptMismatch,
        },
        EffectReceipt::ProvenAbsent {
            previous_generation: 0,
            ..
        } => ReclaimDecision::Park {
            reason: ReclaimParkReason::PreviousGenerationUnknown,
        },
        EffectReceipt::ProvenAbsent {
            previous_generation: receipt_generation,
            ..
        } if *receipt_generation != previous_generation => ReclaimDecision::Park {
            reason: ReclaimParkReason::PreviousGenerationMismatch,
        },
        EffectReceipt::ProvenAbsent {
            previous_owner_stopped: false,
            ..
        } => ReclaimDecision::Park {
            reason: ReclaimParkReason::PreviousOwnerActive,
        },
        EffectReceipt::ProvenAbsent { .. } => ReclaimDecision::Execute,
        EffectReceipt::Missing { .. } => ReclaimDecision::Park {
            reason: ReclaimParkReason::MissingReceipt,
        },
        EffectReceipt::Uncertain { .. } => ReclaimDecision::Park {
            reason: ReclaimParkReason::UncertainEffect,
        },
    }
}
