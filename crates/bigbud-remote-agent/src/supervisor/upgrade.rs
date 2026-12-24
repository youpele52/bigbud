//! In-place upgrade of the local terminal host (terminal engine plan, Phase 3). The host saves
//! its terminals to a private file and replaces its own program with `exec`: the process, its
//! shells and the listening socket stay, and only client connections end. Until `exec` succeeds
//! nothing is changed that a dropped guard does not undo, so every refusal leaves the old host
//! running.

use std::convert::Infallible;
use std::ffi::CString;
use std::io;
use std::os::fd::RawFd;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, TryLockError};
use std::time::{Duration, Instant};

use bigbud_protocol::v1;

use super::super::logging;
use super::host_runtime::HostRuntime;
use super::{SupervisorOptions, Writer, drain, io_helpers::write_responses, signals};
use crate::AgentSession;
use crate::pty::InheritedDescriptors;
use crate::pty::freeze::{Frozen, Pause};

#[path = "upgrade.client.rs"]
mod client;
#[path = "upgrade.file.rs"]
mod file;
#[path = "upgrade.resume.rs"]
mod resume;

pub use client::{UpgradeOutcome, request_upgrade};
pub use resume::{check_upgrade, resume_supervisor};

/// How long running terminal operations may take to finish before the upgrade gives up.
const FREEZE_BUDGET: Duration = Duration::from_secs(3);
/// The new program's first start may be slow (macOS checks its signature); terminals still run.
const WARM_UP_BUDGET: Duration = Duration::from_secs(20);
/// The terminals are frozen during this check.
const CHECK_BUDGET: Duration = Duration::from_secs(5);
const RETRY: Duration = Duration::from_millis(2);

/// An ordinary start removes what an interrupted upgrade left: its terminals are gone.
pub(super) fn discard_stale(root: &Path) {
    if let Err(error) = file::discard(root) {
        eprintln!("stale saved terminal host not deleted: {error}");
    }
}

/// What startup leaves for a later upgrade.
pub(super) struct UpgradeContext {
    pub listener_fd: RawFd,
    pub root: PathBuf,
    pub epoch: String,
    pub options: SupervisorOptions,
}

/// Replaces this program, or answers why it did not.
pub(super) fn handle(
    sessions: &Arc<Mutex<AgentSession>>,
    runtime: &HostRuntime,
    writer: &Writer,
    request: &v1::SupervisorUpgradeRequest,
) -> io::Result<()> {
    let Err(reason) = attempt(sessions, runtime, request);
    eprintln!("terminal host upgrade refused: {reason}");
    let refusal = v1::SupervisorUpgradeRefusal {
        request_id: request.request_id.clone(),
        reason: reason.to_owned(),
    };
    let frame = v1::Frame {
        payload: Some(v1::frame::Payload::SupervisorUpgradeRefusal(Box::new(
            refusal,
        ))),
    };
    write_responses(writer, vec![frame])
}

fn attempt(
    sessions: &Arc<Mutex<AgentSession>>,
    runtime: &HostRuntime,
    request: &v1::SupervisorUpgradeRequest,
) -> Result<Infallible, &'static str> {
    let context = runtime.upgrade.get().ok_or("not-a-local-host")?;
    if request.expected_epoch != context.epoch {
        return Err("another-host");
    }
    let binary = Path::new(&request.binary_path);
    verify_binary(binary)?;
    let _no_shutdown = drain::try_own().ok_or("stopping")?;
    check_with(binary, None, &request.expected_build_digest, WARM_UP_BUDGET)?;
    eprintln!("terminal host upgrade starting");
    let _log = logging::suspend(&context.root).map_err(|_| "log-unavailable")?;

    let pause = Pause::begin().ok_or("stopping")?;
    let (_tick, mut session, frozen) = freeze(sessions, runtime, &pause)?;
    let mut export = session.export_host(&frozen)?;
    export.handoff.listener_fd = context.listener_fd;
    export.handoff.exit_when_orphaned_and_empty = context.options.exit_when_orphaned_and_empty;
    let saved = file::Saved::write(&context.root, &export.handoff).map_err(|_| "save-failed")?;
    check_with(
        binary,
        Some(saved.path()),
        &request.expected_build_digest,
        CHECK_BUDGET,
    )?;
    let arguments = Arguments::new(binary, context.options).ok_or("binary-path")?;
    export.masters.push(context.listener_fd);
    let _inherited =
        InheritedDescriptors::allow(export.masters).map_err(|_| "descriptors-unavailable")?;
    let _signals = signals::Handover::begin().ok_or("stopping")?;
    arguments.exec();
    Err("exec-failed")
}

/// Waits for running terminal operations to end. They may need the session lock, so it is
/// released between attempts.
fn freeze<'a>(
    sessions: &'a Mutex<AgentSession>,
    runtime: &'a HostRuntime,
    pause: &'a Pause,
) -> Result<(MutexGuard<'a, ()>, MutexGuard<'a, AgentSession>, Frozen<'a>), &'static str> {
    let deadline = Instant::now() + FREEZE_BUDGET;
    loop {
        let tick = match runtime.policy_tick.try_lock() {
            Ok(tick) => Some(tick),
            Err(TryLockError::Poisoned(poisoned)) => Some(PoisonError::into_inner(poisoned)),
            Err(TryLockError::WouldBlock) => None,
        };
        if let Some(tick) = tick {
            let session = sessions.lock().map_err(|_| "session-unavailable")?;
            if let Some(frozen) = pause.try_freeze() {
                return Ok((tick, session, frozen));
            }
        }
        if Instant::now() >= deadline {
            return Err("terminals-busy");
        }
        std::thread::sleep(RETRY);
    }
}

/// The program must be a file only this user can change.
fn verify_binary(binary: &Path) -> Result<(), &'static str> {
    let metadata = std::fs::symlink_metadata(binary).map_err(|_| "binary-unavailable")?;
    // SAFETY: geteuid has no preconditions.
    let user = unsafe { libc::geteuid() };
    if !binary.is_absolute()
        || !metadata.is_file()
        || metadata.uid() != user
        || metadata.mode() & 0o022 != 0
    {
        return Err("binary-not-trusted");
    }
    Ok(())
}

/// Runs the new program's `--check-upgrade`, with the saved host when there is one.
fn check_with(
    binary: &Path,
    saved: Option<&Path>,
    digest: &str,
    budget: Duration,
) -> Result<(), &'static str> {
    let mut command = Command::new(binary);
    command
        .arg("--check-upgrade")
        .args(saved)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = crate::spawn_gate::spawn(&mut command).map_err(|_| "new-build-not-started")?;
    let deadline = Instant::now() + budget;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(RETRY),
            _ => break None,
        }
    };
    let Some(status) = status else {
        let _killed = child.kill();
        let _reaped = child.wait();
        return Err("new-build-too-slow");
    };
    // One short line: it fits the pipe, so the program could end before it was read.
    let mut output = String::new();
    let read = child
        .stdout
        .take()
        .map(|stdout| io::Read::read_to_string(&mut io::Read::take(stdout, 1024), &mut output));
    if status.success()
        && matches!(read, Some(Ok(_)))
        && output.trim_end() == resume::check_line(digest)
    {
        Ok(())
    } else {
        Err("new-build-rejected")
    }
}

/// The new program's argument list, built before the last step so that step allocates nothing.
struct Arguments {
    program: CString,
    arguments: Vec<CString>,
}

impl Arguments {
    fn new(binary: &Path, options: SupervisorOptions) -> Option<Self> {
        let program = CString::new(binary.as_os_str().as_bytes()).ok()?;
        let mut arguments = vec![
            program.clone(),
            c"--supervisor".to_owned(),
            c"--local-desktop-host".to_owned(),
        ];
        if options.exit_when_orphaned_and_empty {
            arguments.push(c"--exit-when-orphaned-and-empty".to_owned());
        }
        arguments.push(c"--resume-upgrade".to_owned());
        Some(Self { program, arguments })
    }

    /// Returns only when the program could not be replaced.
    fn exec(&self) {
        let mut pointers = self
            .arguments
            .iter()
            .map(|argument| argument.as_ptr())
            .collect::<Vec<_>>();
        pointers.push(std::ptr::null());
        // `CommandExt::exec` is not used: it resets SIGPIPE, which this program ignores.
        // SAFETY: program and every argument are NUL-terminated and outlive the call, and the
        // pointer list ends with a null pointer. The environment is this process's own.
        unsafe { libc::execv(self.program.as_ptr(), pointers.as_ptr()) };
    }
}
