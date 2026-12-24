//! Opt-in terminal endpoint. Its socket, lifecycle data and lock are independent
//! of the full workspace agent. A proxy never starts a replacement supervisor.
use std::fs::{self, File};
use std::io;
use std::os::unix::fs::{DirBuilderExt, MetadataExt};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;

use anyhow::{Context, Result, ensure};

use super::{assert_secure_directory, core::assert_secure_socket};
use crate::AgentSession;
use crate::supervisor::{SupervisorLogging, SupervisorOptions, run_proxy, run_supervisor_with};

const SOCKET: &str = "terminal.sock";

fn terminal_root() -> Result<PathBuf> {
    ensure!(
        std::env::var_os("BIGBUD_AGENT_STATE_DIR").is_none(),
        "terminal mode does not accept the workspace agent state override"
    );
    let home = PathBuf::from(std::env::var_os("HOME").context("terminal mode requires HOME")?);
    ensure!(
        home.is_absolute(),
        "terminal mode requires an absolute HOME"
    );
    let home = home
        .canonicalize()
        .context("cannot resolve terminal home")?;
    let metadata = fs::metadata(&home)?;
    // SAFETY: getuid reads the current process identity and has no preconditions.
    let uid = unsafe { libc::getuid() };
    ensure!(
        metadata.is_dir() && metadata.uid() == uid && metadata.mode() & 0o022 == 0,
        "terminal home must be owned by this user and not writable by others"
    );
    let root = home.join(".bigbud-terminal");
    ensure!(
        root.join(SOCKET).as_os_str().as_encoded_bytes().len() <= 100,
        "terminal socket path is too long"
    );
    Ok(root)
}

/// Start in the foreground. The launcher owns the process lifetime, not a proxy.
pub fn run_terminal_server() -> Result<()> {
    let root = terminal_root()?;
    match fs::DirBuilder::new().mode(0o700).create(&root) {
        Ok(()) => {}
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
        Err(err) => return Err(err.into()),
    }
    assert_secure_directory(&root)?;
    // Lock the directory itself; there is no lock file to follow or truncate.
    let guard = File::open(&root)?;
    guard
        .try_lock()
        .context("terminal supervisor state is already in use")?;
    let socket = root.join(SOCKET);
    match fs::symlink_metadata(&socket) {
        Ok(metadata) => {
            assert_secure_socket(&metadata)?;
            match UnixStream::connect(&socket) {
                Err(err) if err.kind() == io::ErrorKind::ConnectionRefused => {
                    fs::remove_file(&socket)?
                }
                Err(err) => return Err(err.into()),
                Ok(_) => anyhow::bail!("terminal supervisor already running"),
            }
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => return Err(err.into()),
    }
    let logging = SupervisorLogging::start(&root)?;
    let result = (|| -> Result<()> {
        let mut session = AgentSession::new()?;
        session.enable_terminal_helper(&root);
        run_supervisor_with(
            session,
            &socket,
            SupervisorOptions {
                exit_when_orphaned_and_empty: true,
            },
        )?;
        Ok(())
    })();
    let finished = logging.finish();
    result?;
    finished.context("terminal supervisor logging did not settle")
}

/// Refuse unknown or untrusted endpoints instead of falling back to the full agent.
pub fn run_terminal_proxy() -> Result<()> {
    let root = terminal_root()?;
    assert_secure_directory(&root)?;
    let socket = root.join(SOCKET);
    assert_secure_socket(&fs::symlink_metadata(&socket)?)?;
    run_proxy(io::stdin(), io::stdout().lock(), &socket).context("terminal proxy failed")
}
