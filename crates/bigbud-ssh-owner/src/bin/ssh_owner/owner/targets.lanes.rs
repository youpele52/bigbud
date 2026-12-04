//! Per-target live-lane state (W3.7 follow-up).
//!
//! Masters, PTY, agent proxy and OpenCode leases belong to exactly one resolved
//! target. They live beside the target's transport, trust, storage and reconnect
//! state and move in and out with it, so two targets can hold independent leases
//! at the same time and a teardown for one target cannot reach another's.
//!
//! Nothing here dials or spawns on its own; it is the storage and the checked
//! teardown for leases created by the existing lane implementations.

use super::ErrorCode;
use crate::Token;
#[cfg(any(target_os = "macos", target_os = "linux"))]
use crate::owner::posix_picker;
use crate::owner::terminal;
#[cfg(any(target_os = "macos", target_os = "linux"))]
use crate::owner::{git_upload, opencode, shell_lease, terminal_hook_relay};
use crate::owner_agent_proxy::AgentProxy;

/// The exact target and generation a live lease belongs to. A stale generation
/// or a different target cannot attach to, replay or close the lease.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LeaseScope {
    target: String,
    generation: Token,
}

impl LeaseScope {
    pub(crate) fn new(target: &str, generation: Token) -> Self {
        Self {
            target: target.to_owned(),
            generation,
        }
    }

    pub(crate) fn admits(&self, target: &str, generation: Token) -> bool {
        self.target == target && self.generation == generation
    }
}

/// Live leases owned by one target. Drop order is not relied on: every owner
/// path that retires a target calls [`Lanes::revoke`] and reports uncertainty.
#[derive(Default)]
pub(crate) struct Lanes {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) master: Option<posix_picker::MasterPicker>,
    /// Live terminals and their reservations (bounded per target).
    pub(crate) terminals: terminal::Terminals,
    /// A terminal open whose child could not be identified: fences the target.
    /// An unconfirmed close fences only its own terminal (`Terminals`).
    pub(crate) terminal_uncertain: bool,
    /// The fenced start's child, when it could be identified: a confirmed reap through
    /// it lifts the fence. `None` with the fence set means it is unidentifiable.
    pub(crate) uncertain_launch: Option<crate::owner_terminal::UncertainLaunch>,
    /// The one bounded reap of that child was tried (`terminal_fence_holds`).
    pub(crate) uncertain_reap_tried: std::sync::atomic::AtomicBool,
    pub(crate) agent_proxy: Option<AgentProxy>,
    pub(crate) agent_close_uncertain: bool,
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) opencode: Option<opencode::Lease>,
    /// U15 production Git upload lease (one per target).
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) git_upload: Option<git_upload::Lease>,
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) previews: crate::owner::preview_stream::Leases,
    /// Direct SSH terminal hook relay (one per target).
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) terminal_hook_relay: Option<terminal_hook_relay::Lease>,
    /// W2 T-shell production exec leases (bounded per target).
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) shell: shell_lease::Leases,
    /// W2 T-backend deployment step and client relay leases.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) backend: crate::owner::backend::BackendLanes,
    /// U25 remote-agent control leases (bounded per target).
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) agent_control: crate::owner::agent_control::AgentControlLanes,
    /// W2 T-prov production Pi/Codex provider leases (bounded per target).
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) providers: crate::owner::provider_lease::Leases,
    /// U15 production Git receive (push) lease (one per target).
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) git_receive: Option<crate::owner::git_receive::Lease>,
    /// W2 T-files production guarded-write lane (in-memory draft, no process).
    pub(crate) guarded_write: Option<crate::owner::guarded_write::GuardedWrite>,
    /// E4c patch-save uploads (bound to the generation; staged files live on the host).
    pub(crate) workspace_patch: crate::owner::workspace_patch::PatchLane,
    /// W7 workspace-mode observation: single use, bound to this target's
    /// generation and root, so another target's inspection cannot consume it.
    pub(in crate::owner) workspace_mode: Option<crate::owner::workspace_mode::Observation>,
    /// In-app credential entry channel and bounded attempts (v1.credential.proto).
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) credential: crate::owner::credential::CredentialLane,
}

impl Lanes {
    /// True while this target's PTY writes cannot be resolved. A refusal for one
    /// target never becomes a refusal for another.
    /// An identified child that is confirmed gone no longer fences the target.
    pub(crate) fn terminal_uncertain(&self) -> bool {
        self.terminal_uncertain
            && !self
                .uncertain_launch
                .as_ref()
                .is_some_and(crate::owner_terminal::UncertainLaunch::settled)
    }

    /// Whether the fence still refuses this target's requests. An identified child that is
    /// not yet confirmed gone is terminated and awaited once (bounded, about 3 s) on the
    /// next request for the target: while fenced the client holds every other request, so
    /// that request is the user's Reconnect. An unidentifiable start keeps the fence.
    pub(crate) fn terminal_fence_holds(&self) -> bool {
        use std::sync::atomic::Ordering;
        if !self.terminal_uncertain {
            return false;
        }
        let Some(launch) = &self.uncertain_launch else {
            return true;
        };
        if launch.settled() {
            return false;
        }
        if self.uncertain_reap_tried.swap(true, Ordering::Relaxed) {
            return true;
        }
        let reaped = launch.reap();
        if reaped {
            // Value-free: the server classifies it as `event:terminal_fence_reaped`.
            eprintln!(r#"{{"event":"terminal_fence_reaped"}}"#);
        }
        !reaped
    }

    /// Any terminal outcome still unconfirmed (an ambiguous open, or a close
    /// whose reap was not confirmed). A writer handoff reaps first.
    pub(crate) fn terminals_unsettled(&self) -> bool {
        self.terminal_uncertain() || self.terminals.any_unsettled()
    }

    /// Live control masters and lease records this target holds, counted for the
    /// drain's owner-shutdown report before [`Lanes::revoke`] tears them down.
    pub(crate) fn shutdown_counts(&self) -> (usize, usize) {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let masters = usize::from(
            self.master
                .as_ref()
                .is_some_and(posix_picker::MasterPicker::has_live_master),
        );
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let masters = 0;
        let mut leases = self.terminals.live_count() + usize::from(self.agent_proxy.is_some());
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        {
            leases += usize::from(self.opencode.is_some())
                + self.previews.len()
                + usize::from(self.git_upload.is_some())
                + usize::from(self.terminal_hook_relay.is_some())
                + usize::from(self.git_receive.is_some())
                + self.shell.len()
                + self.backend.len()
                + self.agent_control.len()
                + self.providers.len();
        }
        (masters, leases)
    }

    /// Long-lived SSH sessions this target holds on its master: terminals that
    /// ride it and every running lease (shells, providers, OpenCode, Git
    /// upload/receive, backend steps and relays, agent control and proxies).
    /// One-shot commands are not counted; the budget keeps headroom for them.
    pub(crate) fn master_sessions(&mut self) -> usize {
        let mut sessions = self.terminals.on_master() + usize::from(self.agent_proxy.is_some());
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        {
            self.previews.prune();
            sessions += self.shell.running()
                + self.providers.len()
                + usize::from(self.opencode.is_some())
                + self.previews.len()
                + usize::from(self.git_upload.is_some())
                + usize::from(
                    self.terminal_hook_relay
                        .as_mut()
                        .is_some_and(|relay| !relay.settled_cleanly()),
                )
                + usize::from(self.git_receive.is_some())
                + self.backend.len()
                + self.agent_control.running();
        }
        sessions
    }

    /// Confirmed teardown of every live lease this target owns. One failed reap
    /// cannot skip the others; the first error is returned after all attempts.
    pub(crate) fn revoke(&mut self) -> Result<(), ErrorCode> {
        // Cut-off uploads' staged files are removed by `clean_up` (callers with a transport)
        // or by the next patch request.
        self.workspace_patch.orphan_all();
        let terminal = self.revoke_terminal();
        let agent = self.revoke_agent_proxy();
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let opencode = self.revoke_opencode();
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let opencode = Ok(());
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let git_upload = self
            .git_upload
            .as_mut()
            .map_or(Ok(()), git_upload::Lease::retire)
            .and(
                self.terminal_hook_relay
                    .as_mut()
                    .map_or(Ok(()), terminal_hook_relay::Lease::retire),
            );
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let git_upload = Ok(());
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let shell = self.shell.revoke().and(self.previews.revoke());
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let shell = Ok(());
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let backend = self.backend.revoke().and(self.agent_control.revoke());
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let backend = Ok(());
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let providers = self.providers.revoke();
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let providers = Ok(());
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let git_receive = self
            .git_receive
            .as_mut()
            .map_or(Ok(()), crate::owner::git_receive::Lease::retire);
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let git_receive = Ok(());
        let master = self.revoke_master();
        terminal
            .and(agent)
            .and(opencode)
            .and(git_upload)
            .and(shell)
            .and(backend)
            .and(providers)
            .and(git_receive)
            .and(master)
    }

    pub(crate) fn revoke_terminal(&mut self) -> Result<(), ErrorCode> {
        if self.terminals.has_live() {
            // A terminal whose reap is not confirmed stays, fenced on its own.
            self.terminals.revoke_all()?;
            self.terminals.clear_reservations();
        }
        if self.terminal_uncertain() {
            return Err(ErrorCode::OutcomeUnknown);
        }
        self.terminal_uncertain = false;
        self.uncertain_launch = None;
        Ok(())
    }

    /// Connect/Disconnect are the confirmed reap path for a fenced start: an identified
    /// child is terminated and must be confirmed reaped. An unidentifiable one is
    /// forgotten only on the user's explicit Disconnect (`forget`), never silently: the
    /// owner records it. Answers how the fence was lifted, if it was set.
    pub(crate) fn settle_terminal_fence(
        &mut self,
        forget: bool,
    ) -> Result<Option<&'static str>, ErrorCode> {
        if !self.terminal_uncertain {
            return Ok(None);
        }
        let lifted = match &self.uncertain_launch {
            Some(launch) if launch.settled() || launch.reap() => "terminal_fence_reaped",
            None if forget => "terminal_fence_forgotten",
            _ => return Err(ErrorCode::OutcomeUnknown),
        };
        self.terminal_uncertain = false;
        self.uncertain_launch = None;
        Ok(Some(lifted))
    }

    /// A changed target policy drops this target's cached transport and lanes.
    /// In production a confirmed reap also clears the old trust fault so the
    /// newly resolved policy can open a lease under the same generation. Fixture
    /// lanes keep their prior pause, exactly as before.
    pub(crate) fn invalidate_transport(&mut self) {
        let revoked = self.revoke();
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if revoked.is_ok()
            && let Some(master) = &mut self.master
        {
            master.reset_after_policy_change();
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let _ = revoked;
    }

    pub(crate) fn revoke_agent_proxy(&mut self) -> Result<(), ErrorCode> {
        let Some(proxy) = self.agent_proxy.as_mut() else {
            return if self.agent_close_uncertain {
                Err(ErrorCode::OutcomeUnknown)
            } else {
                Ok(())
            };
        };
        self.agent_close_uncertain = true;
        let result = proxy.close(true, 2_000).map(|_| ());
        if result.is_ok() {
            self.agent_close_uncertain = false;
        }
        result
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) fn revoke_opencode(&mut self) -> Result<(), ErrorCode> {
        self.opencode
            .as_mut()
            .map_or(Ok(()), |lease| lease.retire())
    }

    fn revoke_master(&mut self) -> Result<(), ErrorCode> {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if let Some(master) = &mut self.master {
            return master.retire();
        }
        Ok(())
    }
}
