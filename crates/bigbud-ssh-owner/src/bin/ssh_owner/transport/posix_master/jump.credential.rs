//! U27 step 3 follow-up: a password or passphrase destination behind a jump
//! route. Its credential master is the target's own master slot (the in-app
//! unlock and keyboard-interactive login are unchanged); only its byte stream
//! rides a direct-tcpip forward over the route's last hop. The hops are
//! key legs started (or checked) here, under the route lock.

use super::*;

impl Route {
    /// Ensures the hop legs of `route` (the destination is last) and opens a
    /// forward to the destination over the last hop. The forward's control
    /// stream is kept until the route retires.
    pub(in crate::transport::posix_master) fn forward_destination(
        &mut self,
        route: &[&Transport],
        deadline: Instant,
    ) -> Result<session::forward::ForwardIo, Failure> {
        let hops = route
            .len()
            .checked_sub(1)
            .filter(|hops| *hops > 0)
            .ok_or(Failure {
                leg: 0,
                stage: Stage::Admission,
                code: ErrorCode::OperationDenied,
            })?;
        if !self.production {
            return Err(Failure {
                leg: 0,
                stage: Stage::Admission,
                code: ErrorCode::OperationDenied,
            });
        }
        let stale = self.legs.len() > hops
            || (!self.legs.is_empty() && self.check(route.get(..hops).unwrap_or(&[])).is_err());
        if stale {
            self.retire()?;
        }
        self.destination_forward = None;
        let result = (|| {
            if self.legs.is_empty() {
                self.preflight(route, deadline)?;
            }
            for index in self.legs.len()..hops {
                self.start_leg(route, index, deadline)?;
            }
            let (io, control) = self.forward_to(route, hops, deadline)?.ok_or(Failure {
                leg: hops + 1,
                stage: Stage::Forward,
                code: UNAVAILABLE,
            })?;
            self.destination_forward = Some(control);
            Ok(io)
        })();
        if result.is_err() {
            self.retire()?;
        }
        result
    }
}

impl PosixMasterSlot {
    /// The production credential master's command: direct, or for a route
    /// target over a forward through its hops (`ProxyCommand=-`).
    pub(in crate::transport::posix_master) fn prepare_credential(
        &mut self,
        transport: &Transport,
        generation: Token,
        root: &std::path::Path,
        options: &[&str],
    ) -> Result<std::process::Command, ErrorCode> {
        let allocate = || PrivatePaths::new_owner_private(root);
        let Some(route) = transport.jump_route() else {
            return self.prepare_with(
                transport,
                generation,
                allocate,
                options,
                TrustRead::Default,
                true,
            );
        };
        let legs = route
            .hops()
            .iter()
            .chain(std::iter::once(transport))
            .collect::<Vec<_>>();
        let deadline = Instant::now() + READY_LIMIT * u32::try_from(legs.len()).unwrap_or(1);
        let io = route.with_state_mut(|state| {
            state
                .forward_destination(&legs, deadline)
                .map_err(|failure| transport.record_jump_failure(failure.leg, failure.code))
        })?;
        let mut command = self.prepare_link(
            transport,
            generation,
            allocate,
            options,
            TrustRead::Default,
            super::LinkMode {
                forwarded: true,
                production: true,
            },
        )?;
        command
            .stdin(Stdio::from(io.input))
            .stdout(Stdio::from(io.output));
        Ok(command)
    }
}
