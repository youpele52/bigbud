use super::*;

const EXPANSION: Expansion<'static> = Expansion {
    host: "edge.example.test",
    port: 2200,
    user: Some("dev"),
    alias: "target",
    local_user: Some("me"),
};

#[test]
fn expands_only_the_admitted_tokens() {
    assert_eq!(
        expand("nc %h %p %r %n %%", ProxyKind::ProxyCommand, &EXPANSION).as_deref(),
        Ok("nc edge.example.test 2200 dev target %")
    );
    assert_eq!(
        expand("test %u", ProxyKind::MatchExec, &EXPANSION).as_deref(),
        Ok("test me")
    );
    for refused in ["nc %u", "nc %C", "nc %", "nc %d", "", "nc\n%h"] {
        assert_eq!(
            expand(refused, ProxyKind::ProxyCommand, &EXPANSION),
            Err(UNSUPPORTED),
            "{refused}"
        );
    }
}

#[test]
fn resolves_a_bare_first_word_on_the_fixed_search_list() {
    let (path, digest) = executable::resolve("sh -c true").expect("sh is on the search list");
    assert!(path.is_absolute());
    assert_eq!(digest.len(), 32);
    let command = executable::substitute("sh -c true", &path).expect("substitutes");
    assert!(command.starts_with('/') && command.ends_with(" -c true"));
    for refused in [
        "'sh' -c true",
        "$SHELL -c true",
        "FOO=1 sh",
        "exec sh",
        "env sh",
        "./sh",
        "bin/sh",
        "/bin/../bin/sh",
        "sh;id",
    ] {
        assert!(executable::resolve(refused).is_err(), "{refused}");
    }
    assert_eq!(
        executable::resolve("bigbud-no-such-command-u27 x"),
        Err(ErrorCode::RouteUnavailable)
    );
}

#[test]
fn names_only_routing_and_trust_directives() {
    let gate = ProxyGate::new("target", Vec::new());
    assert_eq!(gate.refuse(Directive::Port), None);
    assert_eq!(gate.pending(), None);
    assert_eq!(
        gate.refuse(Directive::KnownHostsCommand),
        Some(ErrorCode::DirectiveRefused)
    );
    assert_eq!(
        gate.refuse(Directive::LocalCommand),
        Some(ErrorCode::DirectiveRefused)
    );
    // The first refusal is the one reported.
    assert_eq!(gate.pending(), Some(Pending::Refused("KnownHostsCommand")));
}
