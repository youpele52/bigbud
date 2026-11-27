//! U27 per-hop trust replies for a jump target. A requested leg that is not
//! yet reachable (an earlier leg is unpinned) answers `trustRequired` with that
//! earlier leg's `JumpFailure`; an already verified requested leg answers the
//! walk's own reply (the next leg needing approval, or the verified
//! destination). A route failure carries the failing leg.

use super::{ErrorCode, Outcome};
use crate::transport::Transport;
use crate::v1::{Error, JumpFailure, JumpStage};

pub(super) fn shape(
    transport: &Transport,
    requested: Option<u32>,
    result: Result<Outcome, ErrorCode>,
) -> Result<Outcome, ErrorCode> {
    let outcome = match result {
        Ok(outcome) => outcome,
        Err(code) => {
            return match transport.take_jump_failure() {
                Some(failure) => Ok(Outcome::Error(Error {
                    code: code.into(),
                    jump_failure: Some(failure),
                })),
                None => Err(code),
            };
        }
    };
    let (Some(leg), Outcome::Trust(trust)) = (requested, &outcome) else {
        return Ok(outcome);
    };
    if trust.jump_legs == 0 || leg > trust.jump_legs {
        return Err(ErrorCode::InvalidOperands);
    }
    if trust.jump_leg < leg {
        return Ok(Outcome::Error(Error {
            code: ErrorCode::TrustRequired.into(),
            jump_failure: Some(JumpFailure {
                leg: trust.jump_leg,
                stage: JumpStage::Admission.into(),
            }),
        }));
    }
    Ok(outcome)
}
