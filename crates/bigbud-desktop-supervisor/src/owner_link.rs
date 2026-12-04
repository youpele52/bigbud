//! Health of the link between the supervisor and the server that owns it.
//!
//! The server talks to the supervisor over stdio and sends it heartbeats, so
//! every owner frame is proof of life. `OwnerLink` feeds those frames into
//! [`TransportHealth`], turns its decisions into `MetricsSnapshot` link fields,
//! and decides when an unsolicited snapshot must be pushed to the owner.

use crate::{ConnectionAction, ConnectionState, TransportHealth, v1};

/// Owners that advertise at least this minor consume pushed link snapshots.
pub const LINK_REPORT_PROTOCOL_MINOR: u32 = 5;

/// A watchdog tick later than this means the supervisor itself was not running.
const LOCAL_STALL_GRACE_MS: u64 = 2_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LinkTiming {
    /// Owner silence after which the supervisor pushes a heartbeat snapshot.
    pub heartbeat_interval_ms: u64,
    pub suspect_after_ms: u64,
    pub reconnect_after_ms: u64,
}

impl Default for LinkTiming {
    /// The server heartbeats every 5 s, so a healthy owner never lets the
    /// supervisor's own heartbeat fire; three missed beats mark the link suspect
    /// and four request a reconnect, matching the server's 20 s request timeout.
    fn default() -> Self {
        Self {
            heartbeat_interval_ms: 10_000,
            suspect_after_ms: 15_000,
            reconnect_after_ms: 20_000,
        }
    }
}

#[derive(Debug)]
pub struct OwnerLink {
    health: TransportHealth,
    reports_enabled: bool,
    reported: v1::LinkState,
    heartbeat_due: bool,
    last_tick_ms: Option<u64>,
}

impl OwnerLink {
    pub fn new(timing: LinkTiming) -> Self {
        Self {
            health: TransportHealth::new(
                timing.heartbeat_interval_ms,
                timing.suspect_after_ms,
                timing.reconnect_after_ms,
            ),
            reports_enabled: false,
            reported: v1::LinkState::Disconnected,
            heartbeat_due: false,
            last_tick_ms: None,
        }
    }

    pub fn state(&self) -> &ConnectionState {
        self.health.state()
    }

    /// The owner completed the handshake. Its client instance id is its server
    /// epoch. The `Replay` decision is carried out by the owner, which replays
    /// from its acknowledged cursor when it attaches each consumer.
    pub fn handshake(&mut self, server_epoch: String, owner_minor: u32, now_ms: u64) {
        self.reports_enabled = owner_minor >= LINK_REPORT_PROTOCOL_MINOR;
        self.health.start_connecting();
        let _replay = self.health.connected(server_epoch, now_ms);
        self.reported = self.link_state();
    }

    /// Any frame from the owner proves the link is alive. An owner that speaks
    /// again after a reconnect request was not restarted, so the link is live.
    pub fn observe_owner_frame(&mut self, now_ms: u64) {
        let ConnectionState::Reconnecting {
            server_epoch: Some(server_epoch),
        } = self.health.state()
        else {
            self.health.observed_protocol_frame(now_ms);
            return;
        };
        let server_epoch = server_epoch.clone();
        let _replay = self.health.connected(server_epoch, now_ms);
        self.health.caught_up();
    }

    /// Advances the link from the supervisor's own answers to an owner frame.
    pub fn observe_responses(&mut self, responses: &[v1::Frame], now_ms: u64) {
        for frame in responses {
            match &frame.payload {
                Some(v1::frame::Payload::ConsumerAttached(_)) => {
                    self.health.caught_up();
                    self.health.bootstrap_installed();
                }
                Some(v1::frame::Payload::BaselineInstalled(_)) => {
                    self.health.bootstrap_installed();
                }
                Some(v1::frame::Payload::Heartbeat(_)) => {
                    self.health.caught_up();
                    self.health.heartbeat_exchanged(now_ms);
                }
                // An overloaded consumer's queue was discarded, so the
                // supervisor can no longer replay it; the owner must re-establish
                // the consumer from durable state.
                Some(v1::frame::Payload::RecoveryRequired(recovery))
                    if recovery.kind == v1::RecoveryKind::Overload as i32 =>
                {
                    let _bootstrap = self.health.replay_unavailable();
                }
                _ => {}
            }
        }
    }

    pub fn shutdown(&mut self) {
        self.health.shutdown();
    }

    pub fn tick(&mut self, now_ms: u64) -> ConnectionAction {
        if let Some(last_tick_ms) = self.last_tick_ms {
            let gap_ms = now_ms.saturating_sub(last_tick_ms);
            if gap_ms > LOCAL_STALL_GRACE_MS {
                self.health.excuse_local_stall(gap_ms);
            }
        }
        self.last_tick_ms = Some(now_ms);
        let action = self.health.tick(now_ms);
        if action == ConnectionAction::SendHeartbeat {
            self.heartbeat_due = true;
        }
        action
    }

    /// Fills the protocol 1.5 link fields of a metrics snapshot.
    pub fn annotate(&self, snapshot: &mut v1::MetricsSnapshot, now_ms: u64) {
        let state = self.link_state();
        snapshot.link_state = state as i32;
        snapshot.link_silence_ms = match state {
            v1::LinkState::Disconnected | v1::LinkState::Connecting => 0,
            _ => self.health.silence_ms(now_ms),
        };
    }

    /// Returns a snapshot to push when the link entered or left `Suspect` or
    /// `Reconnecting`, or when a heartbeat is due. Owners older than protocol
    /// 1.5 would queue unsolicited frames, so they never receive one.
    pub fn report(
        &mut self,
        metrics: impl FnOnce() -> v1::MetricsSnapshot,
        now_ms: u64,
    ) -> Option<v1::Frame> {
        let state = self.link_state();
        let notable = |state: v1::LinkState| {
            matches!(state, v1::LinkState::Suspect | v1::LinkState::Reconnecting)
        };
        let changed = state != self.reported && (notable(state) || notable(self.reported));
        self.reported = state;
        let heartbeat = std::mem::take(&mut self.heartbeat_due);
        if !self.reports_enabled || !(changed || heartbeat) {
            return None;
        }
        let mut snapshot = metrics();
        self.annotate(&mut snapshot, now_ms);
        Some(v1::Frame {
            payload: Some(v1::frame::Payload::MetricsSnapshot(snapshot)),
        })
    }

    fn link_state(&self) -> v1::LinkState {
        match self.health.state() {
            ConnectionState::Disconnected => v1::LinkState::Disconnected,
            ConnectionState::Connecting => v1::LinkState::Connecting,
            ConnectionState::CatchingUp { .. } => v1::LinkState::CatchingUp,
            ConnectionState::Live { .. } => v1::LinkState::Live,
            ConnectionState::Suspect { .. } => v1::LinkState::Suspect,
            ConnectionState::Reconnecting { .. } => v1::LinkState::Reconnecting,
            ConnectionState::BootstrapRequired { .. } => v1::LinkState::BootstrapRequired,
            ConnectionState::ShuttingDown => v1::LinkState::ShuttingDown,
        }
    }
}

#[cfg(test)]
#[path = "owner_link.tests.rs"]
mod tests;
