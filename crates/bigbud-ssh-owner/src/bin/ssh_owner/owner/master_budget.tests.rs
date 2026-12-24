//! The per-master session budget: shared by terminals and every other lease on
//! a shared-master target; never a refusal on a key target.

use super::*;
use crate::owner::terminal::production_tests::support::{Fixture, request};
use crate::v1::TargetAuthMode;

#[test]
fn the_budget_leaves_headroom_within_sshd_default_max_sessions() {
    assert_eq!(MASTER_SESSIONS, 10);
    assert_eq!(LONG_LIVED_SESSIONS + ONE_SHOT_HEADROOM, MASTER_SESSIONS);
    assert!(opens_master_session(&Operation::RunThreadShell(
        Default::default()
    )));
    assert!(opens_master_session(&Operation::ProviderLeaseOpen(
        Default::default()
    )));
    assert!(!opens_master_session(&Operation::ListFolders(
        Default::default()
    )));
}

#[test]
fn a_password_target_shares_one_budget_between_terminals_and_leases() {
    let fixture = Fixture::new();
    let mut owner = fixture.owner(None);
    let mut password = fixture.descriptor("ssh:budget-password", 22224);
    password.auth_mode = TargetAuthMode::Password as i32;
    password.identity_reference = String::new();
    fixture.bind_descriptor(&mut owner, password);
    assert!(owner.shares_one_master());
    let leases: Vec<_> = (0..LONG_LIVED_SESSIONS)
        .map(|_| {
            owner
                .prepare_terminal(request("/home/tester"))
                .unwrap()
                .lease
        })
        .collect();
    assert_eq!(owner.master_sessions_in_use(), LONG_LIVED_SESSIONS);
    // The next terminal and the next shell, provider or Git lease are refused.
    assert_eq!(
        owner.prepare_terminal(request("/home/tester")).err(),
        Some(ErrorCode::TerminalLimit)
    );
    assert_eq!(
        owner.admit_master_session(ErrorCode::SessionQuota),
        Err(ErrorCode::SessionQuota)
    );
    // Freeing one slot admits exactly one more session of any kind.
    owner.cancel_terminal_reservation(&leases[0]).unwrap();
    assert_eq!(owner.admit_master_session(ErrorCode::SessionQuota), Ok(()));
}

#[test]
fn an_optional_hook_relay_cannot_take_the_last_slot_from_its_terminal() {
    let fixture = Fixture::new();
    let mut owner = fixture.owner(None);
    let mut target = fixture.descriptor("ssh:last-slot", 22222);
    target.auth_mode = TargetAuthMode::Password as i32;
    target.identity_reference.clear();
    fixture.bind_descriptor(&mut owner, target);
    for _ in 1..LONG_LIVED_SESSIONS {
        owner.prepare_terminal(request("/home/tester")).unwrap();
    }
    let relay = crate::v1::TerminalHookRelayOpen { lease: vec![7; 32] };
    assert_eq!(
        owner.open_terminal_hook_relay(relay).err(),
        Some(ErrorCode::SessionQuota)
    );
    assert!(owner.prepare_terminal(request("/home/tester")).is_ok());
}

#[test]
fn closed_hook_and_transfer_leases_release_their_budget_but_keep_their_receipts() {
    use crate::v1::{AgentProxyLeaseOpen, AgentRuntime, AgentRuntimeOrigin, TerminalHookRelayOpen};
    let fixture = Fixture::new();
    let mut owner = fixture.owner(None);
    fixture.bind(&mut owner, "ssh:leases", 22222);
    let sha = "a".repeat(64);
    let state = "/home/tester/.bigbud/agent/runtimes/g-1";
    let runtime = AgentRuntime {
        generation: "g-1".into(),
        version: "0.9.0".into(),
        build_digest: "build:abc".into(),
        target_triple: "aarch64-unknown-linux-gnu".into(),
        binary_path: format!("/home/tester/.bigbud/agent/bin/0.9.0/{sha}/bigbud-remote-agent"),
        sha256: sha,
        state_path: state.into(),
        socket_path: format!("{state}/supervisor.sock"),
        log_path: format!("{state}/supervisor.log"),
        origin: AgentRuntimeOrigin::Managed.into(),
    };
    owner.prepare_terminal(request("/home/tester")).unwrap();
    owner
        .open_terminal_hook_relay(TerminalHookRelayOpen { lease: vec![7; 32] })
        .unwrap();
    let scoped = crate::v1::AgentScopedWorkspace {
        runtime: Some(runtime.clone()),
        registry_sha256: "a".repeat(64),
    };
    let helper = Box::new(crate::v1::AgentTerminalHelper {
        ensure_running: true,
        runtime: Some(runtime.clone()),
    });
    for (normal, dedicated, terminal_helper) in [
        (None, None, None),
        (Some(runtime.clone()), Some(scoped.clone()), None),
        (None, Some(crate::v1::AgentScopedWorkspace::default()), None),
        (None, None, Some(Box::default())),
        (Some(runtime.clone()), None, Some(helper.clone())),
        (None, Some(scoped.clone()), Some(helper.clone())),
        (
            Some(runtime.clone()),
            Some(scoped.clone()),
            Some(helper.clone()),
        ),
    ] {
        assert!(matches!(
            owner.open_agent_proxy_lease(AgentProxyLeaseOpen {
                lease: vec![9; 32],
                runtime: normal,
                scoped_workspace: dedicated,
                terminal_helper,
            }),
            Err(crate::v1::ErrorCode::InvalidOperands)
        ));
    }
    owner
        .open_agent_proxy_lease(AgentProxyLeaseOpen {
            lease: vec![10; 32],
            terminal_helper: Some(helper),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(owner.master_sessions_in_use(), 3);
    owner.observe_agent_proxy_lease(&[10; 32], true).unwrap();
    owner
        .open_agent_proxy_lease(AgentProxyLeaseOpen {
            lease: vec![9; 32],
            runtime: None,
            terminal_helper: None,
            scoped_workspace: Some(scoped),
        })
        .unwrap();
    assert_eq!(owner.master_sessions_in_use(), 3);
    owner.observe_agent_proxy_lease(&[9; 32], true).unwrap();
    owner
        .open_agent_proxy_lease(AgentProxyLeaseOpen {
            lease: vec![8; 32],
            runtime: Some(runtime),
            scoped_workspace: None,
            terminal_helper: None,
        })
        .unwrap();
    assert_eq!(owner.master_sessions_in_use(), 3);
    owner.observe_agent_proxy_lease(&[8; 32], true).unwrap();
    assert_eq!(owner.master_sessions_in_use(), 2);
    owner.observe_terminal_hook_relay(&[7; 32], true).unwrap();
    assert_eq!(owner.master_sessions_in_use(), 1);
    assert!(owner.observe_terminal_hook_relay(&[7; 32], false).is_ok());
    assert!(owner.observe_agent_proxy_lease(&[8; 32], false).is_ok());
}

#[test]
fn a_key_target_never_refuses_for_the_budget() {
    let fixture = Fixture::new();
    let mut owner = fixture.owner(None);
    fixture.bind(&mut owner, "ssh:budget-key", 22225);
    assert!(!owner.shares_one_master());
    for _ in 0..12 {
        owner.prepare_terminal(request("/home/tester")).unwrap();
    }
    assert_eq!(owner.admit_master_session(ErrorCode::SessionQuota), Ok(()));
}
