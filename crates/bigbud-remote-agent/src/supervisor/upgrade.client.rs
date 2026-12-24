//! `--upgrade-supervisor`: the new build asks the running host to become it, then confirms the
//! result from a fresh hello. It never starts, stops or signals a host.

use std::io;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::{Duration, Instant};

use bigbud_protocol::{
    DEFAULT_MAX_FRAME_BYTES, pty_lifecycle::UPGRADE_CAPABILITY, read_frame, v1, write_frame,
};
use v1::frame::Payload;

use super::super::super::control;
use crate::identity;

/// Longer than the host's own budgets together, so its refusal always arrives first.
const ANSWER_BUDGET: Duration = Duration::from_secs(40);
const CONFIRM_BUDGET: Duration = Duration::from_secs(10);
const HELLO_BUDGET: Duration = Duration::from_secs(5);

#[derive(Debug, PartialEq, Eq)]
pub enum UpgradeOutcome {
    /// The host runs this build and kept its epoch, so its terminals continue.
    Complete,
    /// The host already ran this build.
    Current,
    /// The host predates in-place upgrades.
    Unsupported,
    /// The host did not change; the reason is a short stable code.
    Refused(String),
}

fn hello(socket_path: &Path) -> io::Result<(UnixStream, v1::AgentHello)> {
    control::verify_control_socket(socket_path)?;
    let mut stream = UnixStream::connect(socket_path)?;
    stream.set_read_timeout(Some(HELLO_BUDGET))?;
    let hello = control::exchange_hello(&mut stream, "upgrade")?;
    Ok((stream, hello))
}

/// `same_build` also upgrades a host that already runs this build, for tests and repairs.
pub fn request_upgrade(socket_path: &Path, same_build: bool) -> io::Result<UpgradeOutcome> {
    let (mut stream, before) = hello(socket_path)?;
    if before.build_digest == identity::build_digest() && !same_build {
        return Ok(UpgradeOutcome::Current);
    }
    if !before
        .capabilities
        .iter()
        .any(|capability| capability.name == UPGRADE_CAPABILITY && capability.major == 1)
    {
        return Ok(UpgradeOutcome::Unsupported);
    }
    let binary = std::fs::canonicalize(std::env::current_exe()?)?;
    let request = v1::SupervisorUpgradeRequest {
        request_id: format!("upgrade-{}", std::process::id()),
        expected_epoch: before.agent_epoch.clone(),
        binary_path: binary
            .to_str()
            .ok_or_else(|| io::Error::other("the program path is not UTF-8"))?
            .to_owned(),
        expected_build_digest: identity::build_digest().to_owned(),
    };
    let frame = v1::Frame {
        payload: Some(Payload::SupervisorUpgradeRequest(Box::new(request))),
    };
    write_frame(&mut stream, &frame, DEFAULT_MAX_FRAME_BYTES).map_err(io::Error::other)?;
    stream.set_read_timeout(Some(ANSWER_BUDGET))?;
    // Any other frame is a lifecycle event for this connection. The end of the connection,
    // clean or not, means the old program is gone.
    while let Ok(Some(frame)) = read_frame(&mut stream, DEFAULT_MAX_FRAME_BYTES) {
        match frame.payload {
            Some(Payload::SupervisorUpgradeRefusal(refusal)) => {
                return Ok(UpgradeOutcome::Refused(refusal.reason));
            }
            Some(Payload::ProtocolError(error)) => return Err(io::Error::other(error.message)),
            _ => {}
        }
    }
    drop(stream);
    confirm(socket_path, &before)
}

fn confirm(socket_path: &Path, before: &v1::AgentHello) -> io::Result<UpgradeOutcome> {
    let deadline = Instant::now() + CONFIRM_BUDGET;
    loop {
        match hello(socket_path) {
            Ok((_, after)) if after.agent_epoch != before.agent_epoch => {
                return Err(io::Error::other("another terminal host took over"));
            }
            Ok((_, after)) if after.build_digest == identity::build_digest() => {
                return Ok(UpgradeOutcome::Complete);
            }
            Ok(_) => return Err(io::Error::other("the terminal host did not change")),
            Err(error) if Instant::now() >= deadline => return Err(error),
            Err(_) => std::thread::sleep(Duration::from_millis(20)),
        }
    }
}
