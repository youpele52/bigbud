//! Unix loopback fixture only. No ambient SSH policy, agent, hops or masters.

mod agent_identity;
mod auth_methods;
mod command;
#[cfg(unix)]
mod connector;
pub(crate) mod credential;
#[cfg(unix)]
pub(super) use connector::ConnectorApproval;
mod deployment;
mod deployment_action;
pub(super) mod deployment_manifest;
pub(super) mod deployment_stage;
mod folders;
mod health;
mod host_identity;
pub(crate) use host_identity::HostIdentity;
mod host_key;
mod identity;
mod tcp_probe;
pub(crate) use identity::literal_path as identity_is_literal;
#[cfg(target_os = "linux")]
pub(super) mod jump_binding;
mod listing;
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) use listing::ListFailure;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod backend_step;
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(crate) use backend_step::{StepRun, run_backend_step};
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod git_upload;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod opencode;
mod peer;
mod peer_enrollment;
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(crate) mod peer_production;
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) mod posix_master;
mod provider_probe;
#[cfg(test)]
pub(super) use identity::write_identity_fixture;
mod process;
pub(super) use process::{provider_exit, ssh_failure};
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod proxy_command;
mod recipe;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod route;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod route_trust;
pub(crate) use recipe::RecipeOutput;
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[path = "transport/workspace/guarded_recipe.rs"]
pub(super) mod guarded_recipe;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod shell;
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) use shell::{ShellLaunch, ShellRun};
mod terminal;
mod trust;
mod trust_store;
pub(super) mod workspace;
pub(super) mod workspace_mode;
mod workspace_ops;

use super::config::{self, HostVerification, ResolvedConfig, SshTimers};
use super::openssh_image::Images;
use super::v1::{self, ErrorCode, Folder, Folders};
use host_key::HostKey;
use std::net::IpAddr;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

const DEADLINE: Duration = Duration::from_secs(10);

/// Key-mode method configuration. Keyboard-interactive must stay ineligible so
/// U2 is decided from this list, never from prompt text.
pub(super) const AUTH_METHOD_OPTIONS: &[&str] = &[
    "BatchMode=yes",
    "PreferredAuthentications=publickey",
    // U22: OpenSSH's default user-auth algorithms minus SHA-1 and DSA.
    config::PUBKEY_ACCEPTED_ALGORITHMS,
    "IdentitiesOnly=yes",
    "CertificateFile=none",
    "AddKeysToAgent=no",
    "PasswordAuthentication=no",
    "KbdInteractiveAuthentication=no",
    config::GSSAPI_INERT_OVERRIDE,
    "HostbasedAuthentication=no",
];

pub(super) struct TransportConfig {
    pub ssh: PathBuf,
    pub keyscan: PathBuf,
    pub host: IpAddr,
    pub port: u16,
    pub user: String,
    pub identity: PathBuf,
    pub known_hosts: PathBuf,
    pub alias_config: Option<(PathBuf, String)>,
    pub system_config: Option<PathBuf>,
    // Trusted proof startup authority, never sourced from a wire request.
    pub workspace_root: Option<PathBuf>,
    pub dev_interactive_terminal: bool,
    /// Known-hosts naming for a DNS-named target; default for an address.
    pub host_identity: host_identity::HostIdentity,
}

#[derive(Clone)]
pub(super) struct ObservedHostKey {
    pub verified: bool,
    pub fingerprint: String,
    pub key_type: String,
    raw: HostKey,
    scope: Arc<TransportConfig>,
    trust_stamp: Option<[u8; 32]>,
}

pub(super) struct Transport {
    config: Arc<TransportConfig>,
    host: String,
    family: &'static str,
    scan_label: String,
    host_label: String,
    policy: Option<ResolvedConfig>,
    facts: config::RouteFacts,
    identities: identity::IdentityFiles,
    images: Images,
    proof_agent: Option<agent_identity::ProofAgent>,
    /// Qualified restricted connector, or why it is unavailable. Any policy
    /// with a connector refuses every direct SSH and scan launch.
    #[cfg(unix)]
    connector: Option<Result<connector::PinnedConnector, ErrorCode>>,
    /// One bounded staged overwrite draft, held without remote work.
    pub(super) workspace_write_stage: workspace::staged_write::Stage,
    /// In-app credential need and the unlocked master's control path.
    credential: credential::CredentialMode,
    mux: credential::MuxPath,
    /// U27: the hop legs before this destination, or `None` when direct.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    route: Option<route::JumpRoute>,
    /// U27 step 4: the owner-private root for an approved ProxyCommand's
    /// host-key observation, set with the route root.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    proxy_root: std::sync::OnceLock<PathBuf>,
}

// Keep the exact pin alive while the SSH client can still be authenticating.
pub(super) struct PinnedSsh {
    pub command: Command,
    _snapshot: trust_store::Snapshot,
}

impl PinnedSsh {
    /// Whether this command multiplexes over a master: the builder writes
    /// exactly one `ControlPath=` option, `none` for a connection of its own.
    pub(super) fn rides_master(&self) -> bool {
        self.command.get_args().any(|arg| {
            arg.to_str().is_some_and(|arg| {
                arg.strip_prefix("ControlPath=")
                    .is_some_and(|path| path != "none")
            })
        })
    }
}

impl Transport {
    #[cfg(test)]
    pub(super) fn new(config: TransportConfig) -> Result<Self, ErrorCode> {
        Self::new_with_facts(config, &config::RouteFacts::default())
    }

    pub(super) fn new_with_facts(
        config: TransportConfig,
        facts: &config::RouteFacts,
    ) -> Result<Self, ErrorCode> {
        let production = facts.production();
        let mut transport = Self::new_with_policy(config, production, |config| {
            config
                .alias_config
                .as_ref()
                .map(|(path, alias)| {
                    config::resolve_for_startup(
                        path,
                        config.system_config.as_deref(),
                        alias,
                        facts,
                        production,
                    )
                })
                .transpose()
        })?;
        #[cfg(unix)]
        transport.bind_connector(facts);
        transport.facts = facts.clone();
        Ok(transport)
    }

    /// Read-only alias discovery over this owner's bound config scope. The
    /// caller has already authenticated and consumed a control grant; discovery
    /// itself opens no socket and starts no process.
    pub(super) fn list_aliases(&self) -> Result<v1::ProofAliases, ErrorCode> {
        let Some((path, _alias)) = &self.config.alias_config else {
            return Err(ErrorCode::ConfigUnsupported);
        };
        config::aliases::list(path, self.config.system_config.as_deref(), &self.facts)
    }

    fn new_with_policy(
        config: TransportConfig,
        allow_non_loopback: bool,
        resolve: impl FnOnce(&TransportConfig) -> Result<Option<ResolvedConfig>, ErrorCode>,
    ) -> Result<Self, ErrorCode> {
        if (!allow_non_loopback && !config.host.is_loopback())
            || config.port == 0
            || config.user.is_empty()
            || config.user.len() > 64
            || !config
                .user
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
            || !config.ssh.is_absolute()
            || !config.keyscan.is_absolute()
            || !(config.identity.as_os_str().is_empty() || identity::literal_path(&config.identity))
            || !(if config.alias_config.is_some() {
                config::valid_configured_trust_path(&config.known_hosts)
            } else {
                identity::literal_path(&config.known_hosts)
            })
            || config.identity == config.known_hosts
            || config
                .workspace_root
                .as_deref()
                // A fixture never grants a whole remote filesystem; production admits `/`.
                .is_some_and(|root| workspace::configured_root(root).is_none_or(|root| root == "/"))
        {
            return Err(ErrorCode::ConfigUnsupported);
        }
        let images = Images::bind(&config.ssh, &config.keyscan)?;
        trust_store::check_directory(&config.known_hosts)?;
        let policy = resolve(&config)?;
        if let Some(resolved) = &policy {
            if !config.host_identity.matches(&resolved.host, config.host)
                || resolved.port != config.port
                || resolved.user != config.user
                || resolved.identity != config.identity
                || resolved
                    .known_hosts
                    .as_ref()
                    .is_some_and(|first| first != &config.known_hosts)
            {
                return Err(ErrorCode::ConfigUnsupported);
            }
            if resolved.known_hosts.is_none() {
                trust::check_snapshot_anchor(&config.known_hosts, &resolved.global_known_hosts)?;
            }
        } else if config.system_config.is_some() {
            return Err(ErrorCode::ConfigUnsupported);
        }
        let identities =
            identity::IdentityFiles::bind(
                std::iter::once(config.identity.as_path())
                    .filter(|p| !p.as_os_str().is_empty())
                    .chain(policy.iter().flat_map(|policy| {
                        policy.additional_identities.iter().map(PathBuf::as_path)
                    })),
            )?;
        let proof_agent =
            agent_identity::ProofAgent::from_policy(policy.as_ref(), allow_non_loopback)?;
        let credential = credential::CredentialMode::of_identity(&config.identity);
        let host = config.host.to_string();
        let scan_label = if config.port == 22 {
            host.clone()
        } else {
            format!("[{host}]:{}", config.port)
        };
        let host_label = config.host_identity.label(
            policy
                .as_ref()
                .and_then(|policy| policy.host_key_alias.as_deref()),
            config.port,
            &scan_label,
        );
        let family = if config.host.is_ipv4() { "-4" } else { "-6" };
        Ok(Self {
            config: Arc::new(config),
            host,
            family,
            scan_label,
            host_label,
            policy,
            facts: config::RouteFacts::default(),
            identities,
            images,
            proof_agent,
            #[cfg(unix)]
            connector: None,
            workspace_write_stage: workspace::staged_write::Stage::new(),
            credential,
            mux: credential::MuxPath::default(),
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            route: None,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            proxy_root: std::sync::OnceLock::new(),
        })
    }

    pub(super) fn sample_health(&self) -> Result<v1::ProofHealth, ErrorCode> {
        health::sample(self)
    }

    pub(super) fn host(&self) -> &str {
        &self.host
    }

    /// The host OpenSSH names in its password prompt: the `HostKeyAlias` the
    /// pinned command passes (a DNS-named target's label), else the address.
    pub(super) fn password_prompt_host(&self) -> &str {
        if self.host_label != self.scan_label {
            &self.host_label
        } else {
            &self.host
        }
    }

    pub(super) fn pinned_ssh(&self, tty: &str) -> Result<PinnedSsh, ErrorCode> {
        self.pinned_ssh_with_timers(tty, None, false)
    }

    fn pinned_ssh_with_timers(
        &self,
        tty: &str,
        timers: Option<&SshTimers>,
        fixed_forward: bool,
    ) -> Result<PinnedSsh, ErrorCode> {
        let pin = self.pin()?.ok_or(ErrorCode::TrustRequired)?;
        self.ssh_for_pin(
            tty,
            timers,
            fixed_forward,
            &pin,
            HostVerification::Ed25519Key,
        )
    }

    fn ssh_for_pin(
        &self,
        tty: &str,
        timers: Option<&SshTimers>,
        fixed_forward: bool,
        pin: &trust_store::Pin,
        verification: HostVerification,
    ) -> Result<PinnedSsh, ErrorCode> {
        self.require_direct_route()?;
        self.build_ssh_for_pin(tty, timers, fixed_forward, pin, verification)
    }

    pub(super) fn alias_descriptor(&self) -> Option<[u8; 32]> {
        self.policy.as_ref().map(ResolvedConfig::descriptor_digest)
    }

    pub(super) fn revalidate_policy(&self) -> Result<(), ErrorCode> {
        self.revalidate_proof_agent()?;
        self.policy
            .as_ref()
            .map_or(Ok(()), ResolvedConfig::revalidate)
    }
}
