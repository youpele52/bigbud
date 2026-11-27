//! Opt-in local authentication for the Unix loopback proof, not agent forwarding.

use super::{ErrorCode, ResolvedConfig, Transport, identity};
use crate::config::IdentityAgent;
use std::fs::{self, Metadata};
use std::os::unix::{
    fs::{FileTypeExt, MetadataExt},
    net::SocketAddr,
};
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(test)]
#[path = "agent_identity_tests.rs"]
mod tests;

const UNSUPPORTED: ErrorCode = ErrorCode::ConfigUnsupported;

pub(super) struct ProofAgent {
    path: PathBuf,
    stamp: PathStamp,
    /// U33: a configured path that is the account's own symlink to the
    /// socket (1Password's documented `~/.1password/agent.sock`); `path` is
    /// then the socket it named at bind time.
    link: Option<link::LinkStamp>,
}

#[path = "agent_identity.link.rs"]
mod link;

impl Transport {
    /// A trusted startup hint may fill an absent setting, but must never
    /// override a disabled setting or replace the explicitly selected socket.
    pub(in super::super) fn bind_proof_agent(&mut self, path: &Path) -> Result<(), ErrorCode> {
        match self.policy.as_ref().map(|policy| &policy.identity_agent) {
            Some(IdentityAgent::Disabled) => Ok(()),
            Some(IdentityAgent::Socket(configured)) => {
                if configured.as_os_str() != path.as_os_str() {
                    return Err(UNSUPPORTED);
                }
                self.revalidate_proof_agent()
            }
            Some(IdentityAgent::Absent) | None if self.proof_agent.is_none() => {
                self.proof_agent = Some(ProofAgent::bind(path)?);
                Ok(())
            }
            Some(IdentityAgent::Absent) | None => Err(UNSUPPORTED),
        }
    }

    /// U28: like OpenSSH, `ForwardAgent yes` without an `IdentityAgent` uses
    /// the launcher's agent socket. Only such a host binds it; an unusable
    /// socket leaves nothing to forward instead of failing the target.
    /// U33: an agent-only key target without an `IdentityAgent` uses that same
    /// socket for authentication, as plain `ssh` uses `SSH_AUTH_SOCK`.
    pub(in super::super) fn bind_forward_agent(&mut self, path: &Path) {
        let agent_only = self.agent_only();
        let wanted = self.policy.as_ref().is_some_and(|policy| {
            (policy.forward_agent || agent_only) && policy.identity_agent == IdentityAgent::Absent
        });
        if wanted && self.proof_agent.is_none() {
            self.proof_agent = ProofAgent::bind(path).ok();
        }
    }

    pub(super) fn revalidate_proof_agent(&self) -> Result<(), ErrorCode> {
        if let Some(agent) = &self.proof_agent
            && (PathStamp::read(&agent.path)? != agent.stamp
                || agent
                    .link
                    .as_ref()
                    .is_some_and(|link| !link.unchanged(&agent.path)))
        {
            return Err(UNSUPPORTED);
        }
        Ok(())
    }

    /// U28: an agent bound for a production target comes from the user's own
    /// `IdentityAgent` or `ForwardAgent` config and is admitted like plain `ssh`;
    /// fixture lanes keep refusing any agent.
    pub(super) fn agent_refused(&self) -> bool {
        self.proof_agent.is_some() && !self.facts.production()
    }

    /// U28: `ForwardAgent=yes` only for a host whose config asks for it and
    /// only when the owner has bound an agent socket for this transport.
    pub(super) fn forward_agent_option(&self) -> &'static str {
        let requested = self
            .policy
            .as_ref()
            .is_some_and(|policy| policy.forward_agent);
        if requested && self.proof_agent.is_some() {
            "ForwardAgent=yes"
        } else {
            "ForwardAgent=no"
        }
    }

    /// U33: a production key target that names no key file at all; its key
    /// lives only in the agent.
    pub(super) fn agent_only(&self) -> bool {
        self.facts.production()
            && self.credential == super::credential::CredentialMode::None
            && self.identities.first_path().is_none()
    }

    /// U33: with no key file, only the agent's keys can be offered, which
    /// OpenSSH does only without `IdentitiesOnly`. `IdentityFile=none` keeps it
    /// from loading the account's default key files instead. Set first, so
    /// both win over the fixed options.
    pub(super) fn apply_agent_only(&self, ssh: &mut Command) {
        if self.agent_only() && self.proof_agent.is_some() {
            ssh.args(["-o", "IdentitiesOnly=no", "-o", "IdentityFile=none"]);
        }
    }

    pub(super) fn apply_proof_agent(&self, ssh: &mut Command) -> Result<(), ErrorCode> {
        self.revalidate_proof_agent()?;
        let option = self.proof_agent.as_ref().map_or_else(
            || "IdentityAgent=none".to_owned(),
            |agent| link::option(&agent.path),
        );
        ssh.env_remove("SSH_AUTH_SOCK").arg("-o").arg(option);
        Ok(())
    }
}

impl ProofAgent {
    /// `production`: U33, the user's own `IdentityAgent` symlink is followed
    /// (a fixture or startup hint still names the socket itself).
    pub(super) fn from_policy(
        policy: Option<&ResolvedConfig>,
        production: bool,
    ) -> Result<Option<Self>, ErrorCode> {
        match policy.map(|policy| &policy.identity_agent) {
            Some(IdentityAgent::Socket(path)) if production => Self::bind_linked(path).map(Some),
            Some(IdentityAgent::Socket(path)) => Self::bind(path).map(Some),
            Some(IdentityAgent::Absent | IdentityAgent::Disabled) | None => Ok(None),
        }
    }

    fn bind(path: &Path) -> Result<Self, ErrorCode> {
        Self::bind_with(path, false)
    }

    fn bind_linked(path: &Path) -> Result<Self, ErrorCode> {
        Self::bind_with(path, true)
    }

    fn bind_with(path: &Path, follow_link: bool) -> Result<Self, ErrorCode> {
        let bytes = path.as_os_str().as_encoded_bytes();
        let relative = bytes.strip_prefix(b"/").ok_or(UNSUPPORTED)?;
        if !identity::literal_path(path)
            || relative
                .split(|&byte| byte == b'/')
                .any(|part| part.is_empty() || matches!(part, b"." | b".."))
        {
            return Err(UNSUPPORTED);
        }
        let (socket, link) = if follow_link {
            link::follow(path)?
        } else {
            (path.to_owned(), None)
        };
        // Reject paths that cannot be Unix socket addresses on this platform.
        SocketAddr::from_pathname(&socket).map_err(|_| UNSUPPORTED)?;
        let stamp = PathStamp::read(&socket)?;
        Ok(Self {
            path: socket,
            stamp,
            link,
        })
    }
}

#[derive(PartialEq, Eq)]
struct PathStamp {
    parents: Vec<NodeStamp>,
    socket: NodeStamp,
    changed: (i64, i64),
}

impl PathStamp {
    pub(super) fn read(path: &Path) -> Result<Self, ErrorCode> {
        // SAFETY: geteuid takes no arguments and observes only the current process.
        let uid = unsafe { libc::geteuid() };
        let parent = path.parent().ok_or(UNSUPPORTED)?;
        let ancestors: Vec<_> = parent.ancestors().collect();
        let mut parents = Vec::with_capacity(ancestors.len());
        // Check from the root so a substituted symlink is rejected, not followed.
        // The owner and root are trusted; no other user may replace a component.
        for dir in ancestors.into_iter().rev() {
            let meta = fs::symlink_metadata(dir).map_err(|_| UNSUPPORTED)?;
            let root_sticky = meta.uid() == 0 && meta.mode() & 0o1000 != 0;
            if !meta.is_dir()
                || if dir == parent {
                    meta.uid() != uid || meta.mode() & 0o7777 != 0o700
                } else {
                    (meta.uid() != 0 && meta.uid() != uid)
                        || (meta.mode() & 0o022 != 0 && !root_sticky)
                }
            {
                return Err(UNSUPPORTED);
            }
            parents.push(NodeStamp::of(&meta));
        }
        let meta = fs::symlink_metadata(path).map_err(|_| UNSUPPORTED)?;
        if !meta.file_type().is_socket()
            || meta.uid() != uid
            || meta.mode() & 0o7777 != 0o600
            || meta.nlink() != 1
        {
            return Err(UNSUPPORTED);
        }
        Ok(Self {
            parents,
            socket: NodeStamp::of(&meta),
            changed: (meta.ctime(), meta.ctime_nsec()),
        })
    }
}

#[derive(PartialEq, Eq)]
struct NodeStamp {
    file: (u64, u64),
    uid: u32,
    mode: u32,
}

impl NodeStamp {
    fn of(meta: &Metadata) -> Self {
        Self {
            file: (meta.dev(), meta.ino()),
            uid: meta.uid(),
            mode: meta.mode(),
        }
    }
}
