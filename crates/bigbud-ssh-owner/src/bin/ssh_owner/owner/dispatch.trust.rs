//! Trust inspection and approval for the active target, and the owner-private
//! verified-target record (`owner/trusted_targets.rs`), split from `dispatch.rs`.

use super::super::{ErrorCode, Operation, Outcome, Owner};

impl Owner {
    /// U27: applies a requested route leg and reports a route failure with its
    /// `JumpFailure` leg; a direct target is unchanged.
    pub(in crate::owner) fn dispatch_trust(
        &mut self,
        operation: Operation,
    ) -> Result<Outcome, ErrorCode> {
        let requested = match &operation {
            Operation::InspectTrust(inspect) => inspect.jump_leg.filter(|leg| *leg > 0),
            Operation::ApproveTrust(approve) => {
                if let Some(leg) = approve.jump_leg
                    && self.trust.pending_leg() != Some(leg)
                {
                    self.trust.revoke();
                    return Err(ErrorCode::OperationDenied);
                }
                None
            }
            _ => None,
        };
        let result = self.dispatch_trust_direct(operation);
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if let Some(transport) = &self.transport {
            return super::super::trust_route::shape(transport, requested, result);
        }
        let _ = requested;
        result
    }

    fn dispatch_trust_direct(&mut self, operation: Operation) -> Result<Outcome, ErrorCode> {
        if let Operation::ListTrustedTargets(_) = operation {
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            if self.production {
                return super::super::trusted_targets::list(self.owner_state_dir.as_deref());
            }
            return Err(ErrorCode::OperationDenied);
        }
        let transport = self.transport.as_ref().ok_or(ErrorCode::OwnerUnavailable)?;
        let trust = match operation {
            Operation::InspectTrust(_) => {
                #[cfg(target_os = "linux")]
                if let Some(jump) = &mut self.jump_picker {
                    jump.inspect_trust(transport, self.generation)?
                } else {
                    self.trust.inspect(transport)?
                }
                #[cfg(not(target_os = "linux"))]
                self.trust.inspect(transport)?
            }
            Operation::ApproveTrust(approval) => {
                #[cfg(target_os = "linux")]
                if let Some(jump) = &mut self.jump_picker {
                    jump.approve_trust(transport, self.generation, &approval.challenge)?
                } else {
                    self.approve_direct(approval.challenge)?
                }
                #[cfg(not(target_os = "linux"))]
                self.approve_direct(approval.challenge)?
            }
            _ => return Err(ErrorCode::OperationDenied),
        };
        if trust.state == i32::from(crate::v1::TrustState::Verified) {
            self.record_trusted_target();
        }
        Ok(Outcome::Trust(trust))
    }

    fn approve_direct(&mut self, challenge: Vec<u8>) -> Result<crate::v1::Trust, ErrorCode> {
        let transport = self.transport.as_ref().ok_or(ErrorCode::OwnerUnavailable)?;
        let trust = self.trust.approve(transport, &challenge)?;
        self.reconnect.reset();
        Ok(trust)
    }

    /// Best effort: a failed write leaves the trust answer unchanged; the host is
    /// then recognised only by the backend's own records until a later verify.
    fn record_trusted_target(&self) {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if self.production
            && let Some(state) = &self.owner_state_dir
        {
            let _recorded = super::super::trusted_targets::record(state, &self.target);
        }
    }
}
