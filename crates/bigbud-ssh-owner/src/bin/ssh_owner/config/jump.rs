//! Bounded ProxyJump preflight. Transport stays closed until each hop can
//! resolve, verify its own trust, and forward to the next pinned endpoint.

use super::{
    HostVerification, IdentityAgent, ResolvedConfig, RouteFacts, RouteOverrides, resolve_with_facts,
};
use super::{
    UNSUPPORTED,
    diagnostic::{ConfigDiagnostic, ConfigFailure},
    syntax::{safe_host, safe_token},
};
use std::{collections::HashSet, path::Path};
use std::{net::Ipv6Addr, num::NonZeroU16};

const MAX_HOPS: usize = 4;

pub(super) fn enforce_disabled(value: &str, site: ConfigDiagnostic) -> Result<(), ConfigFailure> {
    if parse_route(value, site)?.is_empty() {
        Ok(())
    } else {
        Err(site.reject(UNSUPPORTED))
    }
}

pub(super) fn parse_route(value: &str, site: ConfigDiagnostic) -> Result<Vec<Hop>, ConfigFailure> {
    if value.eq_ignore_ascii_case("none") {
        return Ok(Vec::new());
    }
    let mut preceding = Vec::with_capacity(MAX_HOPS);
    for (index, value) in value.split(',').enumerate() {
        let position = index + 1;
        let hop = parse_hop(value).filter(|hop| !preceding.contains(hop));
        match hop {
            Some(hop) if position <= MAX_HOPS => preceding.push(hop),
            _ => return Err(site.reject(UNSUPPORTED).at_jump_hop(position)),
        }
    }
    Ok(preceding)
}

#[derive(PartialEq, Eq, Debug)]
pub(super) struct Hop {
    user: Option<String>,
    host: String,
    port: Option<NonZeroU16>,
}

impl Hop {
    /// Canonical operand for the alias descriptor digest; no OpenSSH formatting.
    pub(super) fn write_descriptor(&self, write: &mut impl FnMut(&[u8])) {
        write(self.user.as_deref().unwrap_or("").as_bytes());
        write(self.host.as_bytes());
        write(&self.port.map_or(0, NonZeroU16::get).to_be_bytes());
    }
}

impl Hop {
    pub(super) fn new(user: Option<&str>, host: &str, port: Option<NonZeroU16>) -> Self {
        Self {
            user: user.map(str::to_owned),
            host: host.to_ascii_lowercase(),
            port,
        }
    }
}

fn parse_hop(value: &str) -> Option<Hop> {
    let (user, address) = match value.split_once('@') {
        Some((user, address)) if safe_token(user, 64) => (Some(user.to_owned()), address),
        Some(_) => return None,
        None => (None, value),
    };
    let (host, port) = if let Some(bracketed) = address.strip_prefix('[') {
        let (host, suffix) = bracketed.split_once(']')?;
        let host = host.parse::<Ipv6Addr>().ok()?.to_string();
        let port = if suffix.is_empty() {
            None
        } else {
            Some(parse_port(suffix.strip_prefix(':')?)?)
        };
        (host, port)
    } else if let Ok(host) = address.parse::<Ipv6Addr>() {
        (host.to_string(), None)
    } else if let Some((host, port)) = address.split_once(':') {
        if !safe_host(host) {
            return None;
        }
        (host.to_ascii_lowercase(), Some(parse_port(port)?))
    } else if safe_host(address) {
        (address.to_ascii_lowercase(), None)
    } else {
        return None;
    };
    Some(Hop { user, host, port })
}

fn parse_port(port: &str) -> Option<NonZeroU16> {
    if port.is_empty() || port.len() > 5 || !port.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    port.parse().ok()
}

pub(super) fn check_proxy_conflict(settings: &super::Settings) -> Result<(), ConfigFailure> {
    if let Some(site) = settings.proxy_command
        && settings
            .jump
            .as_ref()
            .is_some_and(|jump| !jump.value.is_empty())
    {
        return Err(site.reject(UNSUPPORTED));
    }
    Ok(())
}

#[cfg(any(test, target_os = "linux"))]
pub(crate) fn resolve_chain(
    path: &Path,
    system: Option<&Path>,
    alias: &str,
    mut facts: RouteFacts,
) -> Result<Vec<ResolvedConfig>, ConfigFailure> {
    facts.allow_jump = true;
    let destination = resolve_with_facts(path, system, alias, &facts, false)?;
    let Some(route) = &destination.jump else {
        return Err(UNSUPPORTED.into());
    };
    if route.value.is_empty() {
        return Err(route.diagnostic.reject(UNSUPPORTED));
    }
    resolve_legs(path, system, alias, &facts, destination, false)
}

/// U27 production route for an alias target: the ordered legs, jump hops
/// first and the destination last. A direct alias is a one-leg route. Hops
/// are aliases in the same owner scope; their `HostName` may be a DNS name
/// that the owner resolves at bind time. Each leg keeps its own policy.
pub(crate) fn resolve_production_route(
    path: &Path,
    system: Option<&Path>,
    alias: &str,
    facts: &RouteFacts,
) -> Result<Vec<ResolvedConfig>, ConfigFailure> {
    let mut facts = facts.clone().with_production();
    facts.allow_jump = true;
    let destination = resolve_with_facts(path, system, alias, &facts, true)?;
    match &destination.jump {
        Some(route) if !route.value.is_empty() => {
            resolve_legs(path, system, alias, &facts, destination, true)
        }
        _ => Ok(vec![destination]),
    }
}

/// [`resolve_production_route`] for a target bind: a rejection is reported
/// on stderr once, as the startup resolver does.
pub(crate) fn resolve_route_for_startup(
    path: &Path,
    system: Option<&Path>,
    alias: &str,
    facts: &RouteFacts,
) -> Result<Vec<ResolvedConfig>, super::ErrorCode> {
    resolve_production_route(path, system, alias, facts)
        .map_err(|failure| super::startup::report_rejection(failure, std::io::stderr().lock()))
}

fn resolve_legs(
    path: &Path,
    system: Option<&Path>,
    alias: &str,
    facts: &RouteFacts,
    destination: ResolvedConfig,
    production: bool,
) -> Result<Vec<ResolvedConfig>, ConfigFailure> {
    let Some(route) = &destination.jump else {
        return Err(UNSUPPORTED.into());
    };
    let mut endpoints = HashSet::from([(destination.host.clone(), destination.port)]);
    let mut aliases = HashSet::from([alias.to_ascii_lowercase()]);
    let mut legs = Vec::with_capacity(route.value.len() + 1);
    for (index, hop) in route.value.iter().enumerate() {
        let reject = |code| route.diagnostic.reject(code).at_jump_hop(index + 1);
        if !aliases.insert(hop.host.clone()) {
            return Err(reject(UNSUPPORTED));
        }
        let overrides = RouteOverrides::new(None, hop.user.as_deref(), hop.port).map_err(reject)?;
        let leg = resolve_with_facts(
            path,
            system,
            &hop.host,
            &facts.for_hop(overrides),
            production,
        )
        .map_err(|failure| failure.at_jump_hop(index + 1))?;
        // A production hop keeps its own identity and agent policy; the
        // fixture route stays key-only.
        if !endpoints.insert((leg.host.clone(), leg.port)) || !production && !key_only(&leg) {
            return Err(reject(UNSUPPORTED));
        }
        legs.push(leg);
    }
    if !production && !key_only(&destination) {
        return Err(route.diagnostic.reject(UNSUPPORTED));
    }
    legs.push(destination);
    Ok(legs)
}

impl ResolvedConfig {
    /// The ProxyJump hops of this destination in route order: alias, user and
    /// port operands (as trusted facts for each hop's own resolution).
    pub(crate) fn jump_hops(&self) -> Vec<(String, RouteFacts)> {
        self.jump
            .iter()
            .flat_map(|route| route.value.iter())
            .filter_map(|hop| {
                let overrides = RouteOverrides::new(None, hop.user.as_deref(), hop.port).ok()?;
                let facts = RouteFacts::default().with_production().for_hop(overrides);
                Some((hop.host.clone(), facts))
            })
            .collect()
    }
}

fn key_only(leg: &ResolvedConfig) -> bool {
    leg.host_verification == HostVerification::Ed25519Key
        && matches!(
            leg.identity_agent,
            IdentityAgent::Absent | IdentityAgent::Disabled
        )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::diagnostic::{Directive, SourceClass};

    const SITE: ConfigDiagnostic = ConfigDiagnostic {
        directive: Directive::ProxyJump,
        source: SourceClass::UserConfig,
        line: 7,
    };

    #[test]
    fn bounded_key_jump_operands_are_parsed_without_admitting_transport() {
        assert!(enforce_disabled("NoNe", SITE).is_ok());
        let failure = enforce_disabled("a,bob@b:2200,[::1]:2201,::2", SITE).unwrap_err();
        assert_eq!(failure.code, UNSUPPORTED);
        assert_eq!(failure.jump_hop, None);
        assert_eq!(
            parse_hop("alice@[0:0:0:0:0:0:0:1]:22").unwrap(),
            Hop {
                user: Some("alice".into()),
                host: "::1".into(),
                port: NonZeroU16::new(22),
            }
        );
    }

    #[test]
    fn reports_the_ordinal_of_the_first_malformed_duplicate_or_excess_hop() {
        for (route, position) in [
            ("a,b:0", 2),
            ("a,user@@b", 2),
            ("a,[::1]:65536", 2),
            ("a,b;marker", 2),
            ("a,,b", 2),
            ("a,b,A", 3),
            ("[::1]:22,b,[0:0:0:0:0:0:0:1]:22", 3),
            ("a,b,c,d,e", 5),
        ] {
            let failure = enforce_disabled(route, SITE).unwrap_err();
            assert_eq!(failure.jump_hop, Some(position), "{route}");
            assert_eq!(failure.diagnostic.unwrap().line, SITE.line);
        }
    }
}
