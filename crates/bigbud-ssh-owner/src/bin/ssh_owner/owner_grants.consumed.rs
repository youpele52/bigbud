//! The request ids one owner epoch has dispatched, so none is ever dispatched twice.
//!
//! The ledger used to be a plain set capped at 4096 ids per epoch. A session that
//! polls (terminal output and status, heartbeats, stats) reached it in minutes; at
//! the cap the owner refused every further request on every target as
//! `owner_unavailable`, which the client reads as a lost owner. The rules now:
//!
//! - **Verbs fenced by their own operands** (`Kind::Fenced`) are never refused for
//!   room and are not kept in the ledger: a status, replay or inspection read
//!   changes nothing when run twice, terminal input carries its own sequence (a
//!   repeated sequence is refused or answered from its receipt), and a resize to
//!   the same size is a no-op. Their grant is still single use. Their ids are kept
//!   for `RECENT` (60 s, bounded) so a duplicate id is still refused a new grant
//!   in that window. After it, an id last used for a fenced verb could in theory
//!   be granted again for another verb; ids are 128-bit random values a client
//!   never reuses, so that only matters for a client bug, and the fenced verb it
//!   ran first changed nothing.
//! - **Teardown** (`Kind::Teardown`: shutdown, disconnect, close and cancel verbs)
//!   is recorded like any other verb but has a reserve past the capacity, so a
//!   full ledger never blocks cleanup or a drain.
//! - **Every other id** is kept for `RETENTION`, far beyond a grant's 15 s lifetime
//!   and any client retry (a request's own deadline is 60 s, the owner respawn
//!   window 60 s). Within the retention nothing is evicted: a full ledger refuses
//!   new work as capacity (`session_quota`, waited out by the client), never by
//!   forgetting an id.
//!
//! Ids are stored as SHA-256 digests (a fixed 32 bytes each). The owner logs a
//! value-free `grant_ledger_high` record once each time the ledger passes 80 %.

use std::{
    collections::{HashSet, VecDeque},
    time::{Duration, Instant},
};

use sha2::{Digest, Sha256};

use crate::v1::request::Operation;

/// How long a dispatched id stays refused for a new grant.
pub(super) const RETENTION: Duration = Duration::from_secs(10 * 60);
/// Recorded ids at most; ~27 recorded requests per second over the retention.
pub(super) const CAPACITY: usize = 16_384;
/// Extra room teardown verbs may use past `CAPACITY`.
pub(super) const TEARDOWN_RESERVE: usize = 64;
/// How long a fenced verb's id is still refused a new grant.
pub(super) const RECENT: Duration = Duration::from_secs(60);
/// Fenced ids remembered at most (the oldest is forgotten first).
pub(super) const RECENT_CAPACITY: usize = 65_536;
/// The ledger is reported once each time it passes this share of `CAPACITY` (80 %).
const HIGH_WATER: usize = CAPACITY / 5 * 4;

type Id = [u8; 32];

fn digest(id: &[u8]) -> Id {
    Sha256::digest(id).into()
}

/// How a verb is treated by the ledger.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Kind {
    Fenced,
    Teardown,
    Recorded,
}

/// One bounded set of ids with insertion times.
#[derive(Default)]
struct Window {
    ids: HashSet<Id>,
    order: VecDeque<(Instant, Id)>,
}

impl Window {
    fn sweep(&mut self, now: Instant, keep: Duration) {
        while let Some((at, _)) = self.order.front() {
            if now.saturating_duration_since(*at) < keep {
                break;
            }
            self.pop_oldest();
        }
    }

    fn pop_oldest(&mut self) {
        if let Some((_, id)) = self.order.pop_front() {
            self.ids.remove(&id);
        }
    }

    fn insert(&mut self, id: Id, now: Instant) {
        if self.ids.insert(id) {
            self.order.push_back((now, id));
        }
    }
}

#[derive(Default)]
pub(super) struct Consumed {
    recorded: Window,
    recent: Window,
    high: bool,
}

impl Consumed {
    pub(super) fn contains(&mut self, id: &[u8], now: Instant) -> bool {
        self.recent.sweep(now, RECENT);
        let id = digest(id);
        self.recorded.ids.contains(&id) || self.recent.ids.contains(&id)
    }

    /// Room for one more dispatch of `kind`, once ids past their retention are dropped.
    pub(super) fn has_room(&mut self, kind: Kind, now: Instant) -> bool {
        self.recorded.sweep(now, RETENTION);
        let len = self.recorded.ids.len();
        if len < HIGH_WATER * 7 / 8 {
            self.high = false;
        }
        match kind {
            Kind::Fenced => true,
            Kind::Teardown => len < CAPACITY + TEARDOWN_RESERVE,
            Kind::Recorded => len < CAPACITY,
        }
    }

    pub(super) fn insert(&mut self, id: &[u8], kind: Kind, now: Instant) {
        let id = digest(id);
        if kind == Kind::Fenced {
            self.recent.sweep(now, RECENT);
            if self.recent.ids.len() >= RECENT_CAPACITY {
                self.recent.pop_oldest();
            }
            self.recent.insert(id, now);
            return;
        }
        self.recorded.insert(id, now);
        if !self.high && self.recorded.ids.len() >= HIGH_WATER {
            self.high = true;
            // Value-free: the server classifies it as `event:grant_ledger_high`.
            eprintln!(r#"{{"event":"grant_ledger_high"}}"#);
        }
    }

    #[cfg(test)]
    pub(super) fn len(&self) -> usize {
        self.recorded.ids.len()
    }

    #[cfg(test)]
    pub(super) fn recent_len(&self) -> usize {
        self.recent.ids.len()
    }

    #[cfg(test)]
    pub(super) fn is_high(&self) -> bool {
        self.high
    }
}

/// How the ledger treats `operation` (see the module).
pub(super) fn kind_of(operation: &Operation) -> Kind {
    match operation {
        Operation::TerminalStatus(_)
        | Operation::TerminalReplay(_)
        | Operation::TerminalInput(_)
        | Operation::TerminalResize(_)
        | Operation::TerminalCwd(_)
        | Operation::TerminalInspect(_)
        | Operation::ListTerminalShells(_)
        | Operation::SampleSystemStatus(_)
        | Operation::ShellStatus(_)
        | Operation::ProviderLeaseStatus(_)
        | Operation::OpencodeStatus(_)
        | Operation::GitUploadStatus(_)
        | Operation::TerminalHookRelayStatus(_)
        | Operation::GitReceiveStatus(_)
        | Operation::AgentControlStatus(_)
        | Operation::AgentProxyStatus(_)
        | Operation::AgentProxyLeaseStatus(_)
        | Operation::DeploymentStepStatus(_)
        | Operation::ClientRelayLeaseStatus(_) => Kind::Fenced,
        Operation::OwnerShutdown(_)
        | Operation::Disconnect(_)
        | Operation::CloseTerminal(_)
        | Operation::CancelTerminalReservation(_)
        | Operation::ShellClose(_)
        | Operation::ProviderLeaseClose(_)
        | Operation::OpencodeClose(_)
        | Operation::GitUploadClose(_)
        | Operation::TerminalHookRelayClose(_)
        | Operation::GitReceiveClose(_)
        | Operation::AgentProxyClose(_)
        | Operation::AgentProxyLeaseClose(_)
        | Operation::ClientRelayLeaseClose(_)
        | Operation::PeerRelayClose(_)
        | Operation::DeploymentStepCancel(_)
        | Operation::AgentControlCancel(_)
        | Operation::CredentialLock(_)
        | Operation::KeyboardInteractiveCancel(_) => Kind::Teardown,
        _ => Kind::Recorded,
    }
}
