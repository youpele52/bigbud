//! U27 step 4 / U32 approved proxy command vectors (Request 200–203, Reply
//! 111–112, ErrorCode 83–85; v1.proxy_approval.proto), encoded independently
//! with prost.

use std::collections::BTreeMap;

use super::{assert_frame, reply, request, v1};
use v1::{reply::Outcome, request::Operation};

pub(super) fn verify(values: &mut BTreeMap<&str, Vec<u8>>) {
    let challenge = vec![0xa7; 32];
    let digest = vec![0x5c; 32];
    let text = "/opt/tools/connect devbox.example.test 22";
    let approval = |state: v1::ProxyApprovalState| v1::ProxyCommandApproval {
        target_id: "devbox".into(),
        state: state.into(),
        ..v1::ProxyCommandApproval::default()
    };
    let error = |code: v1::ErrorCode| {
        reply(Outcome::Error(v1::Error {
            code: code.into(),
            ..v1::Error::default()
        }))
    };
    for (name, payload) in [
        (
            "inspect_proxy_command",
            request(Operation::InspectProxyCommand(v1::InspectProxyCommand {
                target_id: "devbox".into(),
            })),
        ),
        (
            "approve_proxy_command",
            request(Operation::ApproveProxyCommand(v1::ApproveProxyCommand {
                challenge: challenge.clone(),
            })),
        ),
        (
            "revoke_proxy_command",
            request(Operation::RevokeProxyCommand(v1::RevokeProxyCommand {
                target_id: "devbox".into(),
            })),
        ),
        (
            "list_proxy_approvals",
            request(Operation::ListProxyApprovals(v1::ListProxyApprovals {})),
        ),
        (
            "proxy_command_approval_required",
            reply(Outcome::ProxyCommandApproval(v1::ProxyCommandApproval {
                kind: v1::ProxyCommandKind::ProxyCommand.into(),
                command_text: text.into(),
                executable_path: "/opt/tools/connect".into(),
                executable_sha256: digest.clone(),
                challenge: challenge.clone(),
                expires_in_ms: 300_000,
                ..approval(v1::ProxyApprovalState::Required)
            })),
        ),
        (
            "proxy_command_approval_match_exec_changed",
            reply(Outcome::ProxyCommandApproval(v1::ProxyCommandApproval {
                kind: v1::ProxyCommandKind::MatchExec.into(),
                command_text: "/usr/bin/test -e /tmp/on-vpn".into(),
                executable_path: "/usr/bin/test".into(),
                executable_sha256: digest.clone(),
                challenge: challenge.clone(),
                expires_in_ms: 300_000,
                ..approval(v1::ProxyApprovalState::Changed)
            })),
        ),
        (
            "proxy_command_approval_clear",
            reply(Outcome::ProxyCommandApproval(approval(
                v1::ProxyApprovalState::Clear,
            ))),
        ),
        (
            "proxy_command_directive_refused",
            reply(Outcome::ProxyCommandApproval(v1::ProxyCommandApproval {
                refused_directive: "KnownHostsCommand".into(),
                ..approval(v1::ProxyApprovalState::DirectiveRefused)
            })),
        ),
        (
            "proxy_approvals",
            reply(Outcome::ProxyApprovals(v1::ProxyApprovals {
                approvals: vec![v1::ProxyApprovalRecord {
                    target_id: "devbox".into(),
                    kind: v1::ProxyCommandKind::ProxyCommand.into(),
                    command_text: text.into(),
                    executable_path: "/opt/tools/connect".into(),
                    executable_sha256: digest.clone(),
                }],
            })),
        ),
        (
            "proxy_approvals_empty",
            reply(Outcome::ProxyApprovals(v1::ProxyApprovals::default())),
        ),
        (
            "error_proxy_command_approval_required",
            error(v1::ErrorCode::ProxyCommandApprovalRequired),
        ),
        (
            "error_proxy_command_changed",
            error(v1::ErrorCode::ProxyCommandChanged),
        ),
        (
            "error_directive_refused",
            error(v1::ErrorCode::DirectiveRefused),
        ),
    ] {
        assert_frame(values, name, payload);
    }
}
