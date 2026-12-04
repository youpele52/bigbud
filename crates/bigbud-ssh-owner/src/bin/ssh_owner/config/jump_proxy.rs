//! U27 step 2: `ProxyCommand ssh -W %h:%p <jump>` (or `-W [%h]:%p`) is the
//! one-hop route `<jump>`. Only `-q`, `-l user`, `-p port` and `user@` are
//! admitted beside it; any other token leaves it an "other" ProxyCommand
//! (refused, or the approved-command path). The owner never runs this text:
//! the hop is an alias in its own config scope, dialled like a ProxyJump hop.

use super::RouteFacts;
use super::connector::ConnectorProgram;
use super::diagnostic::{ConfigDiagnostic, ConfigFailure, Located};
use super::jump::Hop;
use super::proxy_gate::{Expansion, ProxyCandidate, ProxyKind};
use super::syntax::{safe_host, safe_token};
use std::num::NonZeroU16;

impl super::Settings {
    /// U27: `ssh -W %h:%p <jump>` on a route target is the one-hop route
    /// `<jump>`; any other value keeps the restricted connector policy.
    pub(super) fn apply_proxy_command(
        &mut self,
        diagnostic: ConfigDiagnostic,
        value: &str,
        alias: &str,
        facts: &RouteFacts,
    ) -> Result<(), ConfigFailure> {
        match translate(value) {
            Some(hop) if facts.allow_jump && self.connector.is_none() => {
                self.jump.get_or_insert(Located {
                    value: vec![hop],
                    diagnostic,
                });
                Ok(())
            }
            // U27 step 4: an "other" command on a gated production target is
            // kept as text and admitted only once approved (first value wins).
            _ if facts.proxy_gate().is_some() && ConnectorProgram::parse(value).is_err() => {
                if self.proxy_command.is_none() {
                    self.proxy_command = Some(diagnostic);
                    self.other_proxy = Some(Located {
                        value: value.to_owned(),
                        diagnostic,
                    });
                }
                Ok(())
            }
            _ => self
                .apply(diagnostic, value, alias)
                .map_err(|code| diagnostic.reject(code)),
        }
    }

    /// U27 step 4: the approved "other" ProxyCommand, expanded with the final
    /// route, or the gate's typed refusal.
    pub(super) fn approved_proxy(
        &self,
        route: &super::paths::Route<'_>,
        facts: &RouteFacts,
    ) -> Result<Option<ProxyCandidate>, ConfigFailure> {
        let (Some(other), Some(gate)) = (&self.other_proxy, facts.proxy_gate()) else {
            return Ok(None);
        };
        let expansion = Expansion {
            host: route.host,
            port: route.port,
            user: route.user,
            alias: route.alias,
            local_user: facts.local_user(),
        };
        gate.admit(ProxyKind::ProxyCommand, &other.value, &expansion)
            .map(Some)
            .map_err(|code| other.diagnostic.reject(code))
    }
}

/// The hop a `ssh -W` ProxyCommand names, or `None` for any other command.
pub(super) fn translate(value: &str) -> Option<Hop> {
    let mut tokens = value.split([' ', '\t']).filter(|token| !token.is_empty());
    if tokens.next()? != "ssh" {
        return None;
    }
    let (mut user, mut port, mut forward, mut host) = (None, None, false, None);
    while let Some(token) = tokens.next() {
        match token {
            "-q" => {}
            "-W" if !forward => {
                forward = matches!(tokens.next()?, "%h:%p" | "[%h]:%p");
                if !forward {
                    return None;
                }
            }
            "-l" if user.is_none() => user = Some(tokens.next()?),
            "-p" if port.is_none() => port = Some(parse_port(tokens.next()?)?),
            positional if host.is_none() && !positional.starts_with('-') => {
                host = Some(positional);
            }
            _ => return None,
        }
    }
    let target = host?;
    let (named, alias) = match target.split_once('@') {
        Some((named, alias)) => (Some(named), alias),
        None => (None, target),
    };
    if !forward || named.is_some() && user.is_some() || !safe_host(alias) || alias.contains(':') {
        return None;
    }
    let user = named.or(user);
    if user.is_some_and(|user| !safe_token(user, 64)) {
        return None;
    }
    Some(Hop::new(user, alias, port))
}

fn parse_port(value: &str) -> Option<NonZeroU16> {
    if value.is_empty() || value.len() > 5 || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn translates_only_the_admitted_ssh_w_forms() {
        assert_eq!(
            translate("ssh -W %h:%p edge"),
            Some(Hop::new(None, "edge", None))
        );
        assert_eq!(
            translate("ssh -q -W [%h]:%p -l ops -p 2222 Edge"),
            Some(Hop::new(Some("ops"), "edge", NonZeroU16::new(2222)))
        );
        assert_eq!(
            translate("ssh\t-W %h:%p  ops@edge -q"),
            Some(Hop::new(Some("ops"), "edge", None))
        );
        for other in [
            "ssh edge -W %h:%p -v",
            "ssh -W %h:%p",
            "ssh -W %h:22 edge",
            "ssh -W %h:%p -W %h:%p edge",
            "ssh -W %h:%p edge other",
            "ssh -W %h:%p -l a b@edge",
            "ssh -W %h:%p -p 0 edge",
            "ssh -W %h:%p edge:2222",
            "ssh -W %h:%p -o ProxyCommand=x edge",
            "ssh -J a -W %h:%p edge",
            "/usr/bin/ssh -W %h:%p edge",
            "nc %h %p",
            "ssh -W %h:%p 'edge'",
            "ssh -W %h:%p edge;id",
        ] {
            assert_eq!(translate(other), None, "{other}");
        }
    }
}
