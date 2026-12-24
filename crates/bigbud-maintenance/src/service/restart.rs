use super::{opencode, proxy};
use crate::command::Invocation;
use crate::context::Context;
use crate::custom::LATEST;
use crate::protocol::{InstallationProof, InstallerKind, RestartStatus, ToolId};
use crate::usage::running;
use bigbud_system::process_usage::{ProcessTable, ProcessUse};

/// A process whose parent is the login session's service manager.
fn supervised(process: &ProcessUse) -> bool {
    if cfg!(target_os = "macos") {
        return process.parent_pid == Some(1);
    }
    process.parent_pid.is_some_and(|parent| {
        parent == 1
            || bigbud_system::process_identity::inspect(parent).is_some_and(|parent| {
                parent.same_user
                    && parent
                        .executable
                        .file_name()
                        .is_some_and(|name| name == "systemd")
            })
    })
}

/// Whether this process is the tool's own background service and not a user's session.
pub(crate) fn is_service(
    _context: &Context,
    proof: &InstallationProof,
    process: &ProcessUse,
) -> bool {
    match proof.tool {
        ToolId::CliProxyApi => supervised(process),
        ToolId::OpenCode => opencode::matches(process),
        _ => false,
    }
}

fn services(context: &Context, proof: &InstallationProof) -> Option<Vec<ProcessUse>> {
    let table = ProcessTable::read()?;
    Some(
        running(&table, proof)
            .into_iter()
            .filter(|process| is_service(context, proof, process))
            .collect(),
    )
}

/// Services an update of this tool will restart. Other programs may be using them too.
pub(crate) fn running_services(context: &Context, proof: &InstallationProof) -> Vec<String> {
    let name = match proof.tool {
        ToolId::CliProxyApi => "CLIProxyAPI",
        ToolId::OpenCode => "OpenCode",
        _ => return Vec::new(),
    };
    // bigbud may have started the proxy itself. That copy needs a restart as well.
    let found = match proof.tool {
        ToolId::CliProxyApi => ProcessTable::read().map(|table| running(&table, proof)),
        _ => services(context, proof),
    };
    // An unreadable process list must not hide a restart from the approval.
    if found.is_none_or(|found| !found.is_empty()) {
        vec![name.to_owned()]
    } else {
        Vec::new()
    }
}

pub(crate) enum Restart {
    /// Nothing to run.
    Settled(RestartStatus, Option<String>),
    Run(Box<(Invocation, Confirm)>),
}

/// How to tell that the service now runs the installed version.
pub(crate) struct Confirm {
    proof: InstallationProof,
    before: Vec<u32>,
}

/// Decides from what is running now, so asking twice never restarts twice.
/// `installed_at` is when the installer ended, in seconds since 1970.
pub(crate) fn plan(
    context: &Context,
    proof: &InstallationProof,
    installed_at: Option<u64>,
) -> Result<Restart, &'static str> {
    let table = ProcessTable::read().ok_or("service_restart")?;
    let processes = running(&table, proof);
    let version = proof.observed_version.clone();
    let command = match proof.tool {
        ToolId::CliProxyApi => {
            let Some(process) = processes.first() else {
                return Ok(Restart::Settled(RestartStatus::NotRunning, None));
            };
            let service = processes.iter().find(|process| supervised(process));
            let running = proxy::version(proof, service.unwrap_or(process));
            if running.is_some() && running == version {
                return Ok(Restart::Settled(RestartStatus::AlreadyCurrent, running));
            }
            match service.and_then(|service| proxy::restart_command(context, proof, service)) {
                Some(command) => command,
                None => return Ok(Restart::Settled(RestartStatus::NotOwned, running)),
            }
        }
        ToolId::OpenCode => {
            let mut services = processes
                .iter()
                .filter(|process| opencode::matches(process))
                .peekable();
            if services.peek().is_none() {
                return Ok(Restart::Settled(RestartStatus::NotRunning, None));
            }
            // It does not report a version, but one started after the installer ended is new.
            if installed_at.is_some_and(|end| services.all(|service| service.start_time > end)) {
                return Ok(Restart::Settled(RestartStatus::AlreadyCurrent, version));
            }
            opencode::restart_command(proof)
        }
        _ => return Ok(Restart::Settled(RestartStatus::NotRunning, None)),
    };
    let confirm = Confirm {
        proof: proof.clone(),
        before: processes.iter().map(|process| process.pid).collect(),
    };
    Ok(Restart::Run(Box::new((command, confirm))))
}

impl Confirm {
    /// The new version, once a service that was not running before runs it.
    pub(crate) fn check(&self, context: &Context) -> Option<String> {
        let expected = &self.proof.observed_version;
        services(context, &self.proof)?
            .iter()
            .filter(|process| !self.before.contains(&process.pid))
            .find_map(|process| match self.proof.tool {
                // A newly started service is all there is to see after a user's own command.
                _ if self.proof.installer == InstallerKind::UserCommand => {
                    Some(expected.clone().unwrap_or_else(|| LATEST.to_owned()))
                }
                ToolId::CliProxyApi => proxy::version(&self.proof, process)
                    .filter(|found| Some(found) == expected.as_ref()),
                _ => expected.clone(),
            })
    }
}
