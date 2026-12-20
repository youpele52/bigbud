//! One sandboxed launch, in this order: refuse elevation, prepare the layout,
//! create or derive the AppContainer, grant the two ACEs, create the job, open
//! the model channel, create the program suspended, assign it to the job,
//! resume it, relay the model channel, wait, and close the job (which kills
//! anything left). Any failure before the resume refuses the launch.

use std::fs;
use std::os::windows::io::{AsHandle, AsRawHandle, OwnedHandle};
use std::time::Duration;

use windows_sys::Win32::Foundation::{
    ERROR_DIRECTORY, ERROR_FILE_NOT_FOUND, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows_sys::Win32::System::SystemInformation::GetSystemWindowsDirectoryW;
use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, INFINITE, ResumeThread, TerminateProcess, WaitForSingleObject,
};

use super::appcontainer::{self, ContainerSid, PAYLOAD_ACCESS, STATE_ACCESS};
use super::channel::{self, ChildEnds};
use super::job;
use super::process::{self, Launch, STDERR, STDIN, STDOUT};
use super::sys::{check, io_code, last_error, setup};
use crate::error::SandboxError;
use crate::plan::{self, STATE_DIRS, wide};
use crate::spec::SandboxSpec;
use crate::spec::paths::join;

const SYSTEM_ROOT_CHARS: usize = 512;

/// A real directory, not a link: granting through a junction or symlink would
/// grant the container its target.
fn real_directory(path: &str, stage: &'static str) -> Result<(), SandboxError> {
    let meta = fs::symlink_metadata(path).map_err(|error| setup(stage, io_code(&error)))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(setup(stage, ERROR_DIRECTORY));
    }
    Ok(())
}

fn host_layout(spec: &SandboxSpec) -> Result<(), SandboxError> {
    real_directory(&spec.payload, "payload")?;
    match fs::metadata(plan::program_path(spec)) {
        Ok(meta) if meta.is_file() => {}
        Ok(_) => return Err(setup("program", ERROR_FILE_NOT_FOUND)),
        Err(error) => return Err(setup("program", io_code(&error))),
    }
    fs::create_dir_all(&spec.state).map_err(|error| setup("state", io_code(&error)))?;
    real_directory(&spec.state, "state")?;
    for dir in STATE_DIRS {
        fs::create_dir(join(&spec.state, dir))
            .or_else(|error| match error.kind() {
                std::io::ErrorKind::AlreadyExists => Ok(()),
                _ => Err(error),
            })
            .map_err(|error| setup("state", io_code(&error)))?;
    }
    Ok(())
}

/// The real Windows directory from the kernel, not from this process's
/// (caller-controlled) environment.
pub fn system_root() -> Result<String, SandboxError> {
    let mut buffer = vec![0u16; SYSTEM_ROOT_CHARS];
    // SAFETY: the buffer holds exactly the number of UTF-16 units passed.
    let length =
        unsafe { GetSystemWindowsDirectoryW(buffer.as_mut_ptr(), SYSTEM_ROOT_CHARS as u32) };
    let units = buffer
        .get(..length as usize)
        .filter(|units| !units.is_empty())
        .ok_or(setup("system-root", last_error()))?;
    String::from_utf16(units).map_err(|_| setup("system-root", 0))
}

/// Runs the program in the sandbox and returns its exit code. `stdout` replaces
/// the program's standard output when given. `timeout` bounds the whole run.
pub fn run(
    spec: &SandboxSpec,
    stdout: Option<&OwnedHandle>,
    timeout: Option<Duration>,
) -> Result<u32, SandboxError> {
    appcontainer::refuse_elevated()?;
    host_layout(spec)?;
    let sid = appcontainer::ensure_profile(&spec.profile)?;
    appcontainer::grant(&spec.payload, &sid, PAYLOAD_ACCESS, "grant-payload")?;
    appcontainer::grant(&spec.state, &sid, STATE_ACCESS, "grant-state")?;
    job::install_cancel()?;
    job::create(&spec.limits)?;
    let result = launch_in_job(spec, &sid, stdout, timeout);
    job::close();
    result
}

fn launch_in_job(
    spec: &SandboxSpec,
    sid: &ContainerSid,
    stdout: Option<&OwnedHandle>,
    timeout: Option<Duration>,
) -> Result<u32, SandboxError> {
    let (ends, host_side) = match spec.model_pipe.as_deref().map(channel::open).transpose()? {
        Some((ends, host_side)) => (Some(ends), Some(host_side)),
        None => (None, None),
    };
    let std = [
        process::std_handle(STDIN)?,
        match stdout {
            Some(handle) => Some(process::inheritable(handle.as_handle(), "stdout")?),
            None => process::std_handle(STDOUT)?,
        },
        process::std_handle(STDERR)?,
    ];
    let environment =
        plan::environment(spec, &system_root()?, ends.as_ref().map(ChildEnds::handles));
    let block = plan::environment_block(&environment);
    let application = wide(&plan::program_path(spec));
    let directory = wide(&spec.state);
    let extra: Vec<&OwnedHandle> = ends
        .iter()
        .flat_map(|ends| [&ends.reads, &ends.writes])
        .collect();
    let [input, output, error] = &std;
    let child = process::spawn_suspended(Launch {
        application: &application,
        command_line: wide(&plan::command_line(spec)),
        environment: &block,
        directory: &directory,
        sid,
        std: [input.as_ref(), output.as_ref(), error.as_ref()],
        extra: &extra,
    })?;
    // Only the child holds its pipe ends now, so their EOFs track its lifetime.
    drop(extra);
    drop(ends);
    drop(std);
    if let Err(error) = job::assign(&child.process) {
        // SAFETY: terminates our own suspended child, which never ran.
        let _terminated = unsafe { TerminateProcess(child.process.as_raw_handle(), 1) };
        return Err(error);
    }
    // A relay that cannot start leaves the suspended child to die with the job.
    let relay = host_side.map(channel::start).transpose()?;
    // SAFETY: the primary thread of our own suspended child.
    if unsafe { ResumeThread(child.thread.as_raw_handle()) } == u32::MAX {
        let failed = setup("resume", last_error());
        job::close();
        stop_after_exit(&child.process, relay);
        return Err(failed);
    }
    let waited = wait(&child.process, timeout);
    if waited.is_err() {
        job::close();
    }
    stop_after_exit(&child.process, relay);
    waited
}

/// Waits for the child to be gone (the job was closed or it exited), then stops
/// the relay, whose shutdown relies on the child's pipe ends being closed.
fn stop_after_exit(process: &OwnedHandle, relay: Option<channel::Relay>) {
    // SAFETY: an open process handle; termination always completes.
    let _gone = unsafe { WaitForSingleObject(process.as_raw_handle(), INFINITE) };
    if let Some(relay) = relay {
        relay.stop();
    }
}

fn wait(process: &OwnedHandle, timeout: Option<Duration>) -> Result<u32, SandboxError> {
    let millis = timeout.map_or(INFINITE, |timeout| {
        u32::try_from(timeout.as_millis()).map_or(INFINITE - 1, |ms| ms.min(INFINITE - 1))
    });
    // SAFETY: an open process handle.
    let woke = unsafe { WaitForSingleObject(process.as_raw_handle(), millis) };
    if woke == WAIT_TIMEOUT {
        return Err(setup("timeout", WAIT_TIMEOUT));
    }
    if woke != WAIT_OBJECT_0 {
        return Err(setup("wait", last_error()));
    }
    let mut code = 0u32;
    // SAFETY: an open process handle that has exited and a valid out-parameter.
    check(
        unsafe { GetExitCodeProcess(process.as_raw_handle(), &raw mut code) },
        "exit-code",
    )?;
    Ok(code)
}
