//! Saved-host validation and host-wide state; `tests/terminal_host_upgrade.rs` replaces a real
//! host around running shells.

use super::*;
use wire::terminal::{LaunchUnknown, State};

fn terminal() -> wire::Terminal {
    wire::Terminal {
        id: "pty".to_owned(),
        pid: 4242,
        state: State::Running.into(),
        launch: LaunchUnknown::ChannelClosed.into(),
        next_sequence: 3,
        first_retained_sequence: 1,
        retention_bytes: 1024,
        output: vec![b"one".to_vec(), b"two".to_vec()],
        master_fd: Some(9),
        input: Some(wire::Input {
            high_water: 1,
            records: vec![wire::InputRecord {
                sequence: 1,
                digest: vec![7; 32],
                outcome: Some(wire::InputOutcome {
                    kind: wire::input_outcome::Kind::Written.into(),
                    written: 4,
                }),
                age_ms: 10,
            }],
            ..Default::default()
        }),
        lifecycle: Some(wire::Lifecycle {
            cols: 80,
            rows: 24,
            activity: Some(wire::Activity::default()),
            responder: Some(wire::Responder::default()),
            ..Default::default()
        }),
        ..Default::default()
    }
}

fn host(terminal: wire::Terminal) -> HostHandoff {
    HostHandoff {
        format: HANDOFF_FORMAT,
        agent_epoch: "epoch".to_owned(),
        listener_fd: 8,
        terminals: vec![terminal],
        ..Default::default()
    }
}

type Change = fn(&mut wire::Terminal);

#[test]
fn a_complete_record_is_accepted() {
    let decoded = DecodedHost::decode(host(terminal())).ok().unwrap();
    assert_eq!(decoded.master_fds(), [Some(9)]);
    assert_eq!((decoded.epoch(), decoded.listener_fd()), ("epoch", 8));
}

#[test]
fn anything_this_build_does_not_understand_is_refused_before_the_switch() {
    let newer = HostHandoff {
        format: HANDOFF_FORMAT + 1,
        ..host(terminal())
    };
    assert!(DecodedHost::decode(newer).is_err());
    let changes: [(&str, Change); 11] = [
        ("unknown state", |t| t.state = 99),
        ("unknown launch", |t| t.launch = 99),
        ("no process", |t| t.pid = 0),
        ("running without a descriptor", |t| t.master_fd = None),
        ("ended with a descriptor", |t| {
            t.state = State::Exited.into()
        }),
        ("missing output", |t| t.next_sequence = 9),
        ("no input record", |t| t.input = None),
        ("short digest", |t| {
            t.input.as_mut().unwrap().records[0].digest.pop();
        }),
        ("unknown input outcome", |t| {
            t.input.as_mut().unwrap().records[0].outcome = None;
        }),
        ("no responder", |t| {
            t.lifecycle.as_mut().unwrap().responder = None;
        }),
        ("damaged screen", |t| {
            t.lifecycle.as_mut().unwrap().screen = Some(b"not a screen".to_vec());
        }),
    ];
    for (name, change) in changes {
        let mut changed = terminal();
        change(&mut changed);
        assert!(DecodedHost::decode(host(changed)).is_err(), "{name}");
    }
}

#[test]
fn settings_notices_and_the_orphan_clock_continue() {
    let root = std::env::temp_dir().join(format!("bigbud-upgrade-{}", std::process::id()));
    let _stale = std::fs::remove_dir_all(&root);
    crate::state::AgentState::open(&root).unwrap();
    let options = || HostOptions {
        local_desktop_host: true,
        ..HostOptions::default()
    };
    let before = HostLifecycle::new("epoch", Some(&root), options());
    let mut policy = before.apply_policy(None);
    policy.idle_close_ms = policy.idle_close_ms.saturating_mul(2);
    policy.revision = 5;
    assert_eq!(before.apply_policy(Some(&policy)), policy);
    before.notice("pty", "memory-pressure", 7);
    before.notice("pty", "memory-pressure", 8);
    let mut saved = HostHandoff::default();
    before.export(&mut saved);
    let since = saved.orphaned_since_ms;
    drop(before);

    let after = HostLifecycle::resume("epoch", &root, options(), &saved);
    after.notice("pty", "memory-pressure", 9);
    let mut again = HostHandoff::default();
    after.export(&mut again);
    let carried = decode_message::<v1::HostPolicy>(&again.host_policy);
    assert_eq!(carried, Some(policy));
    assert_eq!(again.next_notice_id, saved.next_notice_id + 1);
    assert_eq!(again.notices[..2], saved.notices[..]);
    assert_eq!(again.orphaned_since_ms, since);
    drop(after);
    std::fs::remove_dir_all(root).unwrap();
}
