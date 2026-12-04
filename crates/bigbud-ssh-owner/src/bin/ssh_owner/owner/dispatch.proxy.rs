//! U27 step 4 / U32 owner-wide proxy approval verbs (Request 200–203, Reply
//! 111–112; v1.proxy_approval.proto). Production POSIX owners only.
//!
//! Inspection hands out one 300 s challenge bound to the exact record shown
//! (target, kind, text, executable path and digest). Approval re-resolves the
//! alias: if what it now needs is not that exact record the challenge is
//! consumed and the answer is `proxyCommandChanged`.

use super::super::proxy_approvals;
use super::super::{ErrorCode, Operation, Outcome, Owner};
use crate::config::proxy_gate::{ApprovalRecord, Pending, ProxyKind};
use crate::v1::{
    ProxyApprovalRecord, ProxyApprovalState, ProxyApprovals, ProxyCommandApproval, ProxyCommandKind,
};
use std::time::{Duration, Instant};

const CHALLENGE_LIFETIME: Duration = Duration::from_secs(300);

pub(crate) struct ProxyChallenge {
    token: crate::Token,
    record: ApprovalRecord,
    expires: Instant,
}

impl Owner {
    pub(in crate::owner) fn dispatch_proxy(
        &mut self,
        operation: Operation,
    ) -> Result<Outcome, ErrorCode> {
        let state = match (&self.authority, &self.owner_state_dir) {
            (Some(authority), Some(state))
                if self.production && authority.proxy_state().is_some() =>
            {
                state.clone()
            }
            _ => return Err(ErrorCode::OperationDenied),
        };
        match operation {
            Operation::InspectProxyCommand(inspect) => self.inspect_proxy(&inspect.target_id),
            Operation::ApproveProxyCommand(approve) => {
                let challenge = self
                    .proxy_challenge
                    .take()
                    .ok_or(ErrorCode::OperationDenied)?;
                if approve.challenge.as_slice() != challenge.token.as_slice()
                    || Instant::now() >= challenge.expires
                {
                    return Err(ErrorCode::OperationDenied);
                }
                let target = challenge.record.target.clone();
                match self.pending_for(&target)? {
                    Some(Pending::Command { candidate, .. })
                        if candidate.record == challenge.record => {}
                    _ => return Err(ErrorCode::ProxyCommandChanged),
                }
                proxy_approvals::approve(&state, challenge.record)?;
                // The next item this alias needs, or `clear`.
                self.inspect_proxy(&target)
            }
            Operation::RevokeProxyCommand(revoke) => {
                if !crate::config::safe_token(&revoke.target_id, 255) {
                    return Err(ErrorCode::InvalidOperands);
                }
                self.proxy_challenge = None;
                Ok(listed(proxy_approvals::revoke(&state, &revoke.target_id)?))
            }
            Operation::ListProxyApprovals(_) => Ok(listed(proxy_approvals::read(&state)?)),
            _ => Err(ErrorCode::OperationDenied),
        }
    }

    fn pending_for(&self, target: &str) -> Result<Option<Pending>, ErrorCode> {
        self.authority
            .as_ref()
            .ok_or(ErrorCode::OperationDenied)?
            .inspect_proxy(target)
    }

    fn inspect_proxy(&mut self, target: &str) -> Result<Outcome, ErrorCode> {
        let mut answer = ProxyCommandApproval {
            target_id: target.to_owned(),
            state: ProxyApprovalState::Clear.into(),
            ..ProxyCommandApproval::default()
        };
        self.proxy_challenge = None;
        match self.pending_for(target)? {
            None => {}
            Some(Pending::Refused(directive)) => {
                answer.state = ProxyApprovalState::DirectiveRefused.into();
                answer.refused_directive = directive.to_owned();
            }
            Some(Pending::Command { candidate, changed }) => {
                let token = crate::random_token().map_err(|_| ErrorCode::OwnerUnavailable)?;
                let record = candidate.record;
                answer.state = if changed {
                    ProxyApprovalState::Changed
                } else {
                    ProxyApprovalState::Required
                }
                .into();
                answer.kind = wire_kind(record.kind).into();
                answer.command_text = record.text.clone();
                answer.executable_path = record.path.to_string_lossy().into_owned();
                answer.executable_sha256 = record.digest.to_vec();
                answer.challenge = token.to_vec();
                answer.expires_in_ms = 300_000;
                self.proxy_challenge = Some(ProxyChallenge {
                    token,
                    record,
                    expires: Instant::now() + CHALLENGE_LIFETIME,
                });
            }
        }
        Ok(Outcome::ProxyCommandApproval(answer))
    }
}

fn wire_kind(kind: ProxyKind) -> ProxyCommandKind {
    match kind {
        ProxyKind::ProxyCommand => ProxyCommandKind::ProxyCommand,
        ProxyKind::MatchExec => ProxyCommandKind::MatchExec,
    }
}

fn listed(records: Vec<ApprovalRecord>) -> Outcome {
    Outcome::ProxyApprovals(ProxyApprovals {
        approvals: records
            .into_iter()
            .map(|record| ProxyApprovalRecord {
                target_id: record.target,
                kind: wire_kind(record.kind).into(),
                command_text: record.text,
                executable_path: record.path.to_string_lossy().into_owned(),
                executable_sha256: record.digest.to_vec(),
            })
            .collect(),
    })
}
