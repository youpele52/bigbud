//! U27 step 4 / U32: the approval gate for an "other" `ProxyCommand` and an
//! applicable `Match exec` on a production alias target.
//!
//! Nothing is run until approved once per (target alias, kind, exact command
//! text after `%` expansion, absolute executable path, SHA-256 of that
//! executable). The owner resolves the first word itself on a fixed search
//! list and hashes the file it names; the approved records come from the
//! owner's private store (`owner/proxy_approvals.rs`). A refused evaluation
//! remembers what needs approval (or which directive refused the alias) so
//! `inspect_proxy_command` can present it.

use super::diagnostic::Directive;
use super::{ErrorCode, UNSUPPORTED};
use std::path::PathBuf;
use std::sync::Mutex;

#[path = "proxy_gate.exec.rs"]
mod exec;
#[path = "proxy_gate.executable.rs"]
mod executable;

const MAX_COMMAND: usize = 4096;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProxyKind {
    ProxyCommand,
    MatchExec,
}

impl ProxyKind {
    pub(crate) const fn label(self) -> &'static str {
        match self {
            Self::ProxyCommand => "proxy-command",
            Self::MatchExec => "match-exec",
        }
    }

    pub(crate) fn from_label(label: &str) -> Option<Self> {
        match label {
            "proxy-command" => Some(Self::ProxyCommand),
            "match-exec" => Some(Self::MatchExec),
            _ => None,
        }
    }
}

/// One approval: what was shown and approved, exactly.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ApprovalRecord {
    pub(crate) target: String,
    pub(crate) kind: ProxyKind,
    pub(crate) text: String,
    pub(crate) path: PathBuf,
    pub(crate) digest: [u8; 32],
}

/// An evaluated command: the record it needs and the command line actually
/// run (the resolved absolute executable in place of the first word).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ProxyCandidate {
    pub(crate) record: ApprovalRecord,
    pub(crate) command: String,
}

impl ProxyCandidate {
    /// Re-hash the executable immediately before a launch.
    pub(crate) fn revalidate(&self) -> Result<(), ErrorCode> {
        let (path, digest) = executable::resolve(&self.record.text)?;
        if path != self.record.path || digest != self.record.digest {
            return Err(ErrorCode::ProxyCommandChanged);
        }
        Ok(())
    }
}

/// What an evaluation stopped on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Pending {
    Command {
        candidate: ProxyCandidate,
        changed: bool,
    },
    Refused(&'static str),
}

/// `%` tokens known at this point of the evaluation.
pub(super) struct Expansion<'a> {
    pub(super) host: &'a str,
    pub(super) port: u16,
    pub(super) user: Option<&'a str>,
    pub(super) alias: &'a str,
    pub(super) local_user: Option<&'a str>,
}

#[derive(Debug)]
pub(crate) struct ProxyGate {
    target: String,
    approved: Vec<ApprovalRecord>,
    pending: Mutex<Option<Pending>>,
}

impl ProxyGate {
    /// `approved` may hold every record; only this target's are kept.
    pub(crate) fn new(target: &str, approved: Vec<ApprovalRecord>) -> Self {
        Self {
            target: target.to_owned(),
            approved: approved
                .into_iter()
                .filter(|record| record.target == target)
                .collect(),
            pending: Mutex::new(None),
        }
    }

    /// The first thing an evaluation needed and did not have.
    pub(crate) fn pending(&self) -> Option<Pending> {
        self.pending.lock().ok()?.clone()
    }

    fn remember(&self, pending: Pending) {
        if let Ok(mut slot) = self.pending.lock() {
            slot.get_or_insert(pending);
        }
    }

    /// The approved candidate for `raw` (unexpanded), or a typed refusal that
    /// records what needs approval.
    pub(super) fn admit(
        &self,
        kind: ProxyKind,
        raw: &str,
        expansion: &Expansion<'_>,
    ) -> Result<ProxyCandidate, ErrorCode> {
        let text = expand(raw, kind, expansion)?;
        let (path, digest) = executable::resolve(&text)?;
        let command = executable::substitute(&text, &path)?;
        let record = ApprovalRecord {
            target: self.target.clone(),
            kind,
            text,
            path,
            digest,
        };
        if self.approved.contains(&record) {
            return Ok(ProxyCandidate { record, command });
        }
        let changed = self
            .approved
            .iter()
            .any(|known| known.kind == kind && known.text == record.text);
        self.remember(Pending::Command {
            candidate: ProxyCandidate { record, command },
            changed,
        });
        Err(if changed {
            ErrorCode::ProxyCommandChanged
        } else {
            ErrorCode::ProxyCommandApprovalRequired
        })
    }

    /// An approved `Match exec`: run it and use only its exit status.
    pub(super) fn match_exec(
        &self,
        raw: &str,
        expansion: &Expansion<'_>,
    ) -> Result<bool, ErrorCode> {
        let candidate = self.admit(ProxyKind::MatchExec, raw, expansion)?;
        exec::run(&candidate.command)
    }

    /// U32: a routing or trust directive with no approval form.
    pub(super) fn refuse(&self, directive: Directive) -> Option<ErrorCode> {
        let name = refused_name(directive)?;
        self.remember(Pending::Refused(name));
        Some(ErrorCode::DirectiveRefused)
    }
}

/// The OpenSSH spelling of a directive that changes routing or trust and has
/// no approval form, or `None` when an unsupported value is plain policy.
fn refused_name(directive: Directive) -> Option<&'static str> {
    use Directive::*;
    Some(match directive {
        Match => "Match",
        KnownHostsCommand => "KnownHostsCommand",
        ProxyUseFdpass => "ProxyUseFdpass",
        CanonicalizeHostname => "CanonicalizeHostname",
        PKCS11Provider => "PKCS11Provider",
        SecurityKeyProvider => "SecurityKeyProvider",
        LocalCommand => "LocalCommand",
        PermitLocalCommand => "PermitLocalCommand",
        RemoteCommand => "RemoteCommand",
        VerifyHostKeyDNS => "VerifyHostKeyDNS",
        UpdateHostKeys => "UpdateHostKeys",
        CheckHostIP => "CheckHostIP",
        HostbasedAuthentication => "HostbasedAuthentication",
        GSSAPIKeyExchange => "GSSAPIKeyExchange",
        GSSAPITrustDNS => "GSSAPITrustDNS",
        GSSAPIDelegateCredentials => "GSSAPIDelegateCredentials",
        ControlMaster => "ControlMaster",
        ControlPath => "ControlPath",
        ControlPersist => "ControlPersist",
        _ => return None,
    })
}

/// OpenSSH's `%` tokens for these two directives. `%u` (local user) is
/// admitted for `Match exec` only; any other token is unsupported.
fn expand(raw: &str, kind: ProxyKind, expansion: &Expansion<'_>) -> Result<String, ErrorCode> {
    if raw.is_empty() || raw.len() > MAX_COMMAND || raw.chars().any(char::is_control) {
        return Err(UNSUPPORTED);
    }
    let mut text = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(next) = chars.next() {
        if next != '%' {
            text.push(next);
            continue;
        }
        match chars.next() {
            Some('%') => text.push('%'),
            Some('h') => text.push_str(expansion.host),
            Some('p') => text.push_str(&expansion.port.to_string()),
            Some('n') => text.push_str(expansion.alias),
            Some('r') => text.push_str(expansion.user.ok_or(UNSUPPORTED)?),
            Some('u') if kind == ProxyKind::MatchExec => {
                text.push_str(expansion.local_user.ok_or(UNSUPPORTED)?);
            }
            _ => return Err(UNSUPPORTED),
        }
    }
    if text.len() > MAX_COMMAND {
        return Err(UNSUPPORTED);
    }
    Ok(text)
}

#[cfg(test)]
#[path = "proxy_gate_tests.rs"]
mod tests;
