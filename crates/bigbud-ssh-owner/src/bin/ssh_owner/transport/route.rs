//! U27 production jump route of one alias target.
//!
//! The target's transport owns its hop transports (each with its own policy,
//! identity, agent and known_hosts) and the route state. The route opens on
//! first use, after the owner attached its private state root, and every lane
//! of the target multiplexes over the last leg's master. Dropping the
//! transport (a policy or generation change) retires the route in reverse.

use super::posix_master::jump::{Failure, Route, Stage};
use super::{ErrorCode, Transport};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// One leg's handshake bound; a route's deadline is this per leg.
const LEG_DEADLINE: Duration = Duration::from_secs(10);

pub(crate) struct JumpRoute {
    hops: Vec<Transport>,
    state: Mutex<Option<Route>>,
    /// The 1-based leg of the last route failure, for the wire's `JumpFailure`.
    failure: Mutex<Option<(usize, Stage)>>,
}

impl JumpRoute {
    pub(super) fn hops(&self) -> &[Transport] {
        &self.hops
    }

    pub(super) fn with_state_mut<T>(
        &self,
        operation: impl FnOnce(&mut Route) -> Result<T, ErrorCode>,
    ) -> Result<T, ErrorCode> {
        let mut state = self.state.lock().map_err(|_| ErrorCode::OwnerUnavailable)?;
        operation(state.as_mut().ok_or(ErrorCode::OwnerUnavailable)?)
    }

    fn remember(&self, leg: usize, stage: Stage) {
        if let Ok(mut failure) = self.failure.lock() {
            *failure = Some((leg, stage));
        }
    }
}

impl Transport {
    /// Attaches the ordered hop transports; the destination is `self`.
    pub(crate) fn attach_jump_hops(&mut self, hops: Vec<Transport>) {
        if !hops.is_empty() {
            self.route = Some(JumpRoute {
                hops,
                state: Mutex::new(None),
                failure: Mutex::new(None),
            });
        }
    }

    pub(super) fn jump_route(&self) -> Option<&JumpRoute> {
        self.route.as_ref()
    }

    /// The route whose last leg the lanes use: a key destination's. A
    /// credential destination's master is the target's own unlocked master.
    pub(super) fn key_route(&self) -> Option<&JumpRoute> {
        self.route
            .as_ref()
            .filter(|_| self.credential == super::credential::CredentialMode::None)
    }

    /// The owner's private state root and retirement journal for the route's
    /// leg masters. Set once, before the first lane opens the route.
    pub(crate) fn attach_route_root(
        &self,
        root: PathBuf,
        retirement: Option<crate::owner::retirement::Retirement>,
    ) -> Result<(), ErrorCode> {
        let _ = self.proxy_root.set(root.clone());
        let Some(route) = &self.route else {
            return Ok(());
        };
        let mut state = route
            .state
            .lock()
            .map_err(|_| ErrorCode::OwnerUnavailable)?;
        if state.is_none() {
            let generation = crate::random_token().map_err(|_| ErrorCode::OwnerUnavailable)?;
            *state = Some(Route::production(generation, root, retirement));
        }
        Ok(())
    }

    /// The last leg's control path for this target's lanes, opening the route
    /// when needed; `None` for a direct target.
    pub(super) fn jump_mux(
        &self,
        pin: &super::trust_store::Pin,
    ) -> Result<Option<PathBuf>, ErrorCode> {
        let Some(route) = &self.route else {
            return Ok(None);
        };
        // A credential destination's unlocked master rides the route itself
        // (`jump.credential.rs`); every lane multiplexes over that master.
        if self.credential != super::credential::CredentialMode::None {
            return self.credential_route(pin);
        }
        route.open(self).map(|(_, socket)| Some(socket))
    }

    /// Whether a host-key scan or other direct dial would bypass the route.
    pub(super) fn has_jump_route(&self) -> bool {
        self.route.is_some()
    }

    /// Retires every leg in reverse order (owner shutdown or target teardown).
    pub(crate) fn retire_jump_route(&self) -> Result<(), ErrorCode> {
        let Some(route) = &self.route else {
            return Ok(());
        };
        let mut state = route
            .state
            .lock()
            .map_err(|_| ErrorCode::OwnerUnavailable)?;
        match state.as_mut() {
            Some(open) => open.retire().map_err(|failure| failure.code),
            None => Ok(()),
        }
    }
}

impl JumpRoute {
    /// Ensures the route is open and returns its locked state with the last
    /// leg's control path. The lock serializes route changes per target.
    pub(super) fn open<'a>(
        &'a self,
        destination: &'a Transport,
    ) -> Result<(MutexGuard<'a, Option<Route>>, PathBuf), ErrorCode> {
        let mut state = self.state.lock().map_err(|_| ErrorCode::OwnerUnavailable)?;
        let route = state.as_mut().ok_or(ErrorCode::OwnerUnavailable)?;
        let legs = self
            .hops
            .iter()
            .chain(std::iter::once(destination))
            .collect::<Vec<_>>();
        let deadline = Instant::now() + LEG_DEADLINE * u32::try_from(legs.len()).unwrap_or(1);
        let socket = route.ensure(&legs, deadline).map_err(|failure: Failure| {
            self.remember(failure.leg, failure.stage);
            failure.code
        })?;
        Ok((state, socket))
    }
}

impl Transport {
    /// Remembers which leg failed a trust step and passes its code through.
    pub(super) fn record_jump_failure(&self, leg: usize, code: ErrorCode) -> ErrorCode {
        if let Some(route) = &self.route {
            route.remember(leg, Stage::Handshake);
        }
        code
    }

    pub(super) fn clear_jump_failure(&self) {
        if let Some(route) = &self.route
            && let Ok(mut failure) = route.failure.lock()
        {
            *failure = None;
        }
    }

    /// The leg and stage of this route's last failure, consumed once.
    pub(crate) fn take_jump_failure(&self) -> Option<crate::v1::JumpFailure> {
        let route = self.route.as_ref()?;
        let (leg, stage) = route.failure.lock().ok()?.take()?;
        Some(crate::v1::JumpFailure {
            leg: u32::try_from(leg).ok()?,
            stage: stage.wire().into(),
        })
    }
}
