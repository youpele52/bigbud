//! Runs the qualification probe: the launcher re-executes itself as the
//! sandboxed program and reports what it could and could not do from inside.

use std::fs;
use std::io::Read;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::net::UnixListener;

use serde_json::Value;

use super::sys::{check_int, exit_child};
use super::{landlock, launch};
use crate::error::SandboxError;
use crate::probe::{echo, report};
use crate::spec::{LAUNCHER_NAME, ProbeTargets, SandboxSpec};

const MAX_SOCKET_PATH: usize = 100;
const MAX_OUTPUT: u64 = 64 * 1024;

fn preconditions(spec: &SandboxSpec, targets: &ProbeTargets) -> Result<(), SandboxError> {
    let is_file = |path: &std::path::Path| fs::metadata(path).map(|meta| meta.is_file());
    // A denial only counts if the target really exists outside the sandbox.
    if !matches!(is_file(&targets.sibling), Ok(true))
        || !matches!(is_file(&targets.agents), Ok(true))
    {
        return Err(SandboxError::ProbeInvalid(
            "sibling and agents files must exist on the host",
        ));
    }
    if !matches!(
        fs::metadata(&targets.home).map(|meta| meta.is_dir()),
        Ok(true)
    ) {
        return Err(SandboxError::ProbeInvalid(
            "home folder must exist on the host",
        ));
    }
    if !matches!(is_file(&spec.payload.join(LAUNCHER_NAME)), Ok(true)) {
        return Err(SandboxError::ProbeInvalid(
            "the payload must contain the launcher",
        ));
    }
    Ok(())
}

fn pipe() -> Result<(OwnedFd, OwnedFd), SandboxError> {
    let mut fds = [0 as RawFd; 2];
    // SAFETY: `fds` is a valid two-element array for pipe2 to fill.
    check_int(
        unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC) },
        "probe-pipe",
    )?;
    // SAFETY: pipe2 succeeded; both descriptors are new and owned here.
    Ok(unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) })
}

/// Forks the echo server. The caller kills and reaps it.
fn start_echo(listener: &UnixListener) -> Result<libc::pid_t, SandboxError> {
    // SAFETY: the launcher is single-threaded; the child only serves and exits.
    let pid = check_int(unsafe { libc::fork() }, "probe-echo")?;
    if pid == 0 {
        // SAFETY: integer-only prctl; the echo server must not outlive the probe.
        unsafe { libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL, 0, 0, 0) };
        let _ended = echo::serve(listener);
        exit_child(0);
    }
    Ok(pid)
}

fn stop(pid: libc::pid_t) {
    let mut status = 0;
    // SAFETY: integer-only kill and a valid out-parameter for waitpid on our own child.
    unsafe {
        libc::kill(pid, libc::SIGKILL);
        libc::waitpid(pid, &raw mut status, 0);
    }
}

fn probe_inner(spec: &SandboxSpec, targets: &ProbeTargets) -> Result<(i32, String), SandboxError> {
    preconditions(spec, targets)?;
    let socket = spec.state.join("probe-model.sock");
    if socket.as_os_str().len() > MAX_SOCKET_PATH {
        return Err(SandboxError::ProbeInvalid(
            "state path too long for a Unix socket",
        ));
    }
    match fs::remove_file(&socket) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(SandboxError::Setup {
                stage: "probe-socket",
                errno: error.raw_os_error().unwrap_or(-1),
            });
        }
    }
    let listener = UnixListener::bind(&socket).map_err(|error| SandboxError::Setup {
        stage: "probe-socket",
        errno: error.raw_os_error().unwrap_or(-1),
    })?;
    let echo = start_echo(&listener)?;
    drop(listener);
    let (reader, writer) = match pipe() {
        Ok(pair) => pair,
        Err(error) => {
            stop(echo);
            return Err(error);
        }
    };
    let mut probe = spec.clone();
    probe.model_socket = Some(socket.clone());
    // The echo server is a live host process; the sandbox's procfs must not show it.
    probe
        .args
        .extend(["--host-pid".into(), echo.to_string().into()]);
    let result = launch::run(&probe, Some(writer.as_raw_fd()));
    drop(writer);
    stop(echo);
    let removed = fs::remove_file(&socket);
    let code = result?;
    removed.map_err(|error| SandboxError::Setup {
        stage: "probe-socket",
        errno: error.raw_os_error().unwrap_or(-1),
    })?;
    let mut output = String::new();
    fs::File::from(reader)
        .take(MAX_OUTPUT)
        .read_to_string(&mut output)
        .map_err(|error| SandboxError::Setup {
            stage: "probe-output",
            errno: error.raw_os_error().unwrap_or(-1),
        })?;
    Ok((code, output))
}

/// The verdict as JSON. Never qualified unless the child exited cleanly and
/// every expectation matched.
pub fn probe(spec: &SandboxSpec, targets: &ProbeTargets) -> Value {
    let abi = landlock::abi();
    match probe_inner(spec, targets) {
        Ok((0, output)) => report::evaluate(&output, abi),
        Ok((code, _)) => report::refused(
            "probe-mismatch",
            &format!("probe child exited with {code}"),
            abi,
        ),
        Err(error) => report::refused(error.reason(), &error.to_string(), abi),
    }
}
