use serde::{Deserialize, Serialize};

const MAX_DISPATCH_LEASE_MS: u64 = 60 * 60 * 1000;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct DispatchLease {
    pub owner_id: String,
    pub generation: u64,
    pub expires_at_ms: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct LeaseRequest {
    pub owner_id: String,
    pub now_ms: u64,
    pub lease_ms: u64,
    pub current: Option<DispatchLease>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum LeaseDecision {
    Acquire { lease: DispatchLease },
    Renew { lease: DispatchLease },
    Reject { reason: LeaseRejectReason },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum LeaseRejectReason {
    EmptyOwner,
    InvalidDuration,
    InvalidGeneration,
    OwnedByAnotherProcess,
    GenerationExhausted,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum FenceDecision {
    Current,
    StaleOwner,
    StaleGeneration,
    Expired,
    MissingLease,
}

pub fn decide_dispatch_lease(request: &LeaseRequest) -> LeaseDecision {
    if request.owner_id.is_empty() {
        return LeaseDecision::Reject {
            reason: LeaseRejectReason::EmptyOwner,
        };
    }
    if request.lease_ms == 0 || request.lease_ms > MAX_DISPATCH_LEASE_MS {
        return LeaseDecision::Reject {
            reason: LeaseRejectReason::InvalidDuration,
        };
    }
    if request
        .current
        .as_ref()
        .is_some_and(|lease| lease.generation == 0)
    {
        return LeaseDecision::Reject {
            reason: LeaseRejectReason::InvalidGeneration,
        };
    }
    let expires_at_ms = request.now_ms.saturating_add(request.lease_ms);
    match &request.current {
        Some(current)
            if current.expires_at_ms > request.now_ms && current.owner_id != request.owner_id =>
        {
            LeaseDecision::Reject {
                reason: LeaseRejectReason::OwnedByAnotherProcess,
            }
        }
        Some(current) if current.expires_at_ms > request.now_ms => LeaseDecision::Renew {
            lease: DispatchLease {
                owner_id: request.owner_id.clone(),
                generation: current.generation,
                expires_at_ms,
            },
        },
        Some(current) => match current.generation.checked_add(1) {
            Some(generation) => LeaseDecision::Acquire {
                lease: DispatchLease {
                    owner_id: request.owner_id.clone(),
                    generation,
                    expires_at_ms,
                },
            },
            None => LeaseDecision::Reject {
                reason: LeaseRejectReason::GenerationExhausted,
            },
        },
        None => LeaseDecision::Acquire {
            lease: DispatchLease {
                owner_id: request.owner_id.clone(),
                generation: 1,
                expires_at_ms,
            },
        },
    }
}

pub fn validate_fence(
    expected_owner: &str,
    expected_generation: u64,
    now_ms: u64,
    current: Option<&DispatchLease>,
) -> FenceDecision {
    let Some(lease) = current else {
        return FenceDecision::MissingLease;
    };
    if lease.owner_id != expected_owner {
        return FenceDecision::StaleOwner;
    }
    if expected_generation == 0 || lease.generation != expected_generation {
        return FenceDecision::StaleGeneration;
    }
    if lease.expires_at_ms <= now_ms {
        return FenceDecision::Expired;
    }
    FenceDecision::Current
}
