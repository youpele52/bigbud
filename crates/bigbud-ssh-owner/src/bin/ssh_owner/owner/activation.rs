//! Active-target binding for one request (W3.7).
//!
//! Dispatch is single-threaded and strictly sequential, so the owner keeps at
//! most one target bound to its flat fields. A request for the bound target uses
//! it directly; a request for another resolved target swaps that target in for
//! the duration of the request and swaps it back afterwards. Every existing
//! dispatch path therefore observes exactly the target its request named,
//! without a second transport implementation.
//!
//! The target's live lanes (master, PTY, agent proxy, OpenCode) travel with it.
//! Two targets can each hold a lease, and a cancel, trust loss or generation
//! change for one target cannot reach another's lanes.

use super::targets::Lanes;
use super::targets::Slot;
use super::{ErrorCode, Owner, Storage};

impl Owner {
    /// Binds the exact resolved target for one request. The caller must call
    /// [`Owner::leave_target`] after dispatch, including on an error result.
    pub(super) fn enter_target(&mut self, target_id: &str) -> Result<(), ErrorCode> {
        if target_id == self.target && self.transport.is_some() {
            return Ok(());
        }
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        // The state root is read before any slot is taken; whether a master
        // lane is created is decided on the incoming target's own lanes below.
        let production_master = if self.production {
            // Prepared before any slot is taken, so a missing state root cannot
            // strand a half-swapped target.
            Some(
                self.owner_state_dir
                    .clone()
                    .ok_or(ErrorCode::OwnerUnavailable)?,
            )
        } else {
            None
        };
        let slot = self.targets.take(target_id)?;
        if slot.transport.is_none() {
            // An at-rest slot is not addressable; keep the cached identity.
            self.targets.restore(slot);
            return Err(ErrorCode::OwnerUnavailable);
        }
        let Slot {
            target,
            generation,
            transport,
            storage,
            trust,
            reconnect,
            lanes,
        } = slot;
        let Some(transport) = transport else {
            return Err(ErrorCode::OwnerUnavailable);
        };
        let previous = Slot {
            target: std::mem::replace(&mut self.target, target),
            generation: std::mem::replace(&mut self.generation, generation),
            transport: self.transport.replace(transport),
            storage: Some(std::mem::replace(
                &mut self.storage,
                storage.unwrap_or_else(Storage::unhydrated),
            )),
            trust: std::mem::replace(&mut self.trust, trust),
            reconnect: std::mem::replace(&mut self.reconnect, reconnect),
            lanes: std::mem::replace(&mut self.lanes, lanes),
        };
        self.targets.suspend(previous);
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if let Some(root) = production_master
            && self.lanes.master.is_none()
        {
            // A production target gets its own master lane here, once. A
            // resolved target re-entered for a later request keeps its live
            // master (folder lists, agent sessions, a credential master). The control
            // path is allocated under the owner's private state root on first
            // list; no fixture root or pinned loopback target is involved.
            self.lanes.master = Some(super::posix_picker::MasterPicker::production(
                root.clone(),
                self.retirement.clone(),
            ));
        }
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if let (Some(root), Some(transport)) = (&self.owner_state_dir, &self.transport)
            && self.production
        {
            // U27: a jump target's leg masters live under the same private
            // state root, each with its own retirement record.
            transport.attach_route_root(root.clone(), self.retirement.clone())?;
        }
        Ok(())
    }

    /// Restores the previously bound target and caches the finished one.
    pub(super) fn leave_target(&mut self) {
        let Some(previous) = self.targets.take_suspended() else {
            return;
        };
        let finished = Slot {
            target: std::mem::replace(&mut self.target, previous.target),
            generation: std::mem::replace(&mut self.generation, previous.generation),
            transport: std::mem::replace(&mut self.transport, previous.transport),
            storage: Some(std::mem::replace(
                &mut self.storage,
                previous.storage.unwrap_or_else(Storage::unhydrated),
            )),
            trust: std::mem::replace(&mut self.trust, previous.trust),
            reconnect: std::mem::replace(&mut self.reconnect, previous.reconnect),
            lanes: std::mem::replace(&mut self.lanes, previous.lanes),
        };
        self.targets.restore(finished);
    }

    /// The live lanes of one target, whether it is the bound target or cached.
    /// Used by grant issuance so one target's ambiguous outcome cannot refuse
    /// another target's request.
    pub(super) fn target_lanes(&self, target_id: &str) -> Option<&Lanes> {
        if target_id == self.target && self.transport.is_some() {
            return Some(&self.lanes);
        }
        self.targets.lanes(target_id)
    }
}
