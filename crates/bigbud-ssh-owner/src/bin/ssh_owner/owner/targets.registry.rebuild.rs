//! Rebuilding an idle target whose descriptor changed mid-epoch.
//!
//! The owner keeps one descriptor digest per target id. The server derives an
//! alias descriptor from the user's ssh_config, so an edited stanza (or a newly
//! created default key) arrives under the same id with a new digest. A target
//! that holds nothing is retired as a writer handoff retires it and resolved
//! afresh, exactly as a new owner would resolve it; one that holds anything
//! keeps refusing with `TargetMismatch`.
//!
//! The new slot keeps the old generation. Nothing live was bound to it (that is
//! the idle rule), and the server only learns a generation from a first use or
//! a Connect/Disconnect reply, so a rotated one would strand every later
//! request on `StaleGeneration`. Trust approvals, the master, the credential
//! lane and the storage snapshot all start fresh; nothing crosses descriptors.

use super::{
    Descriptor, Lanes, Preview, ReconnectAdmission, Registry, Slot, TargetAuthority, TrustApproval,
    production_transport,
};
use crate::v1::{self, ErrorCode};

impl Registry {
    /// Replaces an idle descriptor target whose digest changed with a slot
    /// resolved from the request's descriptor. Anything else is `TargetMismatch`,
    /// as [`Registry::resolve`] answered. The caller has checked that no grant is
    /// outstanding for the target.
    pub(crate) fn rebuild_idle(
        &mut self,
        authority: Option<&TargetAuthority>,
        request: &v1::Request,
    ) -> Result<Preview, ErrorCode> {
        let wire = request
            .target_descriptor
            .as_ref()
            .ok_or(ErrorCode::TargetMismatch)?;
        let descriptor = Descriptor::parse(wire)?;
        let authority = authority.ok_or(ErrorCode::TargetMismatch)?;
        let target_id = descriptor.target_id.clone();
        // Only a descriptor target with a different digest: never the pinned one.
        let changed = self
            .digests
            .get(&target_id)
            .is_some_and(|digest| *digest != descriptor.digest());
        let Some(entry) = self.entries.get(&target_id) else {
            return Err(ErrorCode::TargetMismatch);
        };
        if !changed
            || self.pinned.as_deref() == Some(target_id.as_str())
            || target_id != request.target_id
            || !(request.target_generation.is_empty()
                || request.target_generation == entry.generation)
            || !holds_nothing(entry)
        {
            return Err(ErrorCode::TargetMismatch);
        }
        // The new descriptor binds first: a refused one leaves the old target as it was.
        let transport = production_transport(authority.bind(&descriptor)?, &descriptor, authority)?;
        let Some(mut old) = self.entries.remove(&target_id) else {
            return Err(ErrorCode::TargetMismatch);
        };
        // The same teardown as a writer handoff (`revoke_cached_lanes`): the idle
        // master and any jump-route leg masters close before the slot is dropped.
        let mut retired = Ok(());
        if let Some(transport) = &old.transport {
            old.lanes.workspace_patch.clean_up(transport);
            retired = old.lanes.revoke();
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            {
                retired = retired.and(transport.retire_jump_route());
            }
        }
        if retired.is_err() {
            // An unconfirmed reap keeps the old slot, fenced as before.
            self.entries.insert(target_id, old);
            return Err(ErrorCode::TargetMismatch);
        }
        self.entries.insert(
            target_id.clone(),
            Slot {
                target: target_id.clone(),
                generation: old.generation,
                transport: Some(transport),
                storage: None,
                trust: TrustApproval::default(),
                reconnect: ReconnectAdmission::default(),
                lanes: Lanes::default(),
            },
        );
        self.digests.insert(target_id.clone(), descriptor.digest());
        Ok(Preview { target_id })
    }
}

/// No lease, reservation, unsettled outcome, open upload, credential entry or
/// credential master. An idle key master is retired with the slot, as a policy
/// change retires it (`Lanes::invalidate_transport`).
fn holds_nothing(slot: &Slot) -> bool {
    let lanes = &slot.lanes;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let credential_master = lanes
        .master
        .as_ref()
        .is_some_and(|master| master.has_live_master())
        && slot.transport.as_ref().is_some_and(|transport| {
            transport.credential_mode() != crate::transport::credential::CredentialMode::None
        });
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let credential = credential_master || lanes.credential.in_flight();
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let credential = false;
    lanes.shutdown_counts().1 == 0
        && lanes.terminals.reservation_count() == 0
        && !lanes.terminals_unsettled()
        && !lanes.terminal_uncertain
        && !lanes.agent_close_uncertain
        && !lanes.workspace_patch.has_open_uploads()
        && !credential
}

#[cfg(test)]
#[path = "targets.registry.rebuild.tests.rs"]
mod tests;
