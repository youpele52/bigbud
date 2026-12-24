//! Which roles advertise `terminal.shell-integration` (terminal command suggestions plan, 6b).
use super::*;

fn shell_integration(session: &mut AgentSession) -> Vec<(u32, u32)> {
    let Ok(v1::Frame {
        payload: Some(v1::frame::Payload::AgentHello(hello)),
    }) = session.handle(test_helpers::hello())
    else {
        panic!("expected agent hello");
    };
    hello
        .capabilities
        .iter()
        .filter(|cap| cap.name == crate::SHELL_INTEGRATION_CAPABILITY)
        .map(|cap| (cap.major, cap.minor))
        .collect()
}

fn expected_for_managed_agent() -> Vec<(u32, u32)> {
    if cfg!(unix) { vec![(1, 0)] } else { Vec::new() }
}

#[test]
fn managed_remote_agents_advertise_shell_integration_on_unix() {
    let mut stdio = AgentSession::with_epoch("shell-integration-stdio");
    assert_eq!(shell_integration(&mut stdio), expected_for_managed_agent());

    let mut remote_host = AgentSession::with_epoch("shell-integration-remote-host");
    let _host = remote_host.enable_terminal_host(None, HostOptions::default());
    assert_eq!(
        shell_integration(&mut remote_host),
        expected_for_managed_agent()
    );
}

#[test]
fn the_local_desktop_host_never_advertises_shell_integration() {
    let mut local = AgentSession::with_epoch("shell-integration-local-host");
    let _host = local.enable_terminal_host(
        None,
        HostOptions {
            local_desktop_host: true,
            ..HostOptions::default()
        },
    );
    assert!(shell_integration(&mut local).is_empty());
}

#[test]
fn the_terminal_helper_never_advertises_shell_integration() {
    let mut helper = AgentSession::with_epoch("shell-integration-helper");
    let _host = helper.enable_terminal_host(
        None,
        HostOptions {
            terminal_helper: true,
            ..HostOptions::default()
        },
    );
    assert!(shell_integration(&mut helper).is_empty());
}
