use super::*;

#[test]
fn resolves_ordered_key_only_aliases_with_per_hop_overrides() {
    let fixture = Fixture::new().unwrap();
    fixture
        .write_config(&format!(
            "Host picker\nHostName 127.0.0.1\nUser target\nPort 2300\nProxyJump override@relay:2210,[::1]:2211\n\
             Host relay\nHostName 127.0.0.1\nUser configured\nPort 2299\n\
             Host ::1\nUser ipv6\n{}",
            fixture.keys()
        ))
        .unwrap();
    assert!(matches!(fixture.resolve(), Err(UNSUPPORTED)));
    let chain = jump::resolve_chain(
        &fixture.0.join("config"),
        None,
        "picker",
        RouteFacts::default(),
    )
    .unwrap();
    let resolved = chain
        .iter()
        .map(|leg| (leg.host.to_string(), leg.port, leg.user.as_str()))
        .collect::<Vec<_>>();
    assert_eq!(
        resolved,
        [
            ("127.0.0.1".into(), 2210, "override"),
            ("::1".into(), 2211, "ipv6"),
            ("127.0.0.1".into(), 2300, "target"),
        ]
    );
    for leg in &chain {
        leg.revalidate().unwrap();
    }
    fixture
        .write_config(
            "Host stale
HostName 127.0.0.1
",
        )
        .unwrap();
    for leg in &chain {
        assert_eq!(leg.revalidate(), Err(UNSUPPORTED));
    }
}

#[test]
fn refuses_resolved_cycles_nested_routes_and_mixed_proxy_policy() {
    let cases = [
        ("ProxyJump relay", "HostName 127.0.0.1\nPort 2300", Some(1)),
        (
            "ProxyJump relay",
            "HostName 127.0.0.1\nProxyJump nested",
            Some(1),
        ),
        (
            "ProxyJump relay\nProxyCommand none",
            "HostName 127.0.0.1",
            None,
        ),
    ];
    for (policy, relay, hop) in cases {
        let fixture = Fixture::new().unwrap();
        fixture
            .write_config(&format!(
                "Host picker\nHostName 127.0.0.1\nUser target\nPort 2300\n{policy}\n\
                 Host relay\nUser bastion\n{relay}\n{}",
                fixture.keys()
            ))
            .unwrap();
        let failure = jump::resolve_chain(
            &fixture.0.join("config"),
            None,
            "picker",
            RouteFacts::default(),
        )
        .err()
        .expect("policy rejected");
        assert_eq!(failure.code, UNSUPPORTED);
        assert_eq!(failure.jump_hop, hop);
    }
}

#[test]
fn production_route_resolves_dns_hops_by_alias_with_their_own_policy() -> io::Result<()> {
    let fixture = Fixture::new()?;
    let home = fixture.0.join("home-u27");
    DirBuilder::new().mode(0o755).create(&home)?;
    DirBuilder::new().mode(0o700).create(home.join(".ssh"))?;
    let write = |name: &str, text: &str, mode: u32| -> io::Result<()> {
        fs::write(home.join(name), text)?;
        fs::set_permissions(home.join(name), Permissions::from_mode(mode))
    };
    write(
        ".ssh/config",
        "Host target\n  HostName target.example.test\n  User dev\n  ProxyJump edge,inner\n  IdentityFile ~/.ssh/id_target\n\
         Host edge\n  HostName edge.example.test\n  User jump\n  IdentityFile ~/.ssh/id_edge\n\
         Host inner\n  HostName 10.9.0.8\n  Port 2222\n  User relay\n  IdentityFile ~/.ssh/id_edge\n  IdentityAgent none\n\
         Host direct\n  HostName 10.9.0.9\n  User dev\n  IdentityFile ~/.ssh/id_target\n\
         Host nested\n  HostName 10.9.0.10\n  User dev\n  ProxyJump looped\n  IdentityFile ~/.ssh/id_target\n\
         Host looped\n  HostName 10.9.0.11\n  User dev\n  ProxyJump edge\n  IdentityFile ~/.ssh/id_target\n",
        0o644,
    )?;
    write(".ssh/id_target", "synthetic", 0o600)?;
    write(".ssh/id_edge", "synthetic", 0o600)?;
    write(".ssh/known_hosts", "", 0o644)?;
    let config = home.join(".ssh/config");
    let facts = RouteFacts::default().with_production();
    let route = jump::resolve_production_route(&config, None, "target", &facts)
        .map_err(|failure| io::Error::other(format!("{:?}", failure.code)))?;
    let legs = route
        .iter()
        .map(|leg| (leg.host.to_string(), leg.port, leg.user.as_str()))
        .collect::<Vec<_>>();
    assert_eq!(
        legs,
        [
            ("edge.example.test".into(), 22, "jump"),
            ("10.9.0.8".into(), 2222, "relay"),
            ("target.example.test".into(), 22, "dev"),
        ]
    );
    assert_eq!(route[1].identity_agent, IdentityAgent::Disabled);
    let direct = jump::resolve_production_route(&config, None, "direct", &facts)
        .map_err(|failure| io::Error::other(format!("{:?}", failure.code)))?;
    assert_eq!(direct.len(), 1);
    // A hop with its own ProxyJump is a nested route: refused at that hop.
    let nested = jump::resolve_production_route(&config, None, "nested", &facts)
        .err()
        .map(|failure| (failure.code, failure.jump_hop));
    assert_eq!(nested, Some((UNSUPPORTED, Some(1))));
    // The fixture resolver still refuses the same DNS-named route.
    assert!(jump::resolve_chain(&config, None, "target", RouteFacts::default()).is_err());
    Ok(())
}

#[test]
fn production_translates_an_ssh_w_proxy_command_into_a_one_hop_route() -> io::Result<()> {
    let fixture = Fixture::new()?;
    let home = fixture.0.join("home-u27-w");
    DirBuilder::new().mode(0o755).create(&home)?;
    DirBuilder::new().mode(0o700).create(home.join(".ssh"))?;
    let write = |name: &str, text: &str| -> io::Result<()> {
        fs::write(home.join(name), text)?;
        fs::set_permissions(home.join(name), Permissions::from_mode(0o600))
    };
    write(
        ".ssh/config",
        "Host target\n  HostName 10.9.0.9\n  User dev\n  ProxyCommand ssh -q -W %h:%p -l ops -p 2200 edge\n  IdentityFile ~/.ssh/id\n\
         Host other\n  HostName 10.9.0.10\n  User dev\n  ProxyCommand ssh -W %h:%p -v edge\n  IdentityFile ~/.ssh/id\n\
         Host edge\n  HostName edge.example.test\n  User jump\n  IdentityFile ~/.ssh/id\n",
    )?;
    write(".ssh/id", "synthetic")?;
    write(".ssh/known_hosts", "")?;
    let config = home.join(".ssh/config");
    let facts = RouteFacts::default().with_production();
    let route = jump::resolve_production_route(&config, None, "target", &facts)
        .map_err(|failure| io::Error::other(format!("{:?}", failure.code)))?;
    let legs = route
        .iter()
        .map(|leg| (leg.host.to_string(), leg.port, leg.user.as_str()))
        .collect::<Vec<_>>();
    assert_eq!(
        legs,
        [
            ("edge.example.test".into(), 2200, "ops"),
            ("10.9.0.9".into(), 22, "dev"),
        ]
    );
    let hops = route[1].jump_hops();
    assert_eq!(hops.len(), 1);
    assert_eq!(hops[0].0, "edge");
    // Another token makes it an "other" ProxyCommand; without a route it is refused.
    let other = jump::resolve_production_route(&config, None, "other", &facts).err();
    assert_eq!(other.map(|failure| failure.code), Some(UNSUPPORTED));
    let direct = resolve_with_facts(&config, None, "target", &facts, true).err();
    assert_eq!(direct.map(|failure| failure.code), Some(UNSUPPORTED));
    Ok(())
}
