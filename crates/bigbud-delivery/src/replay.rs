use serde::{Deserialize, Serialize};

use crate::MAX_BATCH_SIZE;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ReplayRequest {
    pub after_position: u64,
    pub high_water_mark: u64,
    pub earliest_retained: u64,
    pub limit: usize,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum ReplayDecision {
    Empty {
        through: u64,
    },
    Read {
        from: u64,
        through: u64,
    },
    Gap {
        requested_from: u64,
        earliest_available: u64,
        high_water_mark: u64,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum ReplayError {
    InvalidLimit,
    InvalidRetentionBoundary,
    CursorAheadOfHighWater,
}

pub fn plan_replay(request: &ReplayRequest) -> Result<ReplayDecision, ReplayError> {
    if request.limit == 0 || request.limit > MAX_BATCH_SIZE {
        return Err(ReplayError::InvalidLimit);
    }
    if request.earliest_retained == 0
        || request.earliest_retained > request.high_water_mark.saturating_add(1)
    {
        return Err(ReplayError::InvalidRetentionBoundary);
    }
    if request.after_position > request.high_water_mark {
        return Err(ReplayError::CursorAheadOfHighWater);
    }
    if request.after_position == request.high_water_mark {
        return Ok(ReplayDecision::Empty {
            through: request.high_water_mark,
        });
    }
    let requested_from = request.after_position.saturating_add(1);
    if requested_from < request.earliest_retained {
        return Ok(ReplayDecision::Gap {
            requested_from,
            earliest_available: request.earliest_retained,
            high_water_mark: request.high_water_mark,
        });
    }
    let last_position = requested_from.saturating_add((request.limit - 1) as u64);
    Ok(ReplayDecision::Read {
        from: requested_from,
        through: last_position.min(request.high_water_mark),
    })
}
