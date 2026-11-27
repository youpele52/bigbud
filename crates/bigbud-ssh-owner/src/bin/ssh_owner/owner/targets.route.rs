//! U27 hop binding for an alias target with a ProxyJump route.
//!
//! Each hop is an alias in the owner's own config scope, re-resolved here on
//! every bind exactly like the destination. A hop's `HostName` may be a DNS
//! name; the owner resolves it now (never the server), and no two legs may
//! dial the same resolved endpoint.

use super::descriptor::Kind;
use super::{Descriptor, TargetAuthority};
use crate::{
    config::{self, Host, RouteFacts},
    transport::TransportConfig,
    v1::ErrorCode,
};
use std::collections::HashSet;

impl TargetAuthority {
    /// The ordered hop configs before `destination`, each with the trusted
    /// facts its own policy is resolved with (empty for a direct or structured
    /// target).
    pub(super) fn bind_hops(
        &self,
        descriptor: &Descriptor,
        destination: &TransportConfig,
    ) -> Result<Vec<(TransportConfig, RouteFacts)>, ErrorCode> {
        if descriptor.kind != Kind::Alias {
            return Ok(Vec::new());
        }
        let path = self
            .alias_config
            .as_ref()
            .ok_or(ErrorCode::ConfigUnsupported)?;
        let mut route = config::jump::resolve_route_for_startup(
            path,
            self.system_config.as_deref(),
            &descriptor.target_id,
            &RouteFacts::default().with_production(),
        )
        .map_err(|_| ErrorCode::ConfigUnsupported)?;
        let aliases = route.pop().ok_or(ErrorCode::ConfigUnsupported)?.jump_hops();
        if aliases.len() != route.len() {
            return Err(ErrorCode::ConfigUnsupported);
        }
        let mut endpoints = HashSet::from([(destination.host, destination.port)]);
        let mut hops = Vec::with_capacity(route.len());
        for ((alias, facts), leg) in aliases.into_iter().zip(route) {
            let host = match &leg.host {
                Host::Ip(ip) => *ip,
                Host::Name(name) => self
                    .resolver
                    .resolve(name, leg.port)
                    .ok_or(ErrorCode::TargetHostUnresolved)?,
            };
            if !endpoints.insert((host, leg.port)) {
                return Err(ErrorCode::ConfigUnsupported);
            }
            hops.push((
                TransportConfig {
                    ssh: self.ssh.clone(),
                    keyscan: self.keyscan.clone(),
                    host,
                    port: leg.port,
                    user: leg.user.clone(),
                    identity: leg.identity.clone(),
                    known_hosts: leg
                        .known_hosts
                        .clone()
                        .ok_or(ErrorCode::ConfigUnsupported)?,
                    alias_config: Some((path.clone(), alias)),
                    system_config: self.system_config.clone(),
                    // A hop carries bytes only: no workspace, terminal or agent use.
                    workspace_root: None,
                    dev_interactive_terminal: false,
                    host_identity: crate::transport::HostIdentity {
                        dns_name: leg.host.name().map(str::to_owned),
                        key_alias: None,
                    },
                },
                facts,
            ));
        }
        Ok(hops)
    }
}
