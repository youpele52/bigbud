use super::{DEADLINE, ErrorCode, Instant, Transport, workspace};
use crate::owner_terminal::{
    DEV_PROMPT, DEV_TERM, FIXTURE_COMMAND, TerminalLease, TerminalMode, login_command_witness,
};

const ENTER_WORKSPACE: &str =
    "[ -d \"$target\" ] && cd -P \"$target\" && [ \"$PWD\" = \"$target\" ] || exit 3";

/// The target's own login shell (or a U16 shell from its `/etc/shells`),
/// entered at the request's remote cwd. The wrapper is POSIX so a non-POSIX
/// login shell still starts; the owner never names a fixture shell or command,
/// and the witness carries the exec'd shell's own PID. With a terminal hook env
/// file, the wrapper gains `$3` and sources it only when it is a regular file
/// owned by and readable to the user; it holds no credential. Without one, the
/// command is byte-for-byte the plain login command.
fn login_command(cwd: &str, shell: Option<&str>, hook_env_file: Option<&str>) -> String {
    const HOOK_ENV: &str =
        "if [ -f \"$3\" ] && [ -O \"$3\" ] && [ -r \"$3\" ]; then . \"$3\"; fi\n";
    let script = format!(
        "CDPATH=\n\
         case \"$1\" in /*) ;; *) exit 3 ;; esac\n\
         cd \"$1\" || exit 3\n\
         {}{}",
        if hook_env_file.is_some() {
            HOOK_ENV
        } else {
            ""
        },
        login_command_witness()
    );
    let mut command = format!(
        "/bin/sh -c {} sh {} {}",
        workspace::quote(&script),
        workspace::quote(cwd),
        workspace::quote(shell.unwrap_or_default())
    );
    if let Some(file) = hook_env_file {
        command.push(' ');
        command.push_str(&workspace::quote(file));
    }
    command
}

fn dev_shell() -> String {
    // Do not inherit SSH-provided environment or load login/ENV startup files.
    // The prompt is emitted only after the fixed interactive shell starts.
    format!(
        "[ -t 0 ] && [ -t 1 ] && [ -t 2 ] || exit 1\n\
         exec /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin LC_ALL=C \
         TERM={DEV_TERM} INPUTRC=/dev/null PS1='{DEV_PROMPT}' /bin/sh -i"
    )
}

impl Transport {
    pub(in super::super) fn probe_terminal_cwd(
        &self,
        input: crate::v1::TerminalCwd,
    ) -> Result<crate::v1::TerminalCwd, ErrorCode> {
        workspace::cwd::probe(self, input)
    }

    pub(in super::super) fn has_workspace_root(&self) -> bool {
        self.config.workspace_root.is_some()
    }

    pub(in super::super) fn matches_workspace_root(&self, cwd: &str) -> bool {
        self.workspace_root() == Some(cwd)
    }

    fn workspace_root(&self) -> Option<&str> {
        self.config
            .workspace_root
            .as_deref()
            .and_then(workspace::configured_root)
    }

    pub(in super::super) fn open_prepared_terminal(
        &self,
        cwd: &str,
        cols: u16,
        rows: u16,
    ) -> Result<TerminalLease, ErrorCode> {
        let root = self
            .workspace_root()
            .filter(|root| *root == cwd)
            .ok_or(ErrorCode::WorkspacePathDenied)?;
        let (mode, script) = if self.config.dev_interactive_terminal {
            (
                TerminalMode::DevInteractive,
                format!("{ENTER_WORKSPACE}\n{}", dev_shell()),
            )
        } else {
            (
                TerminalMode::Proof,
                format!("{ENTER_WORKSPACE}\n{FIXTURE_COMMAND}"),
            )
        };
        let remote = workspace::workspace_command(&script, root, "");
        self.launch_terminal(&remote, (cols, rows), mode)
    }

    pub(in super::super) fn open_proof_terminal(&self) -> Result<TerminalLease, ErrorCode> {
        self.launch_terminal(FIXTURE_COMMAND, (80, 24), TerminalMode::Proof)
    }

    /// Every session of this target must ride one authenticated master: a
    /// credential target (no second sign-in) or a jump route (its last leg).
    pub(in super::super) fn terminal_shares_master(&self) -> bool {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if self.has_jump_route() {
            return true;
        }
        self.credential != super::credential::CredentialMode::None
    }

    /// Open the target's login shell in an interactive PTY at `cwd`. The
    /// reservation already fixed the cwd and dimensions at the owner boundary.
    /// `own_connection` asks a key target's terminal to dial for itself rather
    /// than ride the master; a shared-master target ignores it. Returns the
    /// lease and whether its session rides the master.
    pub(in super::super) fn open_login_terminal(
        &self,
        cwd: &str,
        size: (u16, u16),
        shell: Option<&str>,
        hook_env_file: Option<&str>,
        own_connection: bool,
    ) -> Result<(TerminalLease, bool), ErrorCode> {
        super::posix_master::validate_production_image(self)?;
        let remote = login_command(cwd, shell, hook_env_file);
        self.revalidate_policy()?;
        let (pinned, on_master) = if own_connection && !self.terminal_shares_master() {
            // The same pinned, strictly checked command a master uses for itself.
            (self.pinned_master_ssh("-tt")?, false)
        } else {
            let pinned = self.pinned_ssh("-tt")?;
            let on_master = pinned.rides_master();
            (pinned, on_master)
        };
        self.launch_pinned(pinned, &remote, size, TerminalMode::LoginShell)
            .map(|lease| (lease, on_master))
    }

    fn launch_terminal(
        &self,
        command: &str,
        size: (u16, u16),
        mode: TerminalMode,
    ) -> Result<TerminalLease, ErrorCode> {
        self.revalidate_policy()?;
        let pinned = self.pinned_ssh("-tt")?;
        self.launch_pinned(pinned, command, size, mode)
    }

    fn launch_pinned(
        &self,
        mut pinned: super::PinnedSsh,
        command: &str,
        size: (u16, u16),
        mode: TerminalMode,
    ) -> Result<TerminalLease, ErrorCode> {
        let deadline = Instant::now() + DEADLINE;
        pinned
            .command
            .args(["-o", "EscapeChar=none", "--", &self.host, command]);
        TerminalLease::launch_sized(pinned, deadline, size, mode)
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::login_command;
    use std::os::unix::fs::PermissionsExt;

    /// Runs the real wrapper with a stub login shell that prints one variable.
    fn run(env_file: Option<&str>, dir: &std::path::Path) -> std::io::Result<String> {
        let shell = dir.join("shell");
        std::fs::write(
            &shell,
            "#!/bin/sh\nprintf '%s' \"${BB_HOOK_PROBE-unset}\"\n",
        )?;
        std::fs::set_permissions(&shell, std::fs::Permissions::from_mode(0o700))?;
        let cwd = dir.to_str().ok_or(std::io::ErrorKind::InvalidInput)?;
        let output = std::process::Command::new("/bin/sh")
            .args(["-c", &login_command(cwd, None, env_file)])
            .env("SHELL", &shell)
            .env_remove("BB_HOOK_PROBE")
            .output()?;
        let text = String::from_utf8_lossy(&output.stdout);
        Ok(text.lines().last().unwrap_or_default().to_owned())
    }

    #[test]
    fn sources_only_an_owned_readable_hook_env_file() -> std::io::Result<()> {
        let dir = std::env::temp_dir().join(format!("bbsshenv-{}", std::process::id()));
        std::fs::create_dir_all(&dir)?;
        let file = dir.join("p.env");
        std::fs::write(&file, "export BB_HOOK_PROBE='on'\n")?;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600))?;
        let path = file
            .to_str()
            .ok_or(std::io::ErrorKind::InvalidInput)?
            .to_owned();
        let sourced = run(Some(&path), &dir)?;
        let absent = run(None, &dir)?;
        let missing = run(Some(&format!("{path}.gone")), &dir)?;
        // Without hooks the command carries no trace of the env file logic.
        let plain = login_command("/srv/work", None, None);
        if plain.contains("$3") || !plain.ends_with(" '/srv/work' ''") {
            return Err(std::io::Error::other(plain));
        }
        std::fs::remove_dir_all(&dir)?;
        if sourced != "on" || absent != "unset" || missing != "unset" {
            return Err(std::io::Error::other(format!(
                "{sourced:?} {absent:?} {missing:?}"
            )));
        }
        Ok(())
    }
}
