//! U26 keyboard-interactive login through the owner
//! (v1.keyboard_interactive.proto, Request 204–206, Reply 113).
//!
//! Each prompt the target's master relays gets a fresh private answer socket,
//! the same channel `credential_unlock_open` makes: the caller writes the
//! answer there and names the round in `keyboard_interactive_answer`. The
//! answer never crosses a frame and is wiped after its one release. A refused
//! login counts against the target's shared credential attempts.

use super::super::posix_picker::KeyboardAction;
use super::{CredentialMode, ErrorCode, Operation, Outcome, Owner, SECRET_BUFFER, Wiped};
use crate::{
    Token,
    owner_opencode::ForwardSocket,
    transport::posix_master::{KEYBOARD_ANSWER_DEADLINE, KeyboardStep},
    v1::KeyboardInteractivePrompt,
};
use std::os::unix::net::UnixListener;

/// The answer channel of the one prompt in flight.
pub(super) struct Pending {
    lease: Token,
    round: u32,
    listener: UnixListener,
    socket: Option<ForwardSocket>,
}

pub(super) fn verb(operation: &Operation) -> bool {
    matches!(
        operation,
        Operation::KeyboardInteractiveBegin(_)
            | Operation::KeyboardInteractiveAnswer(_)
            | Operation::KeyboardInteractiveCancel(_)
    )
}

impl Owner {
    pub(super) fn execute_keyboard_interactive(
        &mut self,
        operation: Operation,
    ) -> Result<Outcome, ErrorCode> {
        let generation = self.generation;
        let transport = super::super::present(&self.transport)?;
        // Password-mode targets only; key and passphrase targets never prompt.
        if transport.credential_mode() != CredentialMode::Password {
            return Err(ErrorCode::OperationDenied);
        }
        let lane = &mut self.lanes.credential;
        let master = self
            .lanes
            .master
            .as_mut()
            .ok_or(ErrorCode::OperationDenied)?;
        let (lease, step) = match operation {
            Operation::KeyboardInteractiveBegin(begin) => {
                let lease = super::lease_token(&begin.lease)?;
                if lane.remaining(generation) == 0 {
                    return Err(ErrorCode::CredentialAttemptsExhausted);
                }
                // A new login replaces (and removes) any earlier answer channel.
                lane.keyboard = None;
                let step =
                    master.keyboard_interactive(transport, generation, KeyboardAction::Begin);
                (lease, step)
            }
            Operation::KeyboardInteractiveAnswer(answer) => {
                let lease = super::lease_token(&answer.lease)?;
                let mut pending = match lane.keyboard.take() {
                    Some(pending) if pending.lease == lease && pending.round == answer.round => {
                        pending
                    }
                    _ => return Err(ErrorCode::OperationDenied),
                };
                let mut secret = Wiped([0; SECRET_BUFFER]);
                let length =
                    super::receive_from(&pending.listener, &mut pending.socket, &mut secret)?;
                drop(pending);
                let bytes = secret
                    .0
                    .get_mut(..length)
                    .ok_or(ErrorCode::InvalidOperands)?;
                let step = master.keyboard_interactive(
                    transport,
                    generation,
                    KeyboardAction::Answer(answer.round, bytes),
                );
                (lease, step)
            }
            Operation::KeyboardInteractiveCancel(cancel) => {
                super::lease_token(&cancel.lease)?;
                lane.keyboard = None;
                master.cancel_keyboard_interactive(generation)?;
                return Ok(self.credential_state(CredentialMode::Password));
            }
            _ => return Err(ErrorCode::OperationDenied),
        };
        self.settle_keyboard(lease, generation, step)
    }

    fn settle_keyboard(
        &mut self,
        lease: Token,
        generation: Token,
        step: Result<KeyboardStep, ErrorCode>,
    ) -> Result<Outcome, ErrorCode> {
        let lane = &mut self.lanes.credential;
        match step {
            Ok(KeyboardStep::Ready) => {
                lane.failures = None;
                Ok(self.credential_state(CredentialMode::Password))
            }
            Ok(KeyboardStep::Prompt { round, text }) => {
                let (listener, socket, socket_path) = super::open_entry()?;
                let round = u32::from(round);
                lane.keyboard = Some(Pending {
                    lease,
                    round,
                    listener,
                    socket: Some(socket),
                });
                Ok(Outcome::KeyboardInteractivePrompt(
                    KeyboardInteractivePrompt {
                        lease: lease.to_vec(),
                        round,
                        name: String::new(),
                        instruction: String::new(),
                        prompt: text,
                        echo: false,
                        attempts_remaining: u32::from(lane.remaining(generation)),
                        socket_path,
                        answer_deadline_ms: u32::try_from(KEYBOARD_ANSWER_DEADLINE.as_millis())
                            .unwrap_or(u32::MAX),
                    },
                ))
            }
            Err(ErrorCode::CredentialRejected) => {
                lane.record_failure(generation);
                Err(if lane.remaining(generation) == 0 {
                    ErrorCode::CredentialAttemptsExhausted
                } else {
                    ErrorCode::CredentialRejected
                })
            }
            Err(error) => Err(error),
        }
    }
}
