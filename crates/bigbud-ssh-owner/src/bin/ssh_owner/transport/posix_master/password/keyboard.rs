//! U26 keyboard-interactive login on a target's production credential master
//! (v1.keyboard_interactive.proto). Supersedes the U2 refusal for this path.
//!
//! The master offers `keyboard-interactive` then `password`. Every askpass
//! helper OpenSSH starts is verified (parent is this exact `ssh`, same image)
//! and forwards its prompt; the owner relays it and later releases exactly one
//! answer to that helper. The login listener stays open across prompts and is
//! closed when the master is ready or reaped. Nothing is cached.

use super::super::{
    CHECK_LIMIT, ErrorCode, LOST, Master, PosixMasterSlot, PrivatePaths, READY_LIMIT, Transport,
    TrustRead, UNAVAILABLE, pause, probe,
};
use super::{Secret, askpass};
use crate::Token;
use std::{
    os::unix::net::UnixStream,
    path::Path,
    time::{Duration, Instant},
};

/// Prompts one login may ask before the owner refuses the next.
pub(crate) const MAX_PROMPTS: u8 = 8;
/// Each prompt must be answered within this bound of being relayed.
pub(crate) const ANSWER_DEADLINE: Duration = Duration::from_secs(120);
/// Answer bytes (0..=511) plus the newline fit one atomic pipe write.
pub(super) const ANSWER_CAP: usize = 511;
/// Prompt bytes OpenSSH may pass the helper.
pub(super) const PROMPT_CAP: usize = 1024;

const OPTIONS: &[&str] = &[
    "BatchMode=no",
    "PreferredAuthentications=keyboard-interactive,password",
    "KbdInteractiveAuthentication=yes",
    "PasswordAuthentication=yes",
    "NumberOfPasswordPrompts=1",
    "PubkeyAuthentication=no",
    "IdentityAgent=none",
    crate::config::GSSAPI_INERT_OVERRIDE,
    "HostbasedAuthentication=no",
    #[cfg(target_os = "macos")]
    "UseKeychain=no",
];

pub(super) fn valid_answer(bytes: &[u8]) -> bool {
    bytes.len() <= ANSWER_CAP && !bytes.iter().any(|byte| matches!(byte, 0 | b'\n' | b'\r'))
}

/// Display text for a relayed prompt: valid UTF-8 (lossy), control
/// characters shown as spaces, never empty.
fn display_prompt(bytes: &[u8]) -> Result<String, ErrorCode> {
    let text: String = String::from_utf8_lossy(bytes)
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    if text.trim().is_empty() || text.len() > PROMPT_CAP * 3 {
        return Err(UNAVAILABLE);
    }
    Ok(text)
}

/// One login in progress on the slot's master.
pub(in super::super::super) struct Login {
    askpass: askpass::Listener,
    /// The verified helper waiting for this round's answer, and its `ssh`.
    helper: Option<(UnixStream, u32)>,
    rounds: u8,
    answered: bool,
    answer_by: Instant,
}

impl Login {
    pub(in super::super::super) fn close(mut self, paths: &PrivatePaths) -> Result<(), ErrorCode> {
        self.helper = None;
        self.askpass.close(paths)
    }
}

/// What the server asked next.
pub(crate) enum Step {
    Prompt { round: u8, text: String },
    Ready,
}

impl PosixMasterSlot {
    /// Starts a login (replacing an unfinished one). An already unlocked
    /// master of this generation is `Ready` at once.
    pub(crate) fn begin_keyboard_interactive(
        &mut self,
        transport: &Transport,
        generation: Token,
        root: &Path,
    ) -> Result<Step, ErrorCode> {
        super::super::super::auth_methods::admit(OPTIONS)?;
        if let Some(master) = &self.master {
            if master.binding.generation != generation {
                return Err(ErrorCode::StaleGeneration);
            }
            if master.published.is_some() {
                return Ok(Step::Ready);
            }
            self.invalidate(generation)?;
        }
        let ready_by = Instant::now() + READY_LIMIT;
        let mut command = self.prepare_with(
            transport,
            generation,
            || PrivatePaths::new_owner_private(root),
            OPTIONS,
            TrustRead::Default,
            true,
        )?;
        let master = self.master.as_mut().ok_or(UNAVAILABLE)?;
        let started = (|| {
            let mut askpass = askpass::Listener::new(&master.paths)?;
            let spawned = askpass
                .configure_keyboard(&mut command)
                .and_then(|()| master.spawn(&mut command, ready_by));
            match spawned {
                Ok(()) => Ok(askpass),
                Err(error) => askpass.close(&master.paths).and(Err(error)),
            }
        })();
        let askpass = self.finish_check(generation, started)?;
        self.keyboard = Some(Login {
            askpass,
            helper: None,
            rounds: 0,
            answered: false,
            answer_by: ready_by,
        });
        self.advance(transport, generation, ready_by)
    }

    /// Releases one answer (always wiped) to this round's waiting helper.
    pub(crate) fn answer_keyboard_interactive(
        &mut self,
        transport: &Transport,
        generation: Token,
        round: u32,
        answer: &mut [u8],
    ) -> Result<Step, ErrorCode> {
        let answer = Secret(answer);
        let master = self.master.as_mut().ok_or(ErrorCode::OperationDenied)?;
        if master.binding.generation != generation {
            return Err(ErrorCode::StaleGeneration);
        }
        let login = self.keyboard.as_mut().ok_or(ErrorCode::OperationDenied)?;
        if u32::from(login.rounds) != round || login.helper.is_none() {
            return Err(ErrorCode::OperationDenied);
        }
        if !valid_answer(answer.0) {
            return Err(ErrorCode::InvalidOperands);
        }
        let released = (|| {
            if Instant::now() >= login.answer_by {
                return Err(ErrorCode::KeyboardInteractivePromptExpired);
            }
            let (helper, ssh) = login.helper.take().ok_or(UNAVAILABLE)?;
            master.binding.revalidate(transport)?;
            if master.live_pid()? != ssh {
                return Err(UNAVAILABLE);
            }
            login.answered = true;
            askpass::release(helper, answer, Instant::now() + CHECK_LIMIT)
        })();
        self.finish_check(generation, released)?;
        self.advance(transport, generation, Instant::now() + READY_LIMIT)
    }

    /// Ends an unfinished login and reaps its master. An unlocked master is
    /// kept (use `credential_lock` for that).
    pub(crate) fn cancel_keyboard_interactive(
        &mut self,
        generation: Token,
    ) -> Result<(), ErrorCode> {
        if self.keyboard.is_some() {
            self.invalidate(generation)?;
        }
        Ok(())
    }

    fn advance(
        &mut self,
        transport: &Transport,
        generation: Token,
        deadline: Instant,
    ) -> Result<Step, ErrorCode> {
        let Self {
            master, keyboard, ..
        } = self;
        let result = match (master.as_mut(), keyboard.as_mut()) {
            (Some(master), Some(login)) => next(master, transport, login, deadline),
            _ => Err(ErrorCode::OperationDenied),
        };
        match self.finish_check(generation, result)? {
            Step::Ready => {
                let master = self.master.as_mut().ok_or(UNAVAILABLE)?;
                if let Some(login) = self.keyboard.take() {
                    login.close(&master.paths)?;
                }
                let mux = transport.credential_mux().clone();
                mux.publish(master.paths.socket.clone());
                master.published = Some(mux);
                Ok(Step::Ready)
            }
            prompt => Ok(prompt),
        }
    }
}

fn next(
    master: &mut Master,
    transport: &Transport,
    login: &mut Login,
    deadline: Instant,
) -> Result<Step, ErrorCode> {
    while Instant::now() < deadline {
        let ssh = match master.live_pid() {
            Ok(pid) => pid,
            // The client exited after an answer: the server refused the login.
            Err(_) if login.answered => return Err(ErrorCode::CredentialRejected),
            Err(error) => return Err(error),
        };
        if master.paths.observe()?.is_some() {
            master.verify(deadline.min(Instant::now() + CHECK_LIMIT))?;
            // Silent success without any answer is not credential proof.
            if !login.answered {
                return Err(ErrorCode::AuthRequired);
            }
            master.binding.revalidate(transport)?;
            return Ok(Step::Ready);
        }
        if let Some(helper) = login.askpass.accept(ssh)? {
            master.binding.revalidate(transport)?;
            if login.rounds >= MAX_PROMPTS {
                return Err(ErrorCode::KeyboardInteractivePromptLimit);
            }
            let text = read_prompt(&helper, Instant::now() + CHECK_LIMIT)?;
            login.rounds += 1;
            login.helper = Some((helper, ssh));
            login.answer_by = Instant::now() + ANSWER_DEADLINE;
            return Ok(Step::Prompt {
                round: login.rounds,
                text,
            });
        }
        pause(deadline);
    }
    Err(LOST)
}

fn read_prompt(helper: &UnixStream, deadline: Instant) -> Result<String, ErrorCode> {
    let mut length = [0; 2];
    probe::read(&mut &*helper, &mut length, deadline)?;
    let length = usize::from(u16::from_be_bytes(length));
    if !(1..=PROMPT_CAP).contains(&length) {
        return Err(UNAVAILABLE);
    }
    let mut bytes = vec![0; length];
    probe::read(&mut &*helper, &mut bytes, deadline)?;
    display_prompt(&bytes)
}

#[cfg(test)]
#[test]
fn prompts_display_without_control_characters_and_answers_stay_bounded() {
    assert_eq!(
        display_prompt(b"(u@h) Verification code:\n").as_deref(),
        Ok("(u@h) Verification code: ")
    );
    assert!(display_prompt(b"\n\t").is_err());
    assert!(valid_answer(b""));
    assert!(valid_answer(&[b'a'; ANSWER_CAP]));
    assert!(!valid_answer(&[b'a'; ANSWER_CAP + 1]));
    assert!(!valid_answer(b"12\n"));
    assert!(auth_admits_keyboard_interactive());
}

#[cfg(test)]
fn auth_admits_keyboard_interactive() -> bool {
    super::super::super::auth_methods::admit(OPTIONS).is_ok()
}
