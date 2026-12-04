//! The S0 admission fixture's dummy transport: it admits one request against
//! the session, grant and owner state, and records the consumed receipt.

use super::{Admission, ErrorCode, Grant, Owner, Request, Session, Verb, normalized_operand};

#[derive(Default)]
pub(super) struct DummyTransport {
    // Local to one test. A receipt models consumption before the counter changes.
    pub(super) receipts: Vec<(Vec<u8>, Grant)>,
    pub(super) calls: usize,
}

impl DummyTransport {
    pub(super) fn submit(
        &mut self,
        owner: Owner,
        session: Option<Session>,
        grant: Option<Grant>,
        request: &Request,
        now: u64,
    ) -> Result<Admission, ErrorCode> {
        let denied = ErrorCode::OperationDenied;
        let session = session.ok_or(denied)?;
        let grant = grant.ok_or(denied)?;
        let (verb, digest) = normalized_operand(request.operation.as_ref().ok_or(denied)?);
        if request.request_id.is_empty()
            || request.grant != [grant.token]
            || session.peer.profile != owner.profile
            || session.epoch != owner.epoch
            || request.owner_epoch != [owner.epoch]
            || session.peer.lease != owner.active_lease
            || !session.peer.class.permits(verb)
            || grant.session != session
            || request.target_id != owner.target
            || grant.target != owner.target
            || request.target_generation != [owner.generation]
            || grant.generation != owner.generation
            || grant.verb != verb
            || grant.digest != digest
            || now >= grant.expires_at
        {
            return Err(denied);
        }

        for (id, used) in &self.receipts {
            if used.session == session && *id == request.request_id {
                return if *used == grant {
                    Ok(Admission::DuplicateReceipt)
                } else {
                    Err(denied)
                };
            }
            if used.token == grant.token {
                return Err(denied);
            }
        }

        // Narrow fixture only: no durable transitions or reconnect logic.
        if owner.disconnected
            && matches!(
                verb,
                Verb::InspectTrust | Verb::ApproveTrust | Verb::ListFolders
            )
        {
            return Err(ErrorCode::TargetDisconnected);
        }
        self.receipts.push((request.request_id.clone(), grant));
        self.calls += 1;
        Ok(Admission::Executed)
    }
}
