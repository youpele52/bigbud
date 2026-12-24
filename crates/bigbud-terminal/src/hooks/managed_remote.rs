//! Versioned, provider-neutral snapshots for managed remote hook observations.
//!
//! This module defines only the in-memory contract. It does not activate hooks,
//! open a transport, or treat snapshots as live completion notifications.

/// The only protocol version understood by this implementation.
pub const MANAGED_REMOTE_HOOK_VERSION: u16 = 1;

/// Opaque identity for the remote host that owns a pane.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct HostId(pub u128);

/// Owner and launch identity prevents same-path or reused-pane collisions.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct OwnerBinding {
    pub host: HostId,
    pub owner_epoch: u64,
    pub pane_generation: u64,
    pub launch: u64,
}

impl OwnerBinding {
    pub fn is_valid(self) -> bool {
        self.host.0 != 0 && self.owner_epoch != 0 && self.pane_generation != 0 && self.launch != 0
    }
}

/// Provider-neutral statuses allowed across the managed-remote boundary.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HookStatus {
    Unknown,
    Idle,
    Working,
    NeedsApproval,
    Finished,
    Error,
}

/// A recoverable current-state value. It carries no completion edge or provider payload.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct HookSnapshot {
    pub binding: OwnerBinding,
    pub revision: u64,
    pub status: HookStatus,
}

/// The result of negotiating a managed-remote hook protocol version.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct NegotiatedVersion(u16);

impl NegotiatedVersion {
    /// Negotiate only when the peer explicitly supports this contract version.
    pub fn negotiate(peer_version: u16) -> Option<Self> {
        (peer_version == MANAGED_REMOTE_HOOK_VERSION).then_some(Self(peer_version))
    }

    pub fn version(self) -> u16 {
        self.0
    }
}

/// Boundary rejection reason for a snapshot that cannot update the current owner.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SnapshotRejection {
    InvalidBinding,
    WrongOwner,
    StaleOrDuplicateRevision,
}

/// Disposable current-owner view. A new binding discards the prior host snapshot.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct ManagedRemoteOwner {
    binding: Option<OwnerBinding>,
    snapshot: Option<HookSnapshot>,
}

impl ManagedRemoteOwner {
    /// Bind the observation to a verified live remote launch, resetting recovered state.
    pub fn bind(&mut self, binding: OwnerBinding) -> Result<(), SnapshotRejection> {
        if !binding.is_valid() {
            return Err(SnapshotRejection::InvalidBinding);
        }
        if self.binding != Some(binding) {
            self.binding = Some(binding);
            self.snapshot = None;
        }
        Ok(())
    }

    /// Apply a recovery snapshot only when it belongs to this exact live binding
    /// and advances its revision. Applying it never represents a live completion edge.
    pub fn apply_snapshot(&mut self, snapshot: HookSnapshot) -> Result<(), SnapshotRejection> {
        if !snapshot.binding.is_valid() {
            return Err(SnapshotRejection::InvalidBinding);
        }
        if self.binding != Some(snapshot.binding) {
            return Err(SnapshotRejection::WrongOwner);
        }
        if self
            .snapshot
            .is_some_and(|current| snapshot.revision <= current.revision)
        {
            return Err(SnapshotRejection::StaleOrDuplicateRevision);
        }
        self.snapshot = Some(snapshot);
        Ok(())
    }

    pub fn binding(&self) -> Option<OwnerBinding> {
        self.binding
    }

    pub fn snapshot(&self) -> Option<HookSnapshot> {
        self.snapshot
    }
}

#[cfg(test)]
mod tests {
    use super::{
        HookSnapshot, HookStatus, HostId, MANAGED_REMOTE_HOOK_VERSION, ManagedRemoteOwner,
        NegotiatedVersion, OwnerBinding, SnapshotRejection,
    };

    fn binding(host: u128, epoch: u64, pane: u64, launch: u64) -> OwnerBinding {
        OwnerBinding {
            host: HostId(host),
            owner_epoch: epoch,
            pane_generation: pane,
            launch,
        }
    }

    fn snapshot(binding: OwnerBinding, revision: u64, status: HookStatus) -> HookSnapshot {
        HookSnapshot {
            binding,
            revision,
            status,
        }
    }

    #[test]
    fn negotiates_only_the_supported_contract_and_rejects_older_peers() {
        assert_eq!(
            NegotiatedVersion::negotiate(MANAGED_REMOTE_HOOK_VERSION).map(|v| v.version()),
            Some(MANAGED_REMOTE_HOOK_VERSION)
        );
        assert_eq!(NegotiatedVersion::negotiate(0), None);
        assert_eq!(
            NegotiatedVersion::negotiate(MANAGED_REMOTE_HOOK_VERSION + 1),
            None
        );
    }

    #[test]
    fn accepts_recovery_snapshots_and_rejects_duplicate_or_stale_revisions() {
        let owner_binding = binding(1, 2, 3, 4);
        let mut owner = ManagedRemoteOwner::default();
        owner.bind(owner_binding).expect("valid binding");
        let recovered = snapshot(owner_binding, 0, HookStatus::Working);

        owner.apply_snapshot(recovered).expect("first snapshot");
        assert_eq!(owner.snapshot(), Some(recovered));
        assert_eq!(
            owner.apply_snapshot(recovered),
            Err(SnapshotRejection::StaleOrDuplicateRevision)
        );
        assert_eq!(
            owner.apply_snapshot(snapshot(owner_binding, 0, HookStatus::Finished)),
            Err(SnapshotRejection::StaleOrDuplicateRevision)
        );
        owner
            .apply_snapshot(snapshot(owner_binding, 1, HookStatus::NeedsApproval))
            .expect("newer revision");
    }

    #[test]
    fn host_owner_pane_or_launch_replacement_rejects_old_snapshots() {
        let original = binding(11, 12, 13, 14);
        let mut owner = ManagedRemoteOwner::default();
        owner.bind(original).expect("valid binding");
        owner
            .apply_snapshot(snapshot(original, 5, HookStatus::Finished))
            .expect("initial state");

        for replacement in [
            binding(21, 12, 13, 14),
            binding(11, 22, 13, 14),
            binding(11, 12, 23, 14),
            binding(11, 12, 13, 24),
        ] {
            owner.bind(replacement).expect("valid replacement");
            assert_eq!(owner.snapshot(), None);
            assert_eq!(
                owner.apply_snapshot(snapshot(original, 6, HookStatus::Working)),
                Err(SnapshotRejection::WrongOwner)
            );
            owner.bind(original).expect("rebind original");
        }
    }

    #[test]
    fn rejects_unverified_or_invalid_bindings_without_mutating_current_state() {
        let mut owner = ManagedRemoteOwner::default();
        assert_eq!(
            owner.bind(binding(0, 1, 1, 1)),
            Err(SnapshotRejection::InvalidBinding)
        );
        let valid = binding(1, 1, 1, 1);
        owner.bind(valid).expect("valid binding");
        assert_eq!(
            owner.apply_snapshot(snapshot(binding(1, 0, 1, 1), 1, HookStatus::Idle)),
            Err(SnapshotRejection::InvalidBinding)
        );
        assert_eq!(owner.binding(), Some(valid));
        assert_eq!(owner.snapshot(), None);
    }
}
