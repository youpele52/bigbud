//! Fixed Debian guest recipe. The owner and sshd need not share a mount namespace.

use super::{MAX_BINARY_BYTES, valid_sha256};
use std::io;
use std::path::Path;

const MAX_PATH_BYTES: usize = 4095;
// Linux sockaddr_un.sun_path includes the terminating NUL.
const MAX_STATE_BYTES: usize = 107 - "/supervisor.sock".len();

// Trust root and the SSH account, not other users. A root-owned sticky
// directory (e.g. /tmp) is safe only because each child is checked as well.
// Execute the same opened inode that was hashed, not a second pathname lookup.
// This is not a security boundary against the remote account itself or root.
const SCRIPT: &str = concat!(
    r#"verify_route() {
    [[ ! -L $socket && -S $socket ]] || return 1
    meta=$(/usr/bin/stat -c '%u:%a' -- "$socket") || return 1
    [[ $meta == "$EUID:700" ]] || return 1
}
"#,
    include_str!("installed/validate.sh"),
    r#"BIGBUD_AGENT_STATE_DIR=$state exec "$fd" --proxy
"#
);

// Only the approved managed registry under the authenticated account's home.
// This route does not use (or start) the supervisor or inherit its state directory.
const SCOPED_SCRIPT: &str = concat!(
    r#"verify_route() {
    local home control registry meta digest
    home=$(/usr/bin/readlink -f -- "$account_home") || return 1
    control=$home/.bigbud/agent/control-v1
    [[ ${state%/runtimes/*} == "$home/.bigbud/agent" ]] || return 1
    private_dir "$control" || return 1
    registry=$control/registry.json
    [[ ! -L $registry && -f $registry ]] || return 1
    exec 8<"$registry" || return 1
    meta=$(/usr/bin/stat -Lc '%u:%a:%h:%s' -- /proc/self/fd/8) || return 1
    [[ $meta == "$EUID:600:1:"* ]] || return 1
    (( ${meta##*:} > 0 && ${meta##*:} <= 1048576 )) || return 1
    digest=$(/usr/bin/head -c 1048577 <&8 | /usr/bin/sha256sum) || return 1
    exec 8<&-
    [[ ${digest%% *} == "$approved_registry" ]] || return 1
    receipt_dir=$control
}
approved_registry=$5 account_home=$6
"#,
    include_str!("installed/validate.sh"),
    r#"BIGBUD_SCOPED_PUBLICATION_DIR=$receipt_dir exec "$fd" --scoped-workspace
"#
);

#[derive(Debug)]
pub(super) struct Recipe(String);

impl Recipe {
    pub(super) fn new(binary: &Path, sha256: &str, state: &Path) -> io::Result<Self> {
        let binary = exact_path(binary, MAX_PATH_BYTES)?;
        let state = exact_path(state, MAX_STATE_BYTES)?;
        if !valid_sha256(sha256) {
            return Err(invalid_binding());
        }
        Ok(Self(format!(
            "exec /usr/bin/env -i LC_ALL=C /bin/bash -o pipefail -c {} bigbud-agent-proxy {} {} {} {}",
            quote(SCRIPT),
            quote(binary),
            quote(sha256),
            quote(state),
            MAX_BINARY_BYTES,
        )))
    }

    pub(super) fn scoped(runtime: &crate::v1::AgentRuntime, registry: &str) -> io::Result<Self> {
        let binary = exact_path(Path::new(&runtime.binary_path), MAX_PATH_BYTES)?;
        let state = exact_path(Path::new(&runtime.state_path), MAX_STATE_BYTES)?;
        let root = state
            .strip_suffix(&format!("/runtimes/{}", runtime.generation))
            .ok_or_else(invalid_binding)?;
        if runtime.origin != crate::v1::AgentRuntimeOrigin::Managed as i32
            || !valid_sha256(registry)
            || !valid_sha256(&runtime.sha256)
            || !root.ends_with("/.bigbud/agent")
            || binary
                != format!(
                    "{root}/bin/{}/{}/bigbud-remote-agent",
                    runtime.version, runtime.sha256
                )
            || runtime.socket_path != format!("{state}/supervisor.sock")
            || runtime.log_path != format!("{state}/supervisor.log")
        {
            return Err(invalid_binding());
        }
        Ok(Self(format!(
            r#"exec /usr/bin/env -i LC_ALL=C /bin/bash -o pipefail -c {} bigbud-scoped-workspace {} {} {} {} {} "${{HOME:?}}""#,
            quote(SCOPED_SCRIPT),
            quote(binary),
            quote(&runtime.sha256),
            quote(state),
            MAX_BINARY_BYTES,
            quote(registry),
        )))
    }

    pub(super) fn command(&self) -> &str {
        &self.0
    }
}

fn invalid_binding() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidInput,
        "invalid installed agent binding",
    )
}

fn exact_path(path: &Path, max_bytes: usize) -> io::Result<&str> {
    let path = path.to_str().ok_or_else(invalid_binding)?;
    let rest = path.strip_prefix('/').ok_or_else(invalid_binding)?;
    if path.len() > max_bytes
        || path.chars().any(char::is_control)
        || rest.split('/').any(|part| matches!(part, "" | "." | ".."))
    {
        return Err(invalid_binding());
    }
    Ok(path)
}

fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

#[cfg(test)]
#[path = "installed/tests.rs"]
mod tests;
