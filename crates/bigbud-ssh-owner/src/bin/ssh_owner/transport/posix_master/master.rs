use super::{Binding, PrivatePaths, Stamp, recovery, trust_store};
use std::process::Child;

pub(super) struct Master {
    pub(super) binding: Binding,
    pub(super) paths: PrivatePaths,
    pub(super) child: Option<Child>,
    /// Kills `child` when the owner exits, including SIGKILL.
    pub(super) death_watch: Option<super::owner_death::Watch>,
    /// The owner-launched route helper whose pipes are the master's stdio.
    pub(super) connector: Option<Child>,
    /// Kills `connector` when the owner exits, including SIGKILL.
    pub(super) connector_watch: Option<super::owner_death::Watch>,
    pub(super) recovery: Option<recovery::Recovery>,
    pub(super) socket: Option<Stamp>,
    pub(super) closing: bool,
    pub(super) _pin: trust_store::Snapshot,
    pub(super) retirement: Option<crate::owner::retirement::Retirement>,
    pub(super) master_record: Option<crate::owner::retirement::Instance>,
    pub(super) connector_record: Option<crate::owner::retirement::Instance>,
    /// A credential master's published control path; cleared before reap.
    pub(super) published: Option<crate::transport::credential::MuxPath>,
    /// A production key master still starting, and its own ready bound: requests in
    /// the meantime answer `target_connecting` instead of holding the owner.
    pub(super) starting_until: Option<std::time::Instant>,
    /// The key target's route marked "starting" for this master; cleared when the start
    /// ends, including a reap before it was verified.
    pub(super) starting_mux: Option<crate::transport::credential::MuxPath>,
    /// The master's own OpenSSH diagnostics (its stderr): a dial that fails names why the
    /// host could not be reached. A jump leg reads its own (`jump::Diagnostics`) instead.
    pub(super) diagnostics: Option<super::jump::Diagnostics>,
}
