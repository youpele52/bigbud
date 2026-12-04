//! Production master lane: a real verified master for one resolved target.
//!
//! The control path is allocated under the owner's 0700 state root, the
//! target's own identity/trust policy supplies the pin, and only the bound
//! system image is admitted. The caller's request deadline stays the upper
//! bound; a failed policy never reaches a spawn.

use super::{
    AgentIo, ErrorCode, Folders, Instant, LOST, PosixMasterSlot, PrivatePaths, READY_LIMIT,
    Transport, UNAVAILABLE, classify_list_io, launch, session,
};

/// How long the request that starts a master waits for it before answering
/// `target_connecting`; most masters are ready well within this.
const FIRST_WAIT: std::time::Duration = std::time::Duration::from_millis(1_000);
/// How long a later poll waits for a master that is still starting.
const POLL_WAIT: std::time::Duration = std::time::Duration::from_millis(200);
use crate::Token;
use std::path::Path;

impl PosixMasterSlot {
    pub(in super::super::super) fn open_and_list_production_folders(
        &mut self,
        transport: &Transport,
        generation: Token,
        path: Option<&str>,
        deadline: Instant,
        root: &Path,
    ) -> Result<Folders, ErrorCode> {
        let picker = session::Picker::new(path)?;
        if Instant::now() >= deadline {
            return Err(ErrorCode::ListTimedOut);
        }
        // U27: a jump target lists over its route's last leg.
        if let Some(route) = transport.key_route() {
            let (mut state, _) = route.open(transport)?;
            let open = state.as_mut().ok_or(UNAVAILABLE)?;
            return open.with_destination(|slot, generation| {
                slot.list(transport, generation, picker, deadline, false)
            });
        }
        if self.master.is_none() {
            self.open_production_before(transport, generation, deadline, || {
                PrivatePaths::new_owner_private(root)
            })
            .map_err(|error| classify_list_io(error, deadline))?;
        } else {
            self.await_started(transport, generation, POLL_WAIT)?;
        }
        self.list(transport, generation, picker, deadline, false)
    }

    /// Open one long-lived agent session on this target's verified master. The
    /// master is spawned once and reused; no second SSH connection is dialled.
    pub(in super::super::super) fn open_production_agent_session(
        &mut self,
        transport: &Transport,
        generation: Token,
        command: &str,
        deadline: Instant,
        root: &Path,
    ) -> Result<(u32, AgentIo), ErrorCode> {
        if Instant::now() >= deadline {
            return Err(ErrorCode::TransportLost);
        }
        // U27: a jump target's sessions run on its route's last leg.
        if let Some(route) = transport.key_route() {
            let (mut state, _) = route.open(transport)?;
            let open = state.as_mut().ok_or(UNAVAILABLE)?;
            return open.with_destination(|slot, generation| {
                let master = slot.admit(transport, generation)?;
                let pid = master.live_pid()?;
                let control = master.connect(transport, deadline)?;
                session::agent::open(control, command, deadline).map(|io| (pid, io))
            });
        }
        if self.master.is_none() {
            self.open_production_before(transport, generation, deadline, || {
                PrivatePaths::new_owner_private(root)
            })?;
        } else {
            self.await_started(transport, generation, POLL_WAIT)?;
        }
        let result = (|| {
            let master = self.admit(transport, generation)?;
            let pid = master.live_pid()?;
            let control = master.connect(transport, deadline)?;
            session::agent::open(control, command, deadline).map(|io| (pid, io))
        })();
        self.finish_session(transport, generation, result)
    }

    fn open_production_before(
        &mut self,
        transport: &Transport,
        generation: Token,
        deadline: Instant,
        allocate: impl FnOnce() -> Result<PrivatePaths, ErrorCode>,
    ) -> Result<(), ErrorCode> {
        // A credential target's master opens only through the in-app unlock
        // (v1.credential.proto); a key-mode master would fail authentication.
        // An unknown host is answered first: its key is confirmed before any secret.
        transport.require_credential_master()?;
        let ready_by = deadline.min(Instant::now() + READY_LIMIT);
        let mut command = self.prepare_with(
            transport,
            generation,
            allocate,
            &[],
            super::TrustRead::Default,
            true,
        )?;
        let master = self.master.as_mut().ok_or(UNAVAILABLE)?;
        if let Err(error) = master.spawn(&mut command, ready_by) {
            return self.finish_check(generation, Err(error));
        }
        master.starting_until = Some(ready_by);
        // Until it is verified, the target's other commands wait for this master instead
        // of each dialling on its own (`key_master_route`).
        if transport.credential_mode() == crate::transport::credential::CredentialMode::None {
            let mux = transport.credential_mux().clone();
            mux.mark_starting(ready_by);
            master.starting_mux = Some(mux);
        }
        self.await_started(transport, generation, FIRST_WAIT)
    }

    /// A master that is still starting: wait briefly for it. Not ready yet, while its own
    /// bound has not passed, is `target_connecting`: a slow or silent dial to one host never
    /// holds the owner (and so every other host's requests on the shared pipe) for its whole
    /// 10 s. The caller polls again; past the bound the master is reaped as before.
    pub(super) fn await_started(
        &mut self,
        transport: &Transport,
        generation: Token,
        wait: std::time::Duration,
    ) -> Result<(), ErrorCode> {
        let master = self.master.as_mut().ok_or(UNAVAILABLE)?;
        let Some(ready_by) = master.starting_until else {
            return Ok(());
        };
        let result = master
            .await_ready(ready_by.min(Instant::now() + wait))
            .and_then(|()| master.binding.revalidate(transport));
        match result {
            Ok(()) => {
                master.starting_until = None;
                master.starting_mux = None;
                self.publish_key_master(transport);
                Ok(())
            }
            Err(error)
                if error == LOST && Instant::now() < ready_by && master.live_pid().is_ok() =>
            {
                Err(ErrorCode::TargetConnecting)
            }
            Err(error) => {
                if let Some(mux) = master.starting_mux.take() {
                    mux.clear_starting();
                }
                self.finish_check(generation, Err(error))
            }
        }
    }

    /// A key target's verified master also carries the target's other SSH
    /// commands (Git, files, shells, terminals), as a credential master does,
    /// bound to the host key it verified. Cleared before the master is reaped.
    fn publish_key_master(&mut self, transport: &Transport) {
        if transport.credential_mode() != crate::transport::credential::CredentialMode::None {
            return;
        }
        if let Some(master) = &mut self.master
            && master.published.is_none()
        {
            let mux = transport.credential_mux().clone();
            mux.publish(master.paths.socket.clone(), master.binding.key.clone());
            master.published = Some(mux);
        }
    }
}

/// Production PTY admission: only the bound system image, credentials and
/// policy, revalidated without the disposable loopback fixture requirement.
pub(in super::super::super) fn validate_production_image(
    transport: &Transport,
) -> Result<(), ErrorCode> {
    launch::validate_production(transport).map(drop)
}
