//! A target's terminal lane: several live login shells and their reservations.
//!
//! Each terminal is its own PTY child and its own SSH session, with its own
//! lease, scope, reservation and input cursor; closing one never touches another.
//! The lane holds at most [`MAX_TERMINALS`] per target. A target whose sessions
//! all ride one authenticated master is bounded further by that master's
//! session budget (`owner/master_budget.rs`), shared with its other leases. A
//! key target's terminals past that budget dial their own connection.

use std::time::Instant;

use super::{LiveTerminal, TerminalPreparation};
use crate::{Token, owner::targets::LeaseScope, v1::ErrorCode};

/// Live terminals plus unexpired reservations per target.
pub(crate) const MAX_TERMINALS: usize = 16;

#[derive(Default)]
pub(crate) struct Terminals {
    live: Vec<LiveTerminal>,
    reservations: Vec<TerminalPreparation>,
}

impl Terminals {
    pub(crate) fn live_count(&self) -> usize {
        self.live.len()
    }

    pub(crate) fn has_live(&self) -> bool {
        !self.live.is_empty()
    }

    /// Live terminals whose session rides the target's master.
    pub(crate) fn on_master(&self) -> usize {
        self.live
            .iter()
            .filter(|terminal| terminal.on_master)
            .count()
    }

    pub(super) fn has_reservations(&self) -> bool {
        !self.reservations.is_empty()
    }

    pub(crate) fn reservation_count(&self) -> usize {
        self.reservations.len()
    }

    /// Room for one more reservation under `cap`; expired reservations free
    /// their slot first. A full lane is `terminal_limit`, never a busy refusal.
    pub(super) fn admit(&mut self, cap: usize, now: Instant) -> Result<(), ErrorCode> {
        self.reservations.retain(|prep| prep.expires > now);
        if self.live.len() + self.reservations.len() >= cap {
            return Err(ErrorCode::TerminalLimit);
        }
        Ok(())
    }

    pub(super) fn reserve(&mut self, preparation: TerminalPreparation) {
        self.reservations.push(preparation);
    }

    pub(super) fn reservation(&self, lease: &[u8]) -> Option<&TerminalPreparation> {
        self.reservations.iter().find(|prep| prep.lease == lease)
    }

    pub(super) fn take_reservation(&mut self, lease: &[u8]) -> Option<TerminalPreparation> {
        let index = self
            .reservations
            .iter()
            .position(|prep| prep.lease == lease)?;
        Some(self.reservations.swap_remove(index))
    }

    /// A detached session or a transition drops every pending reservation.
    pub(crate) fn clear_reservations(&mut self) {
        self.reservations.clear();
    }

    pub(super) fn get(&self, id: &[u8]) -> Option<&LiveTerminal> {
        self.live.iter().find(|terminal| terminal.id == id)
    }

    pub(super) fn get_mut(&mut self, id: &[u8]) -> Option<&mut LiveTerminal> {
        self.live.iter_mut().find(|terminal| terminal.id == id)
    }

    pub(super) fn insert(&mut self, terminal: LiveTerminal) {
        self.live.push(terminal);
    }

    /// A pinned target takes a new generation at each writer rebind. Its terminals
    /// survive that rebind, so exactly those of the replaced generation follow it.
    /// Requests that still name the old generation stay refused at admission.
    pub(crate) fn carry_over(&mut self, target: &str, replaced: Token, generation: Token) {
        for terminal in &mut self.live {
            if terminal.scope.admits(target, replaced) {
                terminal.scope = LeaseScope::new(target, generation);
            }
        }
    }

    /// Confirmed teardown of one terminal. A terminal whose reap is not
    /// confirmed stays in the lane, so it keeps counting and is retried.
    pub(super) fn revoke_one(&mut self, id: &[u8]) -> Result<(), ErrorCode> {
        let index = self
            .live
            .iter()
            .position(|terminal| terminal.id == id)
            .ok_or(ErrorCode::OperationDenied)?;
        let terminal = self.live.get_mut(index).ok_or(ErrorCode::OperationDenied)?;
        terminal.unsettled = true;
        terminal.revoke()?;
        self.live.swap_remove(index);
        Ok(())
    }

    /// A terminal whose close or reap is not yet confirmed.
    pub(crate) fn any_unsettled(&self) -> bool {
        self.live.iter().any(|terminal| terminal.unsettled)
    }

    /// Confirmed teardown of every terminal. One failed reap cannot skip the
    /// others; the unconfirmed ones stay and the first error is returned.
    pub(crate) fn revoke_all(&mut self) -> Result<(), ErrorCode> {
        let mut result = Ok(());
        self.live.retain_mut(|terminal| match terminal.revoke() {
            Ok(()) => false,
            Err(error) => {
                terminal.unsettled = true;
                result = result.and(Err(error));
                true
            }
        });
        result
    }
}

#[cfg(test)]
#[path = "terminal.set.tests.rs"]
mod tests;
