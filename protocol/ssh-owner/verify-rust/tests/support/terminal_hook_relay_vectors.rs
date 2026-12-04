//! Direct SSH terminal hook relay lease vectors (Request 230–232, Reply 121),
//! and a terminal prepare carrying the relay env file (field 7).

use std::collections::BTreeMap;

use super::{assert_frame, reply, request, v1};
use v1::{reply::Outcome, request::Operation};

pub(super) fn verify(values: &mut BTreeMap<&str, Vec<u8>>) {
    let lease = vec![94; 32];
    assert_frame(
        values,
        "terminal_hook_relay_open",
        request(Operation::TerminalHookRelayOpen(
            v1::TerminalHookRelayOpen {
                lease: lease.clone(),
            },
        )),
    );
    assert_frame(
        values,
        "terminal_hook_relay_status",
        request(Operation::TerminalHookRelayStatus(
            v1::TerminalHookRelayLease {
                lease: lease.clone(),
            },
        )),
    );
    assert_frame(
        values,
        "terminal_hook_relay_close",
        request(Operation::TerminalHookRelayClose(
            v1::TerminalHookRelayLease {
                lease: lease.clone(),
            },
        )),
    );
    assert_frame(
        values,
        "terminal_hook_relay_listening",
        reply(Outcome::TerminalHookRelay(v1::TerminalHookRelayState {
            lease: lease.clone(),
            phase: v1::TerminalHookRelayPhase::Listening.into(),
            socket_path: Some("/tmp/bigbud-oc1-0123456789abcdef/s".into()),
            exit_code: None,
        })),
    );
    assert_frame(
        values,
        "terminal_hook_relay_exited",
        reply(Outcome::TerminalHookRelay(v1::TerminalHookRelayState {
            lease,
            phase: v1::TerminalHookRelayPhase::Exited.into(),
            socket_path: None,
            exit_code: Some(0),
        })),
    );
    assert_frame(
        values,
        "terminal_prepare_hook_env_file",
        request(Operation::PrepareTerminal(v1::PrepareTerminal {
            cwd: "/home/tester/work".into(),
            thread_id: "thread".into(),
            terminal_id: "terminal".into(),
            cols: 80,
            rows: 24,
            shell: None,
            hook_env_file: Some("/home/tester/.bigbud/agent/run/hooks/p-1.env".into()),
        })),
    );
}
