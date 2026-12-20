//! Runs the qualification probe: the launcher stages a copy of itself in the
//! payload, runs it as the sandboxed program with the exact production profile,
//! serves its own echo model channel and a loopback listener, and reports what
//! the copy could and could not do from inside.

use std::fs::{self, File};
use std::io::Read;
use std::net::TcpListener;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::Value;

use super::channel::anonymous_pipe;
use super::launch::{self, system_root};
use super::sys::{io_code, setup};
use crate::error::SandboxError;
use crate::probe::{echo, report};
use crate::spec::paths::{join, within};
use crate::spec::{LAUNCHER_NAME, ProbeTargets, SandboxSpec, probe_child_args};

const MAX_OUTPUT: u64 = 64 * 1024;
const PROBE_TIMEOUT: Duration = Duration::from_secs(60);

fn is_file(path: &str) -> bool {
    fs::metadata(path).is_ok_and(|meta| meta.is_file())
}

fn preconditions(spec: &SandboxSpec, targets: &ProbeTargets) -> Result<(), SandboxError> {
    // A denial only counts if the target really exists outside the sandbox.
    if !is_file(&targets.sibling) || !is_file(&targets.agents) || !is_file(&targets.system_file) {
        return Err(SandboxError::ProbeInvalid(
            "sibling, agents and system files must exist on the host",
        ));
    }
    if !fs::metadata(&targets.home).is_ok_and(|meta| meta.is_dir()) {
        return Err(SandboxError::ProbeInvalid(
            "home folder must exist on the host",
        ));
    }
    let inside = |path: &str| within(path, &spec.payload) || within(path, &spec.state);
    if [
        &targets.sibling,
        &targets.agents,
        &targets.home,
        &targets.system_file,
    ]
    .iter()
    .any(|path| inside(path))
    {
        return Err(SandboxError::ProbeInvalid(
            "probe targets must be outside the payload and state",
        ));
    }
    // App packages may read the Windows directory, so a file there proves nothing.
    if within(&targets.system_file, &system_root()?) {
        return Err(SandboxError::ProbeInvalid(
            "the system file must be outside the Windows directory",
        ));
    }
    Ok(())
}

/// Copies this executable into the payload, unless it already runs from there.
fn stage_launcher(spec: &SandboxSpec) -> Result<(), SandboxError> {
    let current = std::env::current_exe().map_err(|error| setup("probe-stage", io_code(&error)))?;
    let target = join(&spec.payload, LAUNCHER_NAME);
    let same = match (fs::canonicalize(&current), fs::canonicalize(&target)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    };
    if !same {
        fs::copy(&current, &target).map_err(|error| setup("probe-stage", io_code(&error)))?;
    }
    Ok(())
}

fn pipe_name() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_nanos());
    format!(r"\\.\pipe\bigbud-probe-{}-{nanos}", std::process::id())
}

fn probe_inner(spec: &SandboxSpec, targets: &ProbeTargets) -> Result<(u32, String), SandboxError> {
    preconditions(spec, targets)?;
    stage_launcher(spec)?;
    // Something must accept on loopback, or a refused connection would be
    // indistinguishable from a sandbox denial.
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| setup("probe-listen", io_code(&error)))?;
    let port = listener
        .local_addr()
        .map_err(|error| setup("probe-listen", io_code(&error)))?
        .port();
    let name = pipe_name();
    let echo = echo::start(&name)?;
    let (reader, writer) = match anonymous_pipe() {
        Ok(pair) => pair,
        Err(error) => {
            echo.stop();
            return Err(error);
        }
    };
    let collector = std::thread::Builder::new()
        .name("probe-output".into())
        .spawn(move || {
            let mut output = String::new();
            File::from(reader)
                .take(MAX_OUTPUT)
                .read_to_string(&mut output)
                .map(|_| output)
        });
    let collector = match collector {
        Ok(thread) => thread,
        Err(error) => {
            echo.stop();
            return Err(setup("probe-output", io_code(&error)));
        }
    };
    let mut probe = spec.clone();
    probe.model_pipe = Some(name);
    probe.args = probe_child_args(spec, targets, port);
    let result = launch::run(&probe, Some(&writer), Some(PROBE_TIMEOUT));
    drop(writer);
    echo.stop();
    drop(listener);
    let output = collector.join();
    let code = result?;
    let output = match output {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => return Err(setup("probe-output", io_code(&error))),
        Err(_) => return Err(setup("probe-output", 0)),
    };
    Ok((code, output))
}

/// The verdict as JSON. Never qualified unless the child exited cleanly and
/// every expectation matched.
pub fn probe(spec: &SandboxSpec, targets: &ProbeTargets) -> Value {
    match probe_inner(spec, targets) {
        Ok((0, output)) => report::evaluate(&output),
        Ok((code, _)) => {
            report::refused("probe-mismatch", &format!("probe child exited with {code}"))
        }
        Err(error) => report::refused(error.reason(), &error.to_string()),
    }
}
