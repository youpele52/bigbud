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
        let route = self.jump_route().ok_or(ErrorCode::OperationDenied)?;
        let deadline = Instant::now() + LEG_DEADLINE * count;
        // The target's own route: a verified prefix started by an earlier
        // step (or by a lane) is reused, so each leg authenticates once.
        route.with_state_mut(|state| {
            let result = self.walk_on(state, &legs, count, approve, deadline);
            if result.is_err() {
                state.retire().map_err(code_of)?;
            }
            result
        })
    }

    fn walk_on(
        &self,
        state: &mut Route,
        legs: &[&Transport],
        count: u32,
        approve: Option<&ObservedHostKey>,
        deadline: Instant,
    ) -> Result<Walked, ErrorCode> {
        let failed = |failure: Failure| self.record_jump_failure(failure.leg, failure.code);
        for (index, leg) in legs.iter().enumerate() {
            let number = u32::try_from(index + 1).map_err(|_| ErrorCode::ConfigUnsupported)?;
            let fail = |code| self.record_jump_failure(index + 1, code);
            if let Some(key) = approve
                && Arc::ptr_eq(&leg.config, &key.scope)
            {
                state.truncate(index).map_err(failed)?;
                leg.approve_with(key, deadline, |by| {
                    state.observe_leg(legs, index, by).map_err(code_of)
                })
                .map_err(fail)?;
                return Ok(Walked::Approved);
            }
            let observed = leg
                .inspect_with(deadline, |by| match state.started_key(legs, index, by) {
                    Ok(Some(key)) => Ok(vec![key]),
                    Ok(None) => state.observe_leg(legs, index, by).map_err(code_of),
                    Err(failure) => Err(failure.code),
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
                state.admit_leg(legs, index, deadline).map_err(failed)?;
            }
        }
        Err(ErrorCode::OperationDenied)
    }
}

enum Walked {
    Observed(RouteObservation),
    Approved,
}

fn code_of(failure: Failure) -> ErrorCode {
    failure.code
}
