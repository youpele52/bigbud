//! U27 per-leg trust primitives for a production route. The target's own
//! route is opened one verified leg at a time and kept: the next leg's key is
//! observed over its forward, and later trust steps (and the first lane)
//! reuse the started prefix instead of re-authenticating it.

use super::*;
use crate::transport::host_key::HostKey;

impl Route {
    /// The key a started leg's live master authenticated (`StrictHostKeyChecking=yes`
    /// against its pin), after checking the leg still answers; `None` when
    /// the leg is not started. Trust steps reuse the started prefix instead
    /// of re-authenticating it.
    pub(in crate::transport) fn started_key(
        &mut self,
        route: &[&Transport],
        index: usize,
        deadline: Instant,
    ) -> Result<Option<HostKey>, Failure> {
        let generation = self.generation;
        let Some((slot, _)) = self.legs.get_mut(index) else {
            return Ok(None);
        };
        let transport = *route.get(index).ok_or(Failure {
            leg: index + 1,
            stage: Stage::Admission,
            code: UNAVAILABLE,
        })?;
        let master = slot.admit(transport, generation).map_err(|code| Failure {
            leg: index + 1,
            stage: Stage::Handshake,
            code,
        })?;
        master
            .connect(transport, deadline)
            .map_err(|code| Failure {
                leg: index + 1,
                stage: Stage::Handshake,
                code,
            })?;
        Ok(Some(master.binding.key.clone()))
    }

    /// Retires started legs from `index` on (last first), so leg `index` can
    /// be observed and approved again.
    pub(in crate::transport) fn truncate(&mut self, index: usize) -> Result<(), Failure> {
        while self.legs.len() > index {
            let leg = self.legs.len();
            let generation = self.generation;
            if let Some((slot, _)) = self.legs.last_mut() {
                slot.invalidate(generation).map_err(|code| Failure {
                    leg,
                    stage: Stage::Retirement,
                    code,
                })?;
            }
            self.legs.pop();
        }
        Ok(())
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

    /// Starts the verified leg `index` so the next leg can be observed; an
    /// already started leg is kept.
    pub(in crate::transport) fn admit_leg(
        &mut self,
        route: &[&Transport],
        index: usize,
        deadline: Instant,
    ) -> Result<(), Failure> {
        if self.legs.len() > index {
            return Ok(());
        }
        self.start_leg(route, index, deadline)
    }
}
