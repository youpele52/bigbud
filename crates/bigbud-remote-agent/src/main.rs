#[path = "main.stdio.rs"]
mod stdio;
#[path = "main.supervisor.rs"]
mod supervisor_mode;
mod terminal_hooks;

#[cfg(not(windows))]
use bigbud_remote_agent::supervisor::run_proxy;
use std::io;

use anyhow::{Context, Result};
use bigbud_protocol::{PROTOCOL_MAJOR, PROTOCOL_MINOR};
use bigbud_remote_agent::{
    AgentSession, identity,
    state::{AgentState, supervisor_socket_path},
    supervisor::{SupervisorPreparation, prepare_supervisor, request_restart, request_shutdown},
};

fn state_root() -> Option<std::path::PathBuf> {
    std::env::var_os("BIGBUD_AGENT_STATE_DIR")
        .map(std::path::PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .map(|home| std::path::PathBuf::from(home).join(".bigbud/agent/state"))
        })
}

/// Paste staging lives beside the state folder (`~/.bigbud/agent/paste`). Without it the agent
/// still does not advertise `terminal.paste-staging`.
fn enable_paste_staging(session: &mut AgentSession, state_root: &std::path::Path) {
    let Some(root) = state_root.parent().map(|parent| parent.join("paste")) else {
        return;
    };
    if let Err(error) = session.enable_paste_staging(&root) {
        eprintln!("bigbud remote agent paste staging unavailable: {error}");
    }
}

fn sweep_terminal_transfer_stages() {
    #[cfg(unix)]
    let _removed = bigbud_remote_agent::transfer::TransferStage::sweep_terminal_all(
        bigbud_remote_agent::transfer::TRANSFER_STAGE_RETENTION_SECS,
        &[],
    );
}

fn create_session() -> Result<AgentSession> {
    let state_root = state_root();
    match state_root {
        Some(root) => {
            let state = AgentState::open(&root)
                .with_context(|| format!("failed to open agent state at {}", root.display()))?;
            let mut session = AgentSession::with_epoch_and_journal(
                state.epoch().to_owned(),
                state.operation_journal_path(),
            )
            .context("failed to restore the agent session journal")?;
            enable_paste_staging(&mut session, &root);
            sweep_terminal_transfer_stages();
            Ok(session)
        }
        None => {
            let session =
                AgentSession::new().context("failed to create an ephemeral agent session")?;
            sweep_terminal_transfer_stages();
            Ok(session)
        }
    }
}

fn run_check(capabilities: bool) {
    println!(
        "bigbud-remote-agent\t{}\t{}\t{}\t{}\t{}\t{}{}",
        identity::build_version(),
        PROTOCOL_MAJOR,
        PROTOCOL_MINOR,
        identity::build_digest(),
        std::env::consts::OS,
        std::env::consts::ARCH,
        if capabilities {
            if cfg!(windows) {
                "\tinspect-local=1\tlocal-control-pipe=1"
            } else if cfg!(target_os = "linux") {
                "\tinspect-local=1\tbackend-service=2\tbackend-service-graph=1\tterminal-helper=1"
            } else {
                "\tinspect-local=1"
            }
        } else {
            ""
        },
    );
}

fn main() -> Result<()> {
    #[cfg(unix)]
    bigbud_remote_agent::transfer::initialize_receiver_umask();
    match std::env::args().nth(1).as_deref() {
        Some(mode @ ("--terminal-server" | "--terminal-proxy")) => {
            anyhow::ensure!(
                std::env::args_os().len() == 2,
                "unexpected terminal helper arguments"
            );
            #[cfg(unix)]
            if mode == "--terminal-server" {
                bigbud_remote_agent::state::run_terminal_server()
            } else {
                bigbud_remote_agent::state::run_terminal_proxy()
            }
            #[cfg(not(unix))]
            anyhow::bail!("{mode} requires a Unix terminal host")
        }
        Some("--terminal-launch-claude") => Ok(terminal_hooks::launch::run("claude")?),
        Some("--terminal-launch-codex") => Ok(terminal_hooks::launch::run("codex")?),
        Some("--terminal-launch-copilot") => Ok(terminal_hooks::launch::run("copilot")?),
        Some("--terminal-launch-pi") => Ok(terminal_hooks::launch::run("pi")?),
        Some("--terminal-launch-omp") => Ok(terminal_hooks::launch::run("ohMyPi")?),
        Some("--terminal-hook-omp") => Ok(bigbud_remote_agent::terminal_hook_owner::run_callback(
            bigbud_remote_agent::terminal_hook_owner::CallbackSource::OmpExtension,
        )?),
        Some("--terminal-launch-opencode") => Ok(terminal_hooks::launch::run("opencode")?),
        Some("--terminal-hook-opencode") => {
            Ok(bigbud_remote_agent::terminal_hook_owner::run_callback(
                bigbud_remote_agent::terminal_hook_owner::CallbackSource::OpencodePlugin,
            )?)
        }
        Some("--terminal-hook-copilot") => {
            let event = std::env::args().nth(2).unwrap_or_default();
            Ok(bigbud_remote_agent::terminal_hook_owner::run_callback(
                bigbud_remote_agent::terminal_hook_owner::CallbackSource::CopilotHook(event),
            )?)
        }
        #[cfg(unix)]
        Some("--terminal-hook-relay") => Ok(bigbud_remote_agent::terminal_hook_relay::serve(
            io::stdin().lock(),
            Box::new(io::stdout()),
        )?),
        Some("--terminal-hook-install") => {
            let mut args = std::env::args().skip(2);
            let provider = args.next().unwrap_or_default();
            let action = args.next().unwrap_or_default();
            let report = bigbud_remote_agent::terminal_hook_install::run(&provider, &action)?;
            println!("{report}");
            Ok(())
        }
        Some("--terminal-hook-claude") => {
            Ok(bigbud_remote_agent::terminal_hook_owner::run_claude_callback()?)
        }
        Some("--terminal-hook-codex") => {
            Ok(bigbud_remote_agent::terminal_hook_owner::run_callback(
                bigbud_remote_agent::terminal_hook_owner::CallbackSource::CodexHook,
            )?)
        }
        Some("--terminal-hook-codex-notify") => {
            // Codex appends the notification JSON as the last argument.
            let argument = std::env::args_os().nth(2).unwrap_or_default();
            Ok(bigbud_remote_agent::terminal_hook_owner::run_callback(
                bigbud_remote_agent::terminal_hook_owner::CallbackSource::CodexNotify(argument),
            )?)
        }
        Some("--terminal-hook-control") => {
            let socket = std::env::args_os()
                .nth(2)
                .context("terminal hook socket required")?;
            terminal_hooks::control::run(
                std::path::Path::new(&socket),
                io::stdin().lock(),
                io::stdout().lock(),
            )
            .context("private terminal hook control failed")
        }
        #[cfg(unix)]
        Some("--service-lease-monitor") => bigbud_remote_agent::service_lease::run_monitor()
            .context("private service lease monitor failed"),
        #[cfg(unix)]
        Some("--backend-service-command-monitor") => {
            bigbud_remote_agent::backend_service::run_command_monitor(std::env::args_os().skip(2))
                .context("bounded command monitor failed")
        }
        Some("--backend-service") => bigbud_remote_agent::backend_service::run_cli_with_supervisor(
            std::env::args().skip(2),
            |root, managed| {
                supervisor_mode::run(root, Some(managed))
                    .map_err(|_| bigbud_remote_agent::backend_service::ServiceError::Supervisor)
            },
        )
        .context("account-service operation failed"),
        Some("--check") => {
            run_check(std::env::args().nth(2).as_deref() == Some("--capabilities"));
            Ok(())
        }
        #[cfg(windows)]
        Some("--launch-desktop-host") => {
            anyhow::ensure!(
                std::env::args_os().len() == 2,
                "unexpected launch arguments"
            );
            let root = state_root().context("missing terminal generation")?;
            let pid = bigbud_remote_agent::state::launch_desktop_host(&root)?;
            println!("{pid}");
            Ok(())
        }
        Some("--supervisor") => {
            let flags = supervisor_mode::flags(std::env::args().skip(2))?;
            let root = state_root().context("HOME is required for supervisor mode")?;
            supervisor_mode::run_with(root, None, flags)
        }
        #[cfg(unix)]
        Some("--check-upgrade") => supervisor_mode::check_upgrade(std::env::args_os().skip(2)),
        #[cfg(unix)]
        Some("--upgrade-supervisor") => {
            let root = state_root().context("HOME is required for a supervisor upgrade")?;
            supervisor_mode::upgrade(&root, std::env::args().skip(2))
        }
        Some("--prepare-supervisor") => {
            let root = state_root().context("HOME is required to prepare the supervisor")?;
            match prepare_supervisor(&supervisor_socket_path(root))
                .context("failed to prepare the remote agent supervisor")?
            {
                SupervisorPreparation::Ready => Ok(()),
                SupervisorPreparation::StartRequired => std::process::exit(10),
                SupervisorPreparation::BlockedActiveWork => {
                    eprintln!(
                        "remote agent upgrade is blocked by active terminals or process operations; close them and retry"
                    );
                    std::process::exit(11)
                }
            }
        }
        Some("--shutdown-supervisor") => {
            let root = state_root().context("HOME is required for supervisor shutdown")?;
            if request_shutdown(&supervisor_socket_path(root))
                .context("failed to request managed supervisor shutdown")?
            {
                println!("shutdown-accepted");
                Ok(())
            } else {
                anyhow::bail!("managed supervisor refused shutdown")
            }
        }
        Some("--restart-supervisor") => {
            let root = state_root().context("HOME is required for supervisor restart")?;
            if request_restart(&supervisor_socket_path(root))
                .context("failed to request managed supervisor restart")?
            {
                println!("restart-accepted");
                Ok(())
            } else {
                anyhow::bail!("managed supervisor refused restart")
            }
        }
        Some("--proxy") => {
            let root = state_root().context("HOME is required for proxy mode")?;
            #[cfg(windows)]
            return bigbud_remote_agent::state::run_desktop_proxy(&root);
            #[cfg(not(windows))]
            run_proxy(
                io::stdin(),
                io::stdout().lock(),
                &supervisor_socket_path(root),
            )
            .context("remote agent proxy failed")
        }
        Some("--scoped-workspace") => {
            if std::env::args_os().len() != 2 {
                anyhow::bail!("unexpected scoped workspace arguments");
            }
            #[cfg(any(
                target_os = "linux",
                all(target_os = "macos", target_arch = "aarch64"),
                windows
            ))]
            return bigbud_remote_agent::run_scoped_workspace_stdio()
                .context("scoped workspace unavailable");
            #[cfg(not(any(
                target_os = "linux",
                all(target_os = "macos", target_arch = "aarch64"),
                windows
            )))]
            anyhow::bail!("scoped workspace stdio is unsupported on this platform")
        }
        Some("--ephemeral") => {
            let mut session =
                AgentSession::new().context("failed to create the ephemeral agent session")?;
            #[cfg(any(target_os = "linux", target_os = "macos", windows))]
            session.enable_scoped_publication_receipts();
            sweep_terminal_transfer_stages();
            if std::env::args().nth(2).as_deref() == Some("--os-index") {
                session.enable_os_index();
            }
            stdio::run_stdio(session).context("remote agent stdio mode failed")
        }
        Some("--resource-cleanup") => bigbud_remote_agent::resource_cleanup::run_stdio()
            .context("resource cleanup stdio mode failed"),
        Some("--local-control-server") => {
            bigbud_remote_agent::local_control::run_server().context("local pipe server failed")
        }
        Some("--local-control-client") => {
            bigbud_remote_agent::local_control::run_client().context("local pipe client failed")
        }
        Some("--inspect-local") => {
            bigbud_remote_agent::inspect_local::run_stdio().context("local inspection mode failed")
        }
        _ => stdio::run_stdio(create_session()?).context("remote agent stdio mode failed"),
    }
}
