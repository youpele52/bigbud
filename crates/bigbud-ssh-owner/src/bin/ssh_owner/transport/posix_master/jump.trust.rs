//! U27 per-leg trust primitives for a production route. A scratch route
//! (same state root and retirement journal, its own generation) is opened one
//! verified leg at a time; the next leg's key is observed over its forward.

use super::*;
use crate::transport::host_key::HostKey;

impl Route {
    /// A scratch production route sharing this route's root and journal.
    pub(in crate::transport) fn scratch(&self) -> Result<Self, ErrorCode> {
        let root = self.lease_root.clone().ok_or(UNAVAILABLE)?;
        if !self.production {
            return Err(ErrorCode::OperationDenied);
        }
        let generation = crate::random_token().map_err(|_| UNAVAILABLE)?;
        Ok(Self::production(generation, root, self.retirement.clone()))
    }

    /// The keys `route[index]` presents, observed directly for the first leg
    /// and over the started prefix's forward for a later leg.
    pub(in crate::transport) fn observe_leg(
        &mut self,
        route: &[&Transport],
        index: usize,
        deadline: Instant,
    ) -> Result<Vec<HostKey>, Failure> {
        let fail = |code| Failure {
            leg: index + 1,
            stage: Stage::Handshake,
            code,
        };
        let pending = *route.get(index).ok_or_else(|| fail(UNAVAILABLE))?;
        if index == 0 {
            return pending.scan_keys(deadline).map_err(fail);
        }
        let root = self.lease_root.clone().ok_or_else(|| fail(UNAVAILABLE))?;
        let forward = self.forward_to(route, index, deadline)?;
        probe_production::probe(pending, &root, forward, deadline).map_err(fail)
    }

    /// Starts the verified leg `index` so the next leg can be observed.
    pub(in crate::transport) fn admit_leg(
        &mut self,
        route: &[&Transport],
        index: usize,
        deadline: Instant,
    ) -> Result<(), Failure> {
        self.start_leg(route, index, deadline)
    }
}
