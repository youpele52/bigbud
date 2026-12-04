//! Exec-class owner verbs. The owner selects the remote program, shell and
//! transport; callers can only name an authorized workspace/cwd and the
//! accepted command text. There is no stdin, environment, PTY or SSH option.
//! The production leases (`shell.lease.rs`) are the only consumers.

use super::ErrorCode;
use super::workspace::workspace_command_with_arg;
use std::time::Duration;

const DEFAULT_TIMEOUT_MS: u64 = 30_000;
const MAX_TIMEOUT_MS: u64 = 120_000;
const OUTPUT_LIMIT: usize = 8 * 1024 * 1024;
const ACP_TIMEOUT: Duration = Duration::from_secs(10);
const ACP_OUTPUT_LIMIT: usize = 8 * 1024;
const MAX_COMMAND_BYTES: usize = 64 * 1024;
const MAX_IDENTITY_BYTES: usize = 256;

/// Seconds the remote watchdog allows beyond the owner deadline before it
/// kills the command's process group on its own.
const REMOTE_GRACE_SECS: u64 = 2;

/// The production leases' recipe. The accepted text runs
/// under the shared remote session guard (`session_guard.sh`, also used by
/// the provider leases): its own process group, killed when the SSH session
/// process is gone or the remote deadline (`$4` seconds) passes.
const SHELL_RECIPE: &str = concat!(
    include_str!("session_guard.sh"),
    r#"
[ -d "$target" ] && cd -P "$target" && [ "$PWD" = "$target" ] || exit 3
session_guard "$4" /bin/sh -lc "$3" </dev/null
exit "$?"
"#
);

const ACP_RECIPE: &str = r#"
[ -d "$target" ] && [ -x "$target" ] && cd -P "$target" && [ "$PWD" = "$target" ] || exit 3
exec /bin/pwd
"#;

const PROVIDERS: &[&str] = &[
    "claude",
    "codex",
    "copilot",
    "cursor",
    "devin",
    "opencode",
    "pi",
    "thread-tool",
];

/// The recipe for one accepted command and its owner deadline. The remote
/// watchdog gets the owner deadline plus a grace, in whole seconds.
fn shell_command(root: &str, relative: &str, command: &str, timeout_ms: u32) -> (String, Duration) {
    let millis = bounded_timeout(timeout_ms);
    let remote_secs = millis.div_ceil(1000) + REMOTE_GRACE_SECS;
    let remote = format!(
        "{} {remote_secs}",
        workspace_command_with_arg(SHELL_RECIPE, root, relative, command)
    );
    (remote, Duration::from_millis(millis))
}

fn bounded_timeout(timeout_ms: u32) -> u64 {
    let requested = u64::from(timeout_ms);
    if requested == 0 {
        DEFAULT_TIMEOUT_MS
    } else {
        requested.clamp(1, MAX_TIMEOUT_MS)
    }
}

fn validate_identity(value: &str) -> Result<(), ErrorCode> {
    if value.is_empty() || value.contains('\0') || value.len() > MAX_IDENTITY_BYTES {
        return Err(ErrorCode::InvalidOperands);
    }
    Ok(())
}

fn validate_command(command: &str) -> Result<(), ErrorCode> {
    if command.is_empty() || command.contains('\0') || command.len() > MAX_COMMAND_BYTES {
        return Err(ErrorCode::InvalidOperands);
    }
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[path = "shell.lease.rs"]
mod lease;
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(in super::super) use lease::{ShellLaunch, ShellRun};

#[cfg(test)]
#[path = "shell.tests.rs"]
mod tests;
