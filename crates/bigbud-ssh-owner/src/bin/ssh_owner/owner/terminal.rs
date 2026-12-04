use std::time::{Duration, Instant};

use super::targets::LeaseScope;
use super::{ErrorCode, Owner, Token, random_token};
use crate::{
    owner_terminal::TerminalLease,
    v1::{PrepareTerminal, Terminal, TerminalReservation},
};

const RESERVATION_TTL: Duration = Duration::from_secs(20);

pub(super) struct TerminalPreparation {
    lease: Token,
    /// The exact target and generation this reservation belongs to.
    scope: LeaseScope,
    cwd: String,
    cols: u16,
    rows: u16,
    /// U16 shell path, re-checked against the target's `/etc/shells` at launch.
    shell: Option<String>,
    /// Direct SSH terminal hook env file from the target's relay, if any.
    hook_env_file: Option<String>,
    expires: Instant,
}

pub(super) struct LiveTerminal {
    id: Token,
    /// The exact target and generation that opened this lease. A stale or
    /// foreign target cannot attach to, replay or close it.
    scope: LeaseScope,
    birth_generation: Option<Token>,
    // Mirrored only from positively settled writes. None fences input after ambiguity.
    next_input_sequence: Option<u64>,
    /// The production login shell's remote PID from the launch witness.
    shell_pid: Option<u32>,
    /// The session rides the target's master (not its own connection).
    on_master: bool,
    /// A close whose reap was not confirmed: this lease answers only a retried
    /// close, and keeps its cap slot. Other terminals are unaffected.
    unsettled: bool,
    lease: TerminalLease,
}

impl LiveTerminal {
    fn owns(&self, target: &str, generation: Token) -> bool {
        self.scope.admits(target, generation)
    }

    /// Confirmed local teardown. The caller reports uncertainty; this only
    /// closes the native lease.
    pub(crate) fn revoke(&self) -> Result<(), ErrorCode> {
        self.lease.revoke()
    }
}

impl Owner {
    /// The terminal cwd is the request's own directory. Fixture mode stays
    /// exactly at the configured workspace root; a production target without a
    /// workspace root accepts any bounded absolute remote path.
    fn terminal_cwd_allowed(&self, cwd: &str) -> Result<bool, ErrorCode> {
        let transport = super::present(&self.transport)?;
        if transport.has_workspace_root() {
            return Ok(transport.matches_workspace_root(cwd));
        }
        Ok(self.production && valid_remote_cwd(cwd))
    }

    pub(super) fn prepare_terminal(
        &mut self,
        request: PrepareTerminal,
    ) -> Result<TerminalReservation, ErrorCode> {
        if !self.terminal_cwd_allowed(&request.cwd)?
            || !valid_id(&request.thread_id)
            || !valid_id(&request.terminal_id)
            || !(1..=400).contains(&request.cols)
            || !(1..=200).contains(&request.rows)
            || request
                .shell
                .as_deref()
                .is_some_and(|shell| !self.production || !inspect::valid_shell_path(shell))
            || request
                .hook_env_file
                .as_deref()
                .is_some_and(|path| !self.production || !valid_hook_env_file(path))
        {
            return Err(ErrorCode::InvalidOperands);
        }
        // At most MAX_TERMINALS per target, and a shared master's session
        // budget (`master_budget.rs`) counts the new terminal with every lease.
        self.lanes
            .terminals
            .admit(set::MAX_TERMINALS, Instant::now())?;
        self.admit_master_session(ErrorCode::TerminalLimit)?;
        let lease = random_token().map_err(|_| ErrorCode::OwnerUnavailable)?;
        self.lanes.terminals.reserve(TerminalPreparation {
            lease,
            scope: LeaseScope::new(&self.target, self.generation),
            cwd: request.cwd,
            cols: u16::try_from(request.cols).map_err(|_| ErrorCode::InvalidOperands)?,
            rows: u16::try_from(request.rows).map_err(|_| ErrorCode::InvalidOperands)?,
            shell: request.shell,
            hook_env_file: request.hook_env_file,
            expires: Instant::now() + RESERVATION_TTL,
        });
        Ok(TerminalReservation {
            lease: lease.to_vec(),
            cancelled: false,
        })
    }

    pub(super) fn cancel_terminal_reservation(
        &mut self,
        lease: &[u8],
    ) -> Result<TerminalReservation, ErrorCode> {
        self.lanes
            .terminals
            .reservation(lease)
            .filter(|prep| prep.scope.admits(&self.target, self.generation))
            .ok_or(ErrorCode::OperationDenied)?;
        let prep = self
            .lanes
            .terminals
            .take_reservation(lease)
            .ok_or(ErrorCode::OperationDenied)?;
        Ok(TerminalReservation {
            lease: prep.lease.to_vec(),
            cancelled: true,
        })
    }

    pub(super) fn open_terminal(&mut self, requested: &[u8]) -> Result<Terminal, ErrorCode> {
        // The empty-lease fixture path runs a fixed proof command. Production
        // never uses it: a real target always opens a reserved login shell.
        let fixture_open = !self.production
            && requested.is_empty()
            && !self.lanes.terminals.has_reservations()
            && !super::present(&self.transport)?.has_workspace_root();
        let (id, launched) = if fixture_open {
            (
                random_token().map_err(|_| ErrorCode::OwnerUnavailable)?,
                super::present(&self.transport)?
                    .open_proof_terminal()
                    .map(|lease| (lease, false)),
            )
        } else {
            self.lanes
                .terminals
                .reservation(requested)
                .filter(|prep| {
                    prep.expires > Instant::now()
                        && prep.scope.admits(&self.target, self.generation)
                })
                .ok_or(ErrorCode::OperationDenied)?;
            let prep = self
                .lanes
                .terminals
                .take_reservation(requested)
                .ok_or(ErrorCode::OperationDenied)?;
            let launched = if self.production {
                // Past the master's session budget, a key target's terminal dials
                // its own connection so the master keeps room for other work.
                let own = self.lanes.master_sessions() >= super::master_budget::LONG_LIVED_SESSIONS;
                super::present(&self.transport)?.open_login_terminal(
                    &prep.cwd,
                    (prep.cols, prep.rows),
                    prep.shell.as_deref(),
                    prep.hook_env_file.as_deref(),
                    own,
                )
            } else {
                super::present(&self.transport)?
                    .open_prepared_terminal(&prep.cwd, prep.cols, prep.rows)
                    .map(|lease| (lease, false))
            };
            // `test-faults` builds only: a VM harness can make one start end `outcome_unknown`.
            #[cfg(feature = "test-faults")]
            let launched = launched.and_then(|(lease, on_master)| {
                crate::owner_terminal::fault_unknown_start(self.owner_state_dir.as_deref(), lease)
                    .map(|lease| (lease, on_master))
            });
            (prep.lease, launched)
        };
        let (terminal, on_master) = match launched {
            Ok(launched) => launched,
            Err(error) => {
                // The launch's child could not be identified: fence the target.
                if error == ErrorCode::OutcomeUnknown {
                    self.lanes.terminal_uncertain = true;
                    // Kept so a later Connect/Disconnect can confirm the child is gone.
                    self.lanes.uncertain_launch = crate::owner_terminal::take_uncertain_launch();
                    self.lanes
                        .uncertain_reap_tried
                        .store(false, std::sync::atomic::Ordering::Relaxed);
                }
                return Err(error);
            }
        };
        // A failed witness read leaves the PID unknown; `terminal_inspect` then
        // reports `outcome_unknown` instead of guessing a shell.
        let shell_pid = if self.production {
            terminal.login_shell_pid().ok().flatten()
        } else {
            None
        };
        self.lanes.terminals.insert(LiveTerminal {
            id,
            shell_pid,
            on_master,
            unsettled: false,
            scope: LeaseScope::new(&self.target, self.generation),
            birth_generation: self.supervised_terminal.then_some(self.generation),
            next_input_sequence: self.supervised_terminal.then_some(1),
            lease: terminal,
        });
        self.terminal_status(&id)
    }

    fn live_terminal(&self, requested: &[u8]) -> Result<&LiveTerminal, ErrorCode> {
        let terminal = self.owned_terminal(requested)?;
        if terminal.unsettled {
            return Err(ErrorCode::OutcomeUnknown);
        }
        Ok(terminal)
    }

    fn owned_terminal(&self, requested: &[u8]) -> Result<&LiveTerminal, ErrorCode> {
        self.lanes
            .terminals
            .get(requested)
            .filter(|terminal| terminal.owns(&self.target, self.generation))
            .ok_or(ErrorCode::OperationDenied)
    }

    pub(super) fn leased_terminal(&self, requested: &[u8]) -> Result<&TerminalLease, ErrorCode> {
        self.live_terminal(requested)
            .map(|terminal| &terminal.lease)
    }

    pub(super) fn write_terminal_input(
        &mut self,
        requested: &[u8],
        sequence: u64,
        data: &[u8],
    ) -> Result<(), ErrorCode> {
        self.live_terminal(requested)?;
        let terminal = self
            .lanes
            .terminals
            .get_mut(requested)
            .ok_or(ErrorCode::OperationDenied)?;
        if terminal.birth_generation.is_none() {
            return terminal.lease.write_proof_input(sequence, data);
        }
        if terminal.next_input_sequence != Some(sequence) {
            return Err(ErrorCode::OperationDenied);
        }
        // Exclusive authenticated sessions and serial native dispatch fence the old writer.
        // A settled write advances this cursor even if its reply to the old writer was lost.
        terminal.next_input_sequence = None;
        terminal.lease.write_proof_input(sequence, data)?;
        terminal.next_input_sequence = sequence.checked_add(1);
        Ok(())
    }

    pub(super) fn terminal_status(&self, requested: &[u8]) -> Result<Terminal, ErrorCode> {
        let terminal = self.live_terminal(requested)?;
        let status = terminal.lease.snapshot()?;
        Ok(Terminal {
            lease: requested.to_vec(),
            pid: status.pid,
            live: status.live,
            sample: status.sample,
            birth_generation: terminal.birth_generation.map(Vec::from),
            next_input_sequence: status
                .live
                .then_some(terminal.next_input_sequence)
                .flatten(),
        })
    }

    pub(super) fn replay_terminal(
        &self,
        requested: &[u8],
        after: u64,
    ) -> Result<crate::v1::TerminalReplay, ErrorCode> {
        let replay = self
            .leased_terminal(requested)?
            .replay_proof_terminal(after)?;
        Ok(crate::v1::TerminalReplay {
            lease: requested.to_vec(),
            first_retained_sequence: replay.first_retained_sequence,
            next_sequence: replay.next_sequence,
            chunks: replay
                .chunks
                .into_iter()
                .map(|(sequence, data)| crate::v1::TerminalReplayChunk { sequence, data })
                .collect(),
            gap: replay.gap,
        })
    }

    pub(super) fn close_terminal(&mut self, requested: &[u8]) -> Result<Terminal, ErrorCode> {
        // An unsettled terminal answers a retried close (and nothing else).
        let terminal = self.owned_terminal(requested)?;
        let pid = terminal.lease.pid();
        let birth_generation = terminal.birth_generation.map(Vec::from);
        // Only this terminal closes. An unconfirmed reap fences this lease only
        // (and keeps its cap slot) until a retried close or revoke confirms it.
        self.lanes.terminals.revoke_one(requested)?;
        Ok(Terminal {
            lease: requested.to_vec(),
            pid,
            live: false,
            sample: Vec::new(),
            birth_generation,
            next_input_sequence: None,
        })
    }

    pub(super) fn revoke_terminal(&mut self) -> Result<(), ErrorCode> {
        self.lanes.revoke_terminal()
    }
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.bytes().all(|b| b.is_ascii_graphic())
}

/// A remote working directory is a single absolute operand. It is never
/// interpreted by the owner; the PTY wrapper quotes it for the target shell.
fn valid_remote_cwd(cwd: &str) -> bool {
    cwd.starts_with('/')
        && cwd.len() <= 4096
        && !cwd.contains('\0')
        && !cwd.chars().any(char::is_control)
}

/// A relay env file is one absolute, normalized path of plain characters. The
/// wrapper still quotes it and re-checks ownership on the target.
fn valid_hook_env_file(path: &str) -> bool {
    path.starts_with('/')
        && path.len() <= 1024
        && path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b))
        && !path.split('/').any(|part| part == "." || part == "..")
}

#[path = "terminal_dispatch.rs"]
mod dispatch;
#[path = "terminal.set.rs"]
mod set;
pub(crate) use set::Terminals;
#[path = "terminal_inspect.rs"]
mod inspect;
#[path = "system_status.rs"]
mod system_status;

#[cfg(test)]
#[path = "terminal.multi.tests.rs"]
mod multi_tests;
#[cfg(test)]
#[path = "production_terminal_tests.rs"]
pub(super) mod production_tests;
#[cfg(test)]
#[path = "terminal.tests.rs"]
mod tests;
