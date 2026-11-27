//! U27 per-hop trust for a jump target. Inspection walks the route in order
//! over a scratch route: each verified leg is started so the next leg's key is
//! observed through it, and the first leg needing approval is returned with its
//! own label. Approval pins only that leg, in that leg's own known_hosts, after
//! re-verifying every earlier leg. A changed key on any leg is
//! `hostKeyChanged`, remembered with that leg for the wire's `JumpFailure`.

use super::posix_master::jump::{Failure, Route};
use super::{ErrorCode, ObservedHostKey, Transport};
use std::sync::Arc;
use std::time::{Duration, Instant};

const LEG_DEADLINE: Duration = Duration::from_secs(10);

/// The leg a route inspection settled on (1-based; the destination is last).
pub(crate) struct RouteObservation {
    pub(crate) key: ObservedHostKey,
    pub(crate) leg: u32,
    pub(crate) legs: u32,
    pub(crate) label: String,
}

impl Transport {
    /// `None` for a direct target; otherwise the first leg needing approval,
    /// or the verified destination.
    pub(crate) fn observe_route(&self) -> Option<Result<RouteObservation, ErrorCode>> {
        let route = self.jump_route()?;
        Some(
            self.walk(route.hops(), None)
                .and_then(|walked| match walked {
                    Walked::Observed(observation) => Ok(observation),
                    Walked::Approved => Err(ErrorCode::OperationDenied),
                }),
        )
    }

    /// `None` for a direct target; otherwise approves `key` on its own leg.
    pub(crate) fn approve_route(&self, key: &ObservedHostKey) -> Option<Result<(), ErrorCode>> {
        let route = self.jump_route()?;
        Some(self.walk(route.hops(), Some(key)).map(drop))
    }

    fn walk(
        &self,
        hops: &[Transport],
        approve: Option<&ObservedHostKey>,
    ) -> Result<Walked, ErrorCode> {
        let legs = hops.iter().chain(std::iter::once(self)).collect::<Vec<_>>();
        let count = u32::try_from(legs.len()).map_err(|_| ErrorCode::ConfigUnsupported)?;
        self.clear_jump_failure();
        let mut scratch = self.route_scratch()?;
        let deadline = Instant::now() + LEG_DEADLINE * count;
        let result = (|| {
            for (index, leg) in legs.iter().enumerate() {
                let number = u32::try_from(index + 1).map_err(|_| ErrorCode::ConfigUnsupported)?;
                let fail = |code| self.record_jump_failure(index + 1, code);
                if let Some(key) = approve
                    && Arc::ptr_eq(&leg.config, &key.scope)
                {
                    leg.approve_with(key, deadline, |by| {
                        scratch.observe_leg(&legs, index, by).map_err(code_of)
                    })
                    .map_err(fail)?;
                    return Ok(Walked::Approved);
                }
                let observed = leg
                    .inspect_with(deadline, |by| {
                        scratch.observe_leg(&legs, index, by).map_err(code_of)
                    })
                    .map_err(fail)?;
                if approve.is_none() && (!observed.verified || index + 1 == legs.len()) {
                    return Ok(Walked::Observed(RouteObservation {
                        key: observed,
                        leg: number,
                        legs: count,
                        label: leg.host_label.clone(),
                    }));
                }
                if !observed.verified {
                    // An earlier leg is unpinned: approve it first.
                    return Err(fail(ErrorCode::TrustRequired));
                }
                if index + 1 < legs.len() {
                    scratch
                        .admit_leg(&legs, index, deadline)
                        .map_err(|failure| self.record_jump_failure(failure.leg, failure.code))?;
                }
            }
            Err(ErrorCode::OperationDenied)
        })();
        let retired = scratch.retire().map_err(code_of);
        let walked = result?;
        retired?;
        Ok(walked)
    }

    fn route_scratch(&self) -> Result<Route, ErrorCode> {
        let route = self.jump_route().ok_or(ErrorCode::OperationDenied)?;
        route.with_state(|state| state.scratch())
    }
}

enum Walked {
    Observed(RouteObservation),
    Approved,
}

fn code_of(failure: Failure) -> ErrorCode {
    failure.code
}
