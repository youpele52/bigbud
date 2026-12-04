#[cfg(any(test, target_os = "linux"))]
use super::password;
use super::{ErrorCode, PinnedSsh, SSH, Stamp, Transport, paths};
use std::{
    path::Path,
    process::{Command, Stdio},
};

#[cfg(test)]
pub(super) fn validate_fixture(transport: &Transport) -> Result<Stamp, ErrorCode> {
    validate_fixture_for_auth(transport, false)
}

pub(super) fn validate_fixture_for_auth(
    transport: &Transport,
    password: bool,
) -> Result<Stamp, ErrorCode> {
    if !transport.config.host.is_loopback()
        || transport.config.ssh != Path::new(SSH)
        || transport.proof_agent.is_some()
    {
        return Err(ErrorCode::ConfigUnsupported);
    }
    transport.revalidate_policy()?;
    transport.identities.apply_to(&mut Command::new(SSH))?;
    if password {
        #[cfg(any(test, target_os = "linux"))]
        password::validate_target(transport)?;
        #[cfg(target_os = "linux")]
        return paths::bound_executable(Path::new(SSH));
        #[cfg(all(not(test), not(target_os = "linux")))]
        return Err(ErrorCode::ConfigUnsupported);
    }
    #[cfg(target_os = "linux")]
    if transport.images.require_mounted_linux_fixture().is_ok() {
        return paths::bound_executable(Path::new(SSH));
    }
    paths::executable(Path::new(SSH))
}

/// Production master/PTY image admission. Same fences as the fixture minus the
/// loopback requirement: only the bound system image, the target's own policy
/// and identity files, no ambient SSH configuration, and only the agent the
/// target's own config names (U28).
pub(super) fn validate_production(transport: &Transport) -> Result<Stamp, ErrorCode> {
    if transport.config.ssh != Path::new(SSH) || transport.agent_refused() {
        return Err(ErrorCode::ConfigUnsupported);
    }
    transport.revalidate_policy()?;
    transport.identities.apply_to(&mut Command::new(SSH))?;
    // Revalidate the image binding this owner reported at startup.
    transport.images.ssh()?;
    paths::executable(Path::new(SSH))
}

#[cfg(test)]
pub(super) fn master_command(
    pinned: &PinnedSsh,
    socket: &Path,
    host: &str,
    auth_options: &[&str],
) -> Command {
    master_command_for_link(
        pinned,
        socket,
        host,
        auth_options,
        false,
        &KEY_MASTER_KEEPALIVE,
    )
}

/// Keepalive of a credential master: 3 unanswered probes 5 s apart. Losing it means
/// signing in again, so it tolerates a longer stall.
pub(super) const MASTER_KEEPALIVE: [&str; 2] = ["ServerAliveInterval=5", "ServerAliveCountMax=3"];
/// Keepalive of a key master: 2 unanswered probes 3 s apart. It reconnects without the
/// user, and a dead master found fast ends every request hung on it (and so stalls on
/// the shared owner pipe) sooner.
pub(super) const KEY_MASTER_KEEPALIVE: [&str; 2] =
    ["ServerAliveInterval=3", "ServerAliveCountMax=2"];

/// A master's TCP connect (and banner) bound. Shorter than its 10 s ready bound
/// (`READY_LIMIT`), so a host that drops packets (one behind a VPN, say) fails with OpenSSH's
/// own `Operation timed out` while the start is still observed, and is reported as unreachable
/// instead of an unexplained loss. Matches the jump probes' bound; a slow but reachable host
/// still has the whole bound to answer.
pub(super) const MASTER_CONNECT_TIMEOUT: &str = "ConnectTimeout=8";

pub(super) fn master_command_for_link(
    pinned: &PinnedSsh,
    socket: &Path,
    host: &str,
    auth_options: &[&str],
    forwarded: bool,
    keepalive: &[&str],
) -> Command {
    // First-set-wins: add the master's overrides before the pinned defaults.
    // No -f, no persist and no remote command.
    let mut control_path = std::ffi::OsString::from("ControlPath=");
    control_path.push(socket);
    let mut command = Command::new(SSH);
    command
        .args(["-N", "-o", "ControlMaster=yes", "-o"])
        .arg(control_path);
    if forwarded {
        // The exact special value "-" is OpenSSH's native stdin/stdout
        // transport. No proxy command interpreter or shell is invoked.
        command.args(["-o", "ProxyCommand=-"]);
    }
    // Mux clients never send keepalives of their own: the master's are the only
    // liveness check for every session riding it. A silently lost master exits
    // after its keepalive bound and every multiplexed client gets EOF.
    command.args(keepalive.iter().flat_map(|option| ["-o", *option]));
    command.args(["-o", MASTER_CONNECT_TIMEOUT]);
    for option in auth_options {
        command.args(["-o", option]);
    }
    command
        .args(pinned.command.get_args())
        .args(["--", host])
        .env_clear()
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}
