//! Multi-leg route lifecycle. The key-only fixture route runs in the mounted
//! Linux fixture; the U27 production route (macOS and Linux) runs the same
//! legs with each leg's own production policy under the owner state root.
//! Every leg gets an exact independently resolved descriptor and owned master.

pub(in crate::transport::posix_master) mod diagnostic;
#[cfg(target_os = "linux")]
mod observe;
pub(in crate::transport) mod probe_production;
#[cfg(target_os = "linux")]
pub(crate) use observe::maybe_observe_key;
#[path = "jump.credential.rs"]
mod credential;
#[path = "jump.production.rs"]
mod production;
#[path = "jump.trust.rs"]
mod trust;

#[cfg(target_os = "linux")]
use super::launch::validate_fixture_for_auth;
use super::*;
pub(in crate::transport::posix_master) use diagnostic::Diagnostics;
use std::{collections::HashSet, net::SocketAddr, process::Stdio};

const MAX_LEGS: usize = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::transport) enum Stage {
    Admission,
    Forward,
    Handshake,
    #[cfg(target_os = "linux")]
    Listing,
    Retirement,
}

#[derive(Debug, PartialEq, Eq)]
pub(in crate::transport) struct Failure {
    pub(in crate::transport) leg: usize,
    pub(in crate::transport) stage: Stage,
    pub(in crate::transport) code: ErrorCode,
}

pub(in crate::transport) struct Route {
    generation: Token,
    lease_root: Option<std::path::PathBuf>,
    retirement: Option<crate::owner::retirement::Retirement>,
    legs: Vec<(PosixMasterSlot, Option<UnixStream>)>,
    /// U27: legs use the production image, policy and owner-private paths.
    production: bool,
    /// The forward carrying a credential destination's master, which lives
    /// in the target's own master slot (see `jump.credential.rs`).
    destination_forward: Option<UnixStream>,
}

impl Route {
    #[cfg(target_os = "linux")]
    pub(in crate::transport) fn new(
        generation: Token,
        lease_root: Option<std::path::PathBuf>,
        retirement: Option<crate::owner::retirement::Retirement>,
    ) -> Self {
        Self {
            generation,
            lease_root,
            retirement,
            legs: Vec::new(),
            production: false,
            destination_forward: None,
        }
    }

    #[cfg(target_os = "linux")]
    pub(in crate::transport) fn matches(&self, generation: Token) -> bool {
        self.generation == generation
    }

    #[cfg(target_os = "linux")]
    pub(in crate::transport) fn browse(
        &mut self,
        route: &[&Transport],
        path: Option<&str>,
        deadline: Instant,
    ) -> Result<Folders, Failure> {
        let result = (|| {
            session::Picker::new(path).map_err(|code| Failure {
                leg: 0,
                stage: Stage::Admission,
                code,
            })?;
            self.preflight(route, deadline)?;
            if self.legs.is_empty() {
                self.start(route, deadline)?;
            }
            self.list(route, path, deadline)
        })();
        if let Err(failure) = &result
            && !matches!(
                failure.code,
                ErrorCode::InvalidOperands | ErrorCode::ListPathUnavailable | ErrorCode::ListFailed
            )
        {
            self.retire()?;
        }
        result
    }

    fn preflight(&self, route: &[&Transport], deadline: Instant) -> Result<(), Failure> {
        let fail = |leg, code| Failure {
            leg,
            stage: Stage::Admission,
            code,
        };
        if !(2..=MAX_LEGS).contains(&route.len()) || Instant::now() >= deadline {
            return Err(fail(0, ErrorCode::ConfigUnsupported));
        }
        // A started prefix (a trust walk's verified legs) is kept.
        if self.legs.len() > route.len() {
            return Err(fail(0, UNAVAILABLE));
        }
        // The production state root is shared by every target, so only the
        // fixture route scans it for residue (see `new_owner_private`).
        if self.legs.is_empty()
            && !self.production
            && let Some(root) = &self.lease_root
        {
            paths::require_no_residual_lease(root).map_err(|code| fail(0, code))?;
        }
        let mut endpoints = HashSet::new();
        let mut lease_roots = HashSet::new();
        for (index, transport) in route.iter().enumerate() {
            let leg = index + 1;
            let config = &transport.config;
            if self.production {
                // Each leg's image and policy are revalidated by its link.
                if !endpoints.insert((config.host, config.port)) {
                    return Err(fail(leg, ErrorCode::ConfigUnsupported));
                }
            } else {
                #[cfg(target_os = "linux")]
                transport
                    .images
                    .require_mounted_linux_fixture()
                    .map_err(|code| fail(leg, code))?;
                // The key-only fixture route exists only in the Linux fixture.
                #[cfg(not(target_os = "linux"))]
                return Err(fail(leg, ErrorCode::ConfigUnsupported));
                #[cfg(target_os = "linux")]
                validate_fixture_for_auth(transport, false).map_err(|code| fail(leg, code))?;
            }
            // Only the fixture route keys lease roots by identity directory; a
            // production password destination may bind no identity at all.
            if !self.production {
                let root = config
                    .identity
                    .parent()
                    .ok_or_else(|| fail(leg, UNAVAILABLE))?;
                if !endpoints.insert((config.host, config.port))
                    || self.lease_root.is_none() && !lease_roots.insert(root)
                {
                    return Err(fail(leg, ErrorCode::ConfigUnsupported));
                }
            }
            transport
                .pin()
                .and_then(|pin| pin.ok_or(ErrorCode::TrustRequired))
                .map_err(|code| fail(leg, code))?;
            if let Some((slot, _)) = self.legs.get(index) {
                let master = slot.master.as_ref().ok_or_else(|| fail(leg, UNAVAILABLE))?;
                if !Arc::ptr_eq(&master.binding.scope, &transport.config) || master.closing {
                    return Err(fail(leg, UNAVAILABLE));
                }
            }
        }
        Ok(())
    }

    fn start(&mut self, route: &[&Transport], deadline: Instant) -> Result<(), Failure> {
        for index in self.legs.len()..route.len() {
            self.start_leg(route, index, deadline)?;
        }
        Ok(())
    }

    /// A direct-tcpip forward to `route[index]` over the last started leg's
    /// master, or `None` for the first leg. Legs before `index` are started.
    fn forward_to(
        &mut self,
        route: &[&Transport],
        index: usize,
        deadline: Instant,
    ) -> Result<Option<(session::forward::ForwardIo, UnixStream)>, Failure> {
        let error = |leg, stage, code| Failure { leg, stage, code };
        let transport = route
            .get(index)
            .ok_or_else(|| error(index + 1, Stage::Admission, UNAVAILABLE))?;
        if self.legs.len() != index {
            return Err(error(index + 1, Stage::Admission, UNAVAILABLE));
        }
        let Some((previous, _)) = self.legs.last_mut() else {
            return Ok(None);
        };
        let preceding = index
            .checked_sub(1)
            .and_then(|prior| route.get(prior))
            .ok_or_else(|| error(index + 1, Stage::Admission, UNAVAILABLE))?;
        // Only what the previous leg writes about this forward may decide it was refused.
        if let Some(diagnostics) = previous.leg_diagnostics.as_ref() {
            diagnostics.drain();
        }
        let control = previous
            .admit(preceding, self.generation)
            .and_then(|master| master.connect(preceding, deadline))
            .map_err(|code| error(index, Stage::Handshake, code))?;
        let endpoint = SocketAddr::new(transport.config.host, transport.config.port);
        let opened = session::forward::open_forward(control, endpoint, deadline, self.production);
        opened.map(Some).map_err(|code| {
            error(
                index + 1,
                Stage::Forward,
                self.refused_by_previous_leg(index, code, index + 1 == route.len()),
            )
        })
    }

    fn start_leg(
        &mut self,
        route: &[&Transport],
        index: usize,
        deadline: Instant,
    ) -> Result<(), Failure> {
        let error = |stage, code| Failure {
            leg: index + 1,
            stage,
            code,
        };
        let transport = *route
            .get(index)
            .ok_or_else(|| error(Stage::Admission, UNAVAILABLE))?;
        let (io, forward) = match self.forward_to(route, index, deadline)? {
            Some((stream, forward)) => (Some(stream), Some(forward)),
            None => (None, None),
        };
        self.legs
            .push((PosixMasterSlot::new(self.retirement.clone()), forward));
        let Some((slot, _)) = self.legs.last_mut() else {
            return Err(error(Stage::Admission, UNAVAILABLE));
        };
        // U27: every leg's handshake has its own 10 s bound inside the
        // request deadline.
        let leg_deadline = deadline.min(Instant::now() + READY_LIMIT);
        let started = Self::launch(
            slot,
            transport,
            self.generation,
            (self.lease_root.as_deref(), self.production),
            io,
            leg_deadline,
            index + 1 < route.len(),
        );
        let last = index + 1 == route.len();
        started.map_err(|code| {
            error(
                Stage::Handshake,
                self.refused_by_previous_leg(index, code, last),
            )
        })
    }

    fn launch(
        slot: &mut PosixMasterSlot,
        transport: &Transport,
        generation: Token,
        (lease_root, production): (Option<&Path>, bool),
        io: Option<session::forward::ForwardIo>,
        deadline: Instant,
        hop: bool,
    ) -> Result<(), ErrorCode> {
        let root = transport.config.identity.parent().ok_or(UNAVAILABLE)?;
        let mut command = slot.prepare_link(
            transport,
            generation,
            || match lease_root {
                Some(root) if production => PrivatePaths::new_owner_private(root),
                #[cfg(target_os = "linux")]
                Some(root) => PrivatePaths::new_in_route(root),
                _ => PrivatePaths::new_in(root),
            },
            &[],
            TrustRead::Default,
            super::LinkMode {
                forwarded: io.is_some(),
                production,
            },
        )?;
        if let Some(io) = io {
            command
                .stdin(Stdio::from(io.input))
                .stdout(Stdio::from(io.output));
        }
        let (diagnostics, stderr) = Diagnostics::new()?;
        command.stderr(stderr);
        let master = slot.admit(transport, generation)?;
        let started = master.spawn(&mut command, deadline);
        drop(command);
        started?;
        master
            .await_ready(deadline)
            .map_err(|error| diagnostics.classify(error, hop))?;
        master.binding.revalidate(transport)?;
        slot.leg_diagnostics = Some(diagnostics);
        Ok(())
    }

    /// A leg that could not start because the previous leg's jump host refused to forward
    /// to it (a route refusal no retry can fix), or could not reach it: the destination's
    /// own cause when it is the `last` leg, else a jump host that could not be reached.
    fn refused_by_previous_leg(&self, index: usize, code: ErrorCode, last: bool) -> ErrorCode {
        if code != LOST {
            return code;
        }
        let failure = index
            .checked_sub(1)
            .and_then(|previous| self.legs.get(previous))
            .and_then(|(slot, _)| slot.leg_diagnostics.as_ref())
            .and_then(Diagnostics::forward_failure);
        match failure {
            Some(ErrorCode::RouteUnavailable) => ErrorCode::RouteUnavailable,
            Some(cause) if last => cause,
            Some(cause) => crate::ssh_unreachable::as_hop(cause),
            None => code,
        }
    }

    #[cfg(target_os = "linux")]
    fn list(
        &mut self,
        route: &[&Transport],
        path: Option<&str>,
        deadline: Instant,
    ) -> Result<Folders, Failure> {
        for (index, (transport, (slot, _))) in route.iter().zip(self.legs.iter_mut()).enumerate() {
            slot.admit(transport, self.generation)
                .and_then(|master| master.connect(transport, deadline))
                .map_err(|code| Failure {
                    leg: index + 1,
                    stage: Stage::Handshake,
                    code,
                })?;
        }
        let result = (|| {
            let (slot, _) = self.legs.last_mut().ok_or(UNAVAILABLE)?;
            let destination = route.last().ok_or(UNAVAILABLE)?;
            slot.list(
                destination,
                self.generation,
                session::Picker::new(path)?,
                deadline,
                false,
            )
        })();
        result.map_err(|code| Failure {
            leg: route.len(),
            stage: Stage::Listing,
            code,
        })
    }

    pub(in crate::transport) fn retire(&mut self) -> Result<(), Failure> {
        self.destination_forward = None;
        loop {
            let leg = self.legs.len();
            let Some((slot, _)) = self.legs.last_mut() else {
                return Ok(());
            };
            slot.invalidate(self.generation).map_err(|code| Failure {
                leg,
                stage: Stage::Retirement,
                code,
            })?;
            self.legs.pop();
        }
    }
}

impl Drop for Route {
    fn drop(&mut self) {
        let _ = self.retire();
    }
}
