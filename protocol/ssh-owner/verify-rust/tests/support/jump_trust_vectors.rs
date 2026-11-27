//! U27 per-hop trust vectors (v1.proto `InspectTrust`, `ApproveTrust` and
//! `Trust` route fields; a route failure with its `JumpFailure` leg), encoded
//! independently with prost.

use std::collections::BTreeMap;

use super::{assert_frame, reply, request, v1};
use v1::{reply::Outcome, request::Operation};

/// Approval of a three-byte challenge with no route leg.
pub(super) fn approve(challenge: [u8; 3]) -> Operation {
    Operation::ApproveTrust(v1::ApproveTrust {
        challenge: challenge.into(),
        jump_leg: None,
    })
}

pub(super) fn verify(values: &mut BTreeMap<&str, Vec<u8>>) {
    for (name, payload) in [
        (
            "inspect_trust_jump_leg",
            request(Operation::InspectTrust(v1::InspectTrust {
                jump_leg: Some(2),
            })),
        ),
        (
            "approve_trust_jump_leg",
            request(Operation::ApproveTrust(v1::ApproveTrust {
                challenge: vec![0, 0xfe, 0xff],
                jump_leg: Some(2),
            })),
        ),
        (
            "trust_route_required",
            reply(Outcome::Trust(v1::Trust {
                state: v1::TrustState::ApprovalRequired.into(),
                challenge: vec![0, 0xfe, 0xff],
                key_type: "ssh-ed25519".into(),
                fingerprint: "SHA256:fixture".into(),
                jump_leg: 2,
                jump_legs: 3,
                jump_host: "[inner.example.test]:2222".into(),
            })),
        ),
        (
            "trust_route_host_key_changed",
            reply(Outcome::Error(v1::Error {
                code: v1::ErrorCode::HostKeyChanged.into(),
                jump_failure: Some(v1::JumpFailure {
                    leg: 2,
                    stage: v1::JumpStage::Handshake.into(),
                }),
            })),
        ),
    ] {
        assert_frame(values, name, payload);
    }
}
