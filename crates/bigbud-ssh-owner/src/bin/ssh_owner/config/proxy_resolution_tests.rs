//! U27 step 4 / U32: the production approval gate during alias resolution.

use super::proxy_gate::{ApprovalRecord, Pending, ProxyGate, ProxyKind};
use super::*;
use std::sync::Arc;

struct Home {
    _fixture: Fixture,
    root: PathBuf,
}

fn home(config: &str) -> io::Result<Home> {
    let fixture = Fixture::new()?;
    let root = fs::canonicalize(&fixture.0)?.join("home-u27-proxy");
    DirBuilder::new().mode(0o755).create(&root)?;
    DirBuilder::new().mode(0o700).create(root.join(".ssh"))?;
    let write = |name: &str, text: &str, mode: u32| -> io::Result<()> {
        fs::write(root.join(name), text)?;
        fs::set_permissions(root.join(name), Permissions::from_mode(mode))
    };
    write("connect.sh", "#!/bin/sh\nexit 0\n", 0o755)?;
    write("marker.sh", "#!/bin/sh\ntouch \"$1\"\n", 0o755)?;
    let config = config.replace("{home}", &root.display().to_string());
    write(".ssh/config", &config, 0o600)?;
    write(".ssh/id", "synthetic", 0o600)?;
    write(".ssh/known_hosts", "", 0o600)?;
    Ok(Home {
        _fixture: fixture,
        root,
    })
}

fn resolve(home: &Home, gate: &Arc<ProxyGate>) -> Result<Vec<ResolvedConfig>, ConfigFailure> {
    let facts = RouteFacts::default()
        .with_production()
        .with_proxy_gate(Arc::clone(gate));
    jump::resolve_production_route(&home.root.join(".ssh/config"), None, "target", &facts)
}

fn pending_record(gate: &ProxyGate) -> ApprovalRecord {
    match gate.pending() {
        Some(Pending::Command { candidate, .. }) => candidate.record,
        other => panic!("expected a pending command, got {other:?}"),
    }
}

#[test]
fn an_other_proxy_command_needs_an_exact_approval() -> io::Result<()> {
    let home = home(
        "Host target\n  HostName target.example.test\n  User dev\n  IdentityFile ~/.ssh/id\n  \
         ProxyCommand {home}/connect.sh %h %p %r %%\n",
    )?;
    let gate = Arc::new(ProxyGate::new("target", Vec::new()));
    let refused = resolve(&home, &gate).err().map(|failure| failure.code);
    assert_eq!(refused, Some(ErrorCode::ProxyCommandApprovalRequired));
    let record = pending_record(&gate);
    assert_eq!(record.kind, ProxyKind::ProxyCommand);
    let script = home.root.join("connect.sh");
    assert_eq!(
        record.text,
        format!("{} target.example.test 22 dev %", script.display())
    );
    assert_eq!(record.path, script);
    // Approved: the route resolves with the candidate as its connector.
    let approved = Arc::new(ProxyGate::new("target", vec![record.clone()]));
    let route = resolve(&home, &approved)
        .map_err(|failure| io::Error::other(format!("{:?}", failure.code)))?;
    assert_eq!(route.len(), 1);
    assert_eq!(
        route[0].proxy.as_ref().map(|proxy| &proxy.record),
        Some(&record)
    );
    // Another target's approval does not apply.
    let foreign = ApprovalRecord {
        target: "other".into(),
        ..record.clone()
    };
    let gate = Arc::new(ProxyGate::new("target", vec![foreign]));
    assert!(resolve(&home, &gate).is_err());
    // A changed executable needs a new approval and is reported as changed.
    fs::write(&script, "#!/bin/sh\nexit 1\n")?;
    let gate = Arc::new(ProxyGate::new("target", vec![record]));
    let changed = resolve(&home, &gate).err().map(|failure| failure.code);
    assert_eq!(changed, Some(ErrorCode::ProxyCommandChanged));
    assert!(matches!(
        gate.pending(),
        Some(Pending::Command { changed: true, .. })
    ));
    Ok(())
}

#[test]
fn match_exec_runs_only_once_approved_and_changes_the_config() -> io::Result<()> {
    let home = home(
        "Match originalhost target exec \"{home}/marker.sh {home}/ran-%n\"\n  Port 2222\n\
         Host target\n  HostName 10.9.0.9\n  User dev\n  IdentityFile ~/.ssh/id\n",
    )?;
    let marker = home.root.join("ran-target");
    let gate = Arc::new(ProxyGate::new("target", Vec::new()));
    let refused = resolve(&home, &gate).err().map(|failure| failure.code);
    assert_eq!(refused, Some(ErrorCode::ProxyCommandApprovalRequired));
    assert!(!marker.exists(), "an unapproved Match exec never runs");
    let record = pending_record(&gate);
    assert_eq!(record.kind, ProxyKind::MatchExec);
    let approved = Arc::new(ProxyGate::new("target", vec![record]));
    let route = resolve(&home, &approved)
        .map_err(|failure| io::Error::other(format!("{:?}", failure.code)))?;
    assert!(marker.exists(), "the approved Match exec ran");
    assert_eq!(route[0].port, 2222);
    Ok(())
}

#[test]
fn a_routing_directive_without_an_approval_form_is_refused_by_name() -> io::Result<()> {
    let home = home(
        "Host target\n  HostName 10.9.0.9\n  User dev\n  IdentityFile ~/.ssh/id\n  \
         KnownHostsCommand /bin/echo\n",
    )?;
    let gate = Arc::new(ProxyGate::new("target", Vec::new()));
    let refused = resolve(&home, &gate).err().map(|failure| failure.code);
    assert_eq!(refused, Some(ErrorCode::DirectiveRefused));
    assert_eq!(gate.pending(), Some(Pending::Refused("KnownHostsCommand")));
    // Without a gate (a fixture or hop) the same line stays unsupported.
    let facts = RouteFacts::default().with_production();
    let plain =
        jump::resolve_production_route(&home.root.join(".ssh/config"), None, "target", &facts)
            .err()
            .map(|failure| failure.code);
    assert_eq!(plain, Some(UNSUPPORTED));
    Ok(())
}
