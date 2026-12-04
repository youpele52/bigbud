//! U27 production route: jump legs first, the destination last. Every lane of
//! the target multiplexes over the last leg's master; the earlier legs only
//! carry its byte stream. Any failed or dropped leg retires the whole route in
//! reverse order, and the next request rebuilds it.

use super::*;

impl Route {
    /// A production route under the owner's private state root. Each leg's
    /// master gets its own retirement record from `retirement`.
    pub(in crate::transport) fn production(
        generation: Token,
        root: std::path::PathBuf,
        retirement: Option<crate::owner::retirement::Retirement>,
    ) -> Self {
        Self {
            generation,
            lease_root: Some(root),
            retirement,
            legs: Vec::new(),
            production: true,
            destination_forward: None,
        }
    }

    /// Opens the route if needed and returns the last leg's control path. A
    /// live route is checked leg by leg first; one lost leg retires the route
    /// and it is rebuilt within this same deadline.
    pub(in crate::transport) fn ensure(
        &mut self,
        route: &[&Transport],
        deadline: Instant,
    ) -> Result<std::path::PathBuf, Failure> {
        if !self.production {
            return Err(Failure {
                leg: 0,
                stage: Stage::Admission,
                code: ErrorCode::OperationDenied,
            });
        }
        // Legs a trust walk already started are checked and kept.
        if !self.legs.is_empty() && self.check_started(route).is_err() {
            self.retire()?;
        }
        let result = (|| {
            self.preflight(route, deadline)?;
            // Starts the legs a trust walk has not started yet.
            if self.legs.len() < route.len() {
                self.start(route, deadline)?;
            }
            self.destination_socket()
        })();
        if result.is_err() {
            self.retire()?;
        }
        result
    }

    /// Runs `operation` on the destination leg's slot with the route's own
    /// generation. The caller has already called [`Route::ensure`].
    pub(in crate::transport) fn with_destination<T>(
        &mut self,
        operation: impl FnOnce(&mut PosixMasterSlot, Token) -> Result<T, ErrorCode>,
    ) -> Result<T, ErrorCode> {
        let generation = self.generation;
        let (slot, _) = self.legs.last_mut().ok_or(UNAVAILABLE)?;
        operation(slot, generation)
    }

    pub(super) fn check(&mut self, route: &[&Transport]) -> Result<(), ErrorCode> {
        if self.legs.len() != route.len() {
            return Err(UNAVAILABLE);
        }
        self.check_started(route)
    }

    /// Checks every started leg (a prefix of `route`).
    fn check_started(&mut self, route: &[&Transport]) -> Result<(), ErrorCode> {
        if self.legs.len() > route.len() {
            return Err(UNAVAILABLE);
        }
        let by = Instant::now() + CHECK_LIMIT;
        for (transport, (slot, _)) in route.iter().zip(self.legs.iter_mut()) {
            // A changed hop policy (any leg's config) retires the route too.
            transport.revalidate_policy()?;
            slot.admit(transport, self.generation)?
                .connect(transport, by)
                .map(drop)?;
        }
        Ok(())
    }

    fn destination_socket(&self) -> Result<std::path::PathBuf, Failure> {
        self.legs
            .last()
            .and_then(|(slot, _)| slot.master.as_ref())
            .map(|master| master.paths.socket.clone())
            .ok_or(Failure {
                leg: self.legs.len(),
                stage: Stage::Handshake,
                code: UNAVAILABLE,
            })
    }
}

impl Stage {
    pub(in crate::transport) fn wire(self) -> crate::v1::JumpStage {
        use crate::v1::JumpStage;
        match self {
            Self::Admission => JumpStage::Admission,
            Self::Forward => JumpStage::Forward,
            Self::Handshake => JumpStage::Handshake,
            #[cfg(target_os = "linux")]
            Self::Listing => JumpStage::Listing,
            Self::Retirement => JumpStage::Retirement,
        }
    }
}
