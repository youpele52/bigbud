//! A local terminal generation is never the workspace agent or the remote helper.
use crate::{
    AgentSession,
    inspect_local::control,
    supervisor::{SupervisorOptions, run_proxy, run_supervisor_with},
};
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    io,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use windows_sys::Win32::System::{
    JobObjects::IsProcessInJob,
    Threading::{
        CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_PROCESS_GROUP, DETACHED_PROCESS, GetCurrentProcess,
    },
};

fn endpoint(root: &Path) -> Result<(impl Sized, PathBuf)> {
    ensure!(
        root.is_absolute()
            && std::env::var_os("BIGBUD_AGENT_STATE_DIR").as_deref() == Some(root.as_os_str()),
        "explicit terminal generation required"
    );
    let name = root
        .file_name()
        .and_then(|v| v.to_str())
        .context("missing generation")?;
    ensure!(
        name.strip_prefix("state-")
            .is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit())),
        "invalid generation"
    );
    let guard = control::pin_terminal_directory(root.to_str().context("invalid state path")?)?;
    let canonical = root.canonicalize()?;
    let path = canonical
        .to_str()
        .and_then(|s| s.strip_prefix(r"\\?\"))
        .context("expected a canonical local volume")?;
    ensure!(
        path.as_bytes().get(1) == Some(&b':'),
        "expected a local drive"
    );
    let digest = Sha256::digest(path.as_bytes());
    Ok((
        guard,
        PathBuf::from(format!(r"\\.\pipe\bigbud-terminal-{digest:x}")),
    ))
}

/// The launcher is short-lived. The server must not inherit pipes or a kill-on-close
/// job from the desktop. A job that disallows breakaway refuses the launch.
pub fn launch_desktop_host(root: &Path) -> Result<u32> {
    let (_guard, _name) = endpoint(root)?;
    let child = Command::new(std::env::current_exe()?)
        .args([
            "--supervisor",
            "--local-desktop-host",
            "--exit-when-orphaned-and-empty",
        ])
        .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("could not start an independent terminal host")?;
    Ok(child.id())
}

pub fn run_desktop_host(root: &Path) -> Result<()> {
    let (_guard, name) = endpoint(root)?;
    let mut in_job = 0;
    // SAFETY: query this process's borrowed pseudo-handle, with a writable BOOL and
    // a null job handle to test membership in any inherited job.
    if unsafe { IsProcessInJob(GetCurrentProcess(), std::ptr::null_mut(), &mut in_job) } == 0 {
        return Err(io::Error::last_os_error().into());
    }
    ensure!(in_job == 0, "terminal host still belongs to a launcher job");
    let mut session = AgentSession::new()?;
    session.enable_windows_terminal();
    run_supervisor_with(
        session,
        &name,
        SupervisorOptions {
            exit_when_orphaned_and_empty: true,
        },
    )?;
    Ok(())
}

pub fn run_desktop_proxy(root: &Path) -> Result<()> {
    let (_guard, name) = endpoint(root)?;
    run_proxy(io::stdin(), io::stdout(), &name)?;
    Ok(())
}
