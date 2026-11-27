//! Production master lane: a real verified master for one resolved target.
//!
//! The control path is allocated under the owner's 0700 state root, the
//! target's own identity/trust policy supplies the pin, and only the bound
//! system image is admitted. The caller's request deadline stays the upper
//! bound; a failed policy never reaches a spawn.

use super::{
    AgentIo, ErrorCode, Folders, Instant, PosixMasterSlot, PrivatePaths, READY_LIMIT, Transport,
    UNAVAILABLE, classify_list_io, launch, session,
};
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
        let result = (|| {
            master.spawn(&mut command, ready_by)?;
            master.await_ready(ready_by)?;
            master.binding.revalidate(transport)
        })();
        self.finish_check(generation, result)?;
        self.publish_key_master(transport);
        Ok(())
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
