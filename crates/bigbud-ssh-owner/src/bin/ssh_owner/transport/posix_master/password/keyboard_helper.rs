//! U26 askpass helper side of a keyboard-interactive login.
//!
//! OpenSSH runs the owner's own image once per prompt with the prompt text as
//! its only argument. The helper proves the same SSH/owner/image chain as the
//! password helper, forwards the prompt (length-prefixed) to the owner over the
//! private per-handshake socket, waits for the one answer and writes it with a
//! final newline to OpenSSH's pipe. Nothing is cached, logged or retried.

use super::super::{UNAVAILABLE, probe};
use super::askpass::{EXPECTED_OWNER, prepare_output_pipe};
use super::keyboard::{ANSWER_CAP, ANSWER_DEADLINE, PROMPT_CAP, valid_answer};
use super::{Secret, process};
use crate::v1::ErrorCode;
use std::{
    env,
    ffi::OsStr,
    os::unix::ffi::OsStrExt,
    path::Path,
    time::{Duration, Instant},
};

/// Marks a keyboard-interactive helper; carries no prompt or secret.
pub(super) const MODE: &str = "BIGBUD_POSIX_KEYBOARD_INTERACTIVE";
/// The owner forwards the prompt and the user answers within this bound.
const SLACK: Duration = Duration::from_secs(5);

/// The prompt OpenSSH passes, or a refusal: no confirmation hint, bounded
/// length, no NUL.
pub(super) fn prompt_bytes<'a>(prompt: &'a OsStr, hint: Option<&OsStr>) -> Option<&'a [u8]> {
    let bytes = prompt.as_bytes();
    (hint.is_none() && (1..=PROMPT_CAP).contains(&bytes.len()) && !bytes.contains(&0))
        .then_some(bytes)
}

pub(super) fn run(socket: &Path) -> Result<(), ErrorCode> {
    let connect_by = Instant::now() + super::super::CHECK_LIMIT;
    let mut args = env::args_os().skip(1);
    let prompt = args.next().ok_or(UNAVAILABLE)?;
    let hint = env::var_os("SSH_ASKPASS_PROMPT");
    let Some(prompt) = prompt_bytes(&prompt, hint.as_deref()) else {
        return Err(ErrorCode::OperationDenied);
    };
    if args.next().is_some()
        || env::var_os("SSH_ASKPASS_REQUIRE").as_deref() != Some(OsStr::new("force"))
    {
        return Err(ErrorCode::OperationDenied);
    }
    let owner = env::var(EXPECTED_OWNER)
        .ok()
        .and_then(|pid| pid.parse::<u32>().ok())
        .ok_or(UNAVAILABLE)?;
    // SAFETY: getppid takes no arguments and observes the current process.
    let ssh = u32::try_from(unsafe { libc::getppid() }).map_err(|_| UNAVAILABLE)?;
    process::verify_ssh(ssh, owner)?;
    let (_, image) = process::helper_image()?;
    if process::Image::running(owner)? != image {
        return Err(UNAVAILABLE);
    }
    prepare_output_pipe()?;
    let stream = probe::connect_owned(socket, owner, connect_by)?;
    let length = u16::try_from(prompt.len()).map_err(|_| UNAVAILABLE)?;
    probe::write(&mut &stream, &length.to_be_bytes(), connect_by)?;
    probe::write(&mut &stream, prompt, connect_by)?;
    let answer_by = Instant::now() + ANSWER_DEADLINE + SLACK;
    let mut length = [0; 2];
    probe::read(&mut &stream, &mut length, answer_by)?;
    let length = usize::from(u16::from_be_bytes(length));
    if length > ANSWER_CAP {
        return Err(UNAVAILABLE);
    }
    let mut buffer = [0u8; ANSWER_CAP + 1];
    let output = Secret(buffer.get_mut(..=length).ok_or(UNAVAILABLE)?);
    let (newline, answer) = output.0.split_last_mut().ok_or(UNAVAILABLE)?;
    probe::read(&mut &stream, answer, answer_by)?;
    if !valid_answer(answer) || Instant::now() >= answer_by {
        return Err(UNAVAILABLE);
    }
    *newline = b'\n';
    // SAFETY: stdout is the verified SSH helper's nonblocking pipe. The
    // output points to initialized bytes and stays valid for the syscall.
    let count = unsafe {
        libc::write(
            libc::STDOUT_FILENO,
            output.0.as_ptr().cast(),
            output.0.len(),
        )
    };
    // At most 512 bytes: written atomically or rejected, never retried.
    if usize::try_from(count) != Ok(output.0.len()) {
        return Err(UNAVAILABLE);
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn only_a_bounded_prompt_without_a_confirmation_hint_is_forwarded() {
    let prompt = OsStr::new("(u@h) One-time password (OATH) for `u': ");
    assert_eq!(prompt_bytes(prompt, None), Some(prompt.as_bytes()));
    assert_eq!(prompt_bytes(prompt, Some(OsStr::new("confirm"))), None);
    assert_eq!(prompt_bytes(OsStr::new(""), None), None);
    let long = "p".repeat(PROMPT_CAP + 1);
    assert_eq!(prompt_bytes(OsStr::new(&long), None), None);
    assert_eq!(prompt_bytes(OsStr::from_bytes(b"a\0b"), None), None);
}
