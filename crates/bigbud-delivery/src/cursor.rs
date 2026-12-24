use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::{CursorAck, MAX_BATCH_SIZE};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum CursorDecision {
    Advance { from: u64, through: u64 },
    HoldGap { committed: u64, missing: u64 },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CursorError {
    StaleGeneration,
    BackwardAcknowledgment,
    BeyondOffered,
    TooManyReceipts,
    DuplicateReceipt,
    ReceiptOutOfRange,
    PositionOverflow,
}

pub fn validate_cursor_ack(ack: &CursorAck) -> Result<CursorDecision, CursorError> {
    if ack.expected_generation != ack.actual_generation {
        return Err(CursorError::StaleGeneration);
    }
    if ack.acknowledged_position < ack.committed_position {
        return Err(CursorError::BackwardAcknowledgment);
    }
    if ack.acknowledged_position > ack.offered_through {
        return Err(CursorError::BeyondOffered);
    }
    if ack.verified_positions.len() > MAX_BATCH_SIZE {
        return Err(CursorError::TooManyReceipts);
    }

    let mut verified = BTreeSet::new();
    for position in &ack.verified_positions {
        if *position <= ack.committed_position || *position > ack.offered_through {
            return Err(CursorError::ReceiptOutOfRange);
        }
        if !verified.insert(*position) {
            return Err(CursorError::DuplicateReceipt);
        }
    }

    let mut through = ack.committed_position;
    while through < ack.acknowledged_position {
        let next = through
            .checked_add(1)
            .ok_or(CursorError::PositionOverflow)?;
        if !verified.contains(&next) {
            return Ok(CursorDecision::HoldGap {
                committed: ack.committed_position,
                missing: next,
            });
        }
        through = next;
    }

    if through == ack.committed_position {
        Ok(CursorDecision::Advance {
            from: through,
            through,
        })
    } else {
        Ok(CursorDecision::Advance {
            from: ack.committed_position,
            through,
        })
    }
}
