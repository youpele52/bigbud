//! Owner-private verified-target record vectors (Request 210, Reply 116;
//! v1.trusted_targets.proto), encoded independently with prost. The other
//! owner-wide approval store (proxy approvals) is verified alongside.

use std::collections::BTreeMap;

use super::{assert_frame, reply, request, v1};
use v1::{reply::Outcome, request::Operation};

#[path = "proxy_approval_vectors.rs"]
mod proxy_approval_vectors;

pub(super) fn verify(values: &mut BTreeMap<&str, Vec<u8>>) {
    proxy_approval_vectors::verify(values);
    for (name, payload) in [
        (
            "list_trusted_targets",
            request(Operation::ListTrustedTargets(v1::ListTrustedTargets {})),
        ),
        (
            "trusted_targets",
            reply(Outcome::TrustedTargets(v1::TrustedTargets {
                target_ids: vec!["ssh:devbox".into(), "ssh:host=192.0.2.7&user=dev".into()],
            })),
        ),
        (
            "trusted_targets_empty",
            reply(Outcome::TrustedTargets(v1::TrustedTargets::default())),
        ),
    ] {
        assert_frame(values, name, payload);
    }
}
