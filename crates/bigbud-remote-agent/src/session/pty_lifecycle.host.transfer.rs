//! Host-wide lifecycle state across an in-place upgrade: policy, notices, lost terminals and
//! the orphan clock.

use std::path::Path;
use std::sync::Arc;

use bigbud_protocol::handoff::{HostHandoff, LostTerminal, decode_message, encode_message};
use bigbud_protocol::v1;

use super::{HostLifecycle, HostOptions, NOTICE_RING, lock, policy_to_wire};
use crate::terminal_spool::SpoolState;

impl HostLifecycle {
    pub(crate) fn export(&self, handoff: &mut HostHandoff) {
        {
            let slot = lock(&self.policy);
            handoff.host_policy =
                encode_message(&policy_to_wire(slot.state.current(), slot.pressure_enabled));
        }
        {
            let ring = lock(&self.notices);
            handoff.next_notice_id = ring.next_id;
            handoff.notices = ring.entries.iter().map(encode_message).collect();
        }
        handoff.lost = self
            .lost_ptys()
            .into_iter()
            .map(|(pty_id, lost_at_ms)| LostTerminal { pty_id, lost_at_ms })
            .collect();
        handoff.orphaned_since_ms = self.orphaned_since();
    }

    /// The same host in its next program. Terminals in `handoff` are alive, so the startup
    /// sweep must not mark their histories as lost.
    pub(crate) fn resume(
        epoch: &str,
        state_root: &Path,
        options: HostOptions,
        handoff: &HostHandoff,
    ) -> Arc<Self> {
        let live = handoff
            .terminals
            .iter()
            .filter(|terminal| terminal.lifecycle.as_ref().is_some_and(|life| life.spool))
            .map(|terminal| terminal.id.clone())
            .collect::<Vec<_>>();
        let host = Self::open(epoch, Some(state_root), options, &live);
        if let Some(wire) = decode_message::<v1::HostPolicy>(&handoff.host_policy) {
            let _effective = host.apply_policy(Some(&wire));
        }
        {
            let mut ring = lock(&host.notices);
            ring.next_id = handoff.next_notice_id.max(1);
            ring.entries = handoff
                .notices
                .iter()
                .filter_map(|bytes| decode_message(bytes))
                .take(NOTICE_RING)
                .collect();
        }
        // Every owner's connection ended with the old program.
        *lock(&host.orphaned_since) = Some(handoff.orphaned_since_ms.unwrap_or(host.now_ms()));
        host
    }

    /// A terminal that did not survive the switch: its history stays available, as after a
    /// host crash.
    pub(crate) fn lose(&self, pty_id: &str) {
        let now = self.now_ms();
        if let Some(store) = self.spool()
            && store.mark(pty_id, SpoolState::Lost, now).is_ok()
        {
            lock(&self.lost).insert(pty_id.to_owned(), now);
        }
    }
}
