//! `--supervisor` and the commands of its in-place upgrade.

#[cfg(unix)]
use anyhow::Context;
use anyhow::Result;
#[cfg(unix)]
use bigbud_remote_agent::{
    AgentSession,
    state::{AgentState, supervisor_socket_path},
    supervisor::{UpgradeOutcome, check_upgrade as check, request_upgrade, run_supervisor_with},
};

#[cfg(unix)]
use super::{enable_paste_staging, sweep_terminal_transfer_stages};

/// `--supervisor` flags (terminal lifecycle plan §7.3 items 7 and 9).
#[derive(Clone, Copy, Default)]
pub(super) struct SupervisorFlags {
    /// The desktop's local terminal host: detach from the launcher, allow `local_launch`.
    local_desktop_host: bool,
    /// Exit after 60 s with no live PTY and no connected owner.
    exit_when_orphaned_and_empty: bool,
    /// Continue the terminals the previous program saved (set only by its in-place upgrade).
    resume_upgrade: bool,
}

pub(super) fn flags(arguments: impl Iterator<Item = String>) -> Result<SupervisorFlags> {
    let mut flags = SupervisorFlags::default();
    for argument in arguments {
        match argument.as_str() {
            "--local-desktop-host" => flags.local_desktop_host = true,
            "--exit-when-orphaned-and-empty" => flags.exit_when_orphaned_and_empty = true,
            "--resume-upgrade" => flags.resume_upgrade = true,
            other => anyhow::bail!("unknown supervisor flag: {other}"),
        }
    }
    Ok(flags)
}

#[cfg(unix)]
pub(super) fn run(
    root: std::path::PathBuf,
    managed: Option<bigbud_remote_agent::backend_service::ManagedAccountContext>,
) -> Result<()> {
    run_with(root, managed, SupervisorFlags::default())
}

#[cfg(unix)]
pub(super) fn run_with(
    root: std::path::PathBuf,
    managed: Option<bigbud_remote_agent::backend_service::ManagedAccountContext>,
    flags: SupervisorFlags,
) -> Result<()> {
    if flags.resume_upgrade {
        return bigbud_remote_agent::supervisor::resume_supervisor(&root, |session| {
            enable_paste_staging(session, &root);
        })
        .context("the upgraded terminal host failed");
    }
    if flags.local_desktop_host {
        bigbud_remote_agent::supervisor::detach_from_launcher()
            .context("failed to detach the terminal host from its launcher")?;
    }
    let state = AgentState::open_for_supervisor(&root)
        .with_context(|| format!("failed to open supervisor state at {}", root.display()))?;
    let logging = bigbud_remote_agent::supervisor::SupervisorLogging::start(&root)
        .context("failed to start bounded supervisor logging")?;
    let result = (|| {
        let mut session = AgentSession::with_epoch_and_journal(
            state.epoch().to_owned(),
            state.operation_journal_path(),
        )
        .context("failed to restore the supervisor session journal")?;
        enable_paste_staging(&mut session, &root);
        sweep_terminal_transfer_stages();
        // Terminal lifecycle (protocol 1.9): screens, spools, policy; opt-in per PTY.
        session.enable_terminal_lifecycle(&root, flags.local_desktop_host);
        if let Some(context) = managed {
            session
                .set_managed_service_account(context)
                .context("managed service lease unavailable")?;
        }
        let options = bigbud_remote_agent::supervisor::SupervisorOptions {
            exit_when_orphaned_and_empty: flags.exit_when_orphaned_and_empty,
        };
        run_supervisor_with(session, &supervisor_socket_path(root), options)
            .context("remote agent supervisor failed")
    })();
    if let Err(error) = &result {
        eprintln!("{error}");
    }
    let log_result = logging
        .finish()
        .context("supervisor logging did not settle");
    result.and(log_result)
}

#[cfg(not(unix))]
pub(super) fn run(
    root: std::path::PathBuf,
    managed: Option<bigbud_remote_agent::backend_service::ManagedAccountContext>,
) -> Result<()> {
    run_with(root, managed, SupervisorFlags::default())
}

#[cfg(windows)]
pub(super) fn run_with(
    root: std::path::PathBuf,
    managed: Option<bigbud_remote_agent::backend_service::ManagedAccountContext>,
    flags: SupervisorFlags,
) -> Result<()> {
    anyhow::ensure!(
        managed.is_none() && flags.local_desktop_host && flags.exit_when_orphaned_and_empty,
        "Windows supports only the local desktop terminal supervisor"
    );
    bigbud_remote_agent::state::run_desktop_host(&root)
}

#[cfg(not(any(unix, windows)))]
pub(super) fn run_with(
    _root: std::path::PathBuf,
    _managed: Option<bigbud_remote_agent::backend_service::ManagedAccountContext>,
    _flags: SupervisorFlags,
) -> Result<()> {
    anyhow::bail!("the remote agent supervisor requires Unix-domain sockets on this platform")
}

/// `--check-upgrade [file]`: the running host asks whether this build can continue it.
#[cfg(unix)]
pub(super) fn check_upgrade(mut arguments: impl Iterator<Item = std::ffi::OsString>) -> Result<()> {
    let saved = arguments.next().map(std::path::PathBuf::from);
    anyhow::ensure!(
        arguments.next().is_none(),
        "unexpected upgrade check arguments"
    );
    println!("{}", check(saved.as_deref())?);
    Ok(())
}

/// `--upgrade-supervisor [--same-build]`: one tab-separated outcome line; exit 1 only when the
/// host's state could not be confirmed.
#[cfg(unix)]
pub(super) fn upgrade(
    root: &std::path::Path,
    mut arguments: impl Iterator<Item = String>,
) -> Result<()> {
    let same_build = match arguments.next().as_deref() {
        None => false,
        Some("--same-build") => true,
        Some(other) => anyhow::bail!("unknown upgrade flag: {other}"),
    };
    let outcome = request_upgrade(&supervisor_socket_path(root), same_build)
        .context("failed to upgrade the terminal host")?;
    match outcome {
        UpgradeOutcome::Complete => println!("upgrade-complete"),
        UpgradeOutcome::Current => println!("upgrade-current"),
        UpgradeOutcome::Unsupported => println!("upgrade-unsupported"),
        UpgradeOutcome::Refused(reason) => println!("upgrade-refused\t{reason}"),
    }
    Ok(())
}
