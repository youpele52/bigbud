//! Starts a changing command and waits for it without any limit.
//!
//! There is deliberately no timeout, no cancellation and no signal in this file. Stopping an
//! installer midway can leave a tool half replaced, so a slow one is only ever reported.

use super::failure::Failure;
use super::output;
use super::record::Process;
use super::slot::Slot;
use crate::command::Invocation;
use std::process::Stdio;

/// Runs one journaled command to its end. Its output stays in the operation's private file.
pub(super) fn run(
    slot: &Slot,
    invocation: &Invocation,
    manager: Option<&str>,
) -> Result<(), Failure> {
    let path = slot.output();
    let work = slot.work();
    super::journal::private_folder(&work).map_err(|_| Failure::new("journal_unwritable"))?;
    let stdout = output::create(&path).map_err(|_| Failure::new("journal_unwritable"))?;
    let stderr = stdout
        .try_clone()
        .map_err(|_| Failure::new("journal_unwritable"))?;
    let mut command = invocation.command(&slot.context, &work);
    command
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::from(stderr));
    slot.claim(manager)?;
    let mut child = command
        .spawn()
        .map_err(|_| Failure::new("installer_unavailable"))?;
    let pid = child.id();
    let process = Process {
        pid,
        start_time: bigbud_system::process_usage::start_time(pid),
    };
    // If this cannot be written, a restarted worker sees "started, no process" and verifies.
    let _ = slot.update(|record| record.process = Some(process));
    let status = loop {
        match child.wait() {
            Ok(status) => break status,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return Err(Failure::new("interrupted")),
        }
    };
    if status.success() {
        Ok(())
    } else {
        Err(output::explain(
            &slot.context,
            &path,
            "installer_exit",
            status.code(),
            slot.typed_command()?.as_deref(),
        ))
    }
}
