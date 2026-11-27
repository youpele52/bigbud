use super::{DEADLINE, ErrorCode, Instant, Transport, workspace};
use crate::owner_terminal::{
    DEV_PROMPT, DEV_TERM, FIXTURE_COMMAND, TerminalLease, TerminalMode, login_command_witness,
};

const ENTER_WORKSPACE: &str =
    "[ -d \"$target\" ] && cd -P \"$target\" && [ \"$PWD\" = \"$target\" ] || exit 3";

/// The target's own login shell (or a U16 shell from its `/etc/shells`),
/// entered at the request's remote cwd. The wrapper is POSIX so a non-POSIX
/// login shell still starts; the owner never names a fixture shell or command,
/// and the witness carries the exec'd shell's own PID.
fn login_command(cwd: &str, shell: Option<&str>) -> String {
    let script = format!(
        "CDPATH=\n\
         case \"$1\" in /*) ;; *) exit 3 ;; esac\n\
         cd \"$1\" || exit 3\n\
         {}",
        login_command_witness()
    );
    format!(
        "/bin/sh -c {} sh {} {}",
        workspace::quote(&script),
        workspace::quote(cwd),
        workspace::quote(shell.unwrap_or_default())
    )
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
        input: crate::v1::ProofTerminalCwd,
    ) -> Result<crate::v1::ProofTerminalCwd, ErrorCode> {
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
        own_connection: bool,
    ) -> Result<(TerminalLease, bool), ErrorCode> {
        super::posix_master::validate_production_image(self)?;
        let remote = login_command(cwd, shell);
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
