use super::*;
use crate::LINK_REPORT_PROTOCOL_MINOR;

const TIMING: LinkTiming = LinkTiming {
    heartbeat_interval_ms: 5_000,
    suspect_after_ms: 15_000,
    reconnect_after_ms: 20_000,
};

fn frame(payload: v1::frame::Payload) -> v1::Frame {
    v1::Frame {
        payload: Some(payload),
    }
}

fn hello(protocol_minor: u32) -> v1::Frame {
    frame(v1::frame::Payload::ClientHello(v1::ClientHello {
        protocol_major: PROTOCOL_MAJOR,
        protocol_minor,
        client_instance_id: "server-epoch-1".to_owned(),
        requested_limits: None,
    }))
}

fn attach() -> v1::Frame {
    frame(v1::frame::Payload::AttachConsumer(v1::AttachConsumer {
        consumer_id: "main".to_owned(),
        consumer_generation: 1,
        server_epoch: "server-epoch-1".to_owned(),
        applied_sequence: 0,
    }))
}

fn heartbeat() -> v1::Frame {
    frame(v1::frame::Payload::Heartbeat(v1::Heartbeat {
        monotonic_millis: 1,
        suspended_millis: 0,
    }))
}

fn snapshot_link(frame: Option<v1::Frame>) -> Option<(v1::LinkState, usize)> {
    match frame?.payload? {
        v1::frame::Payload::MetricsSnapshot(snapshot) => {
            Some((snapshot.link_state(), snapshot.consumers.len()))
        }
        _ => None,
    }
}

fn attached_session(protocol_minor: u32) -> (OwnerSession, Supervisor) {
    let limits = Limits::default();
    let mut session = OwnerSession::new(limits, "supervisor-1".to_owned()).with_link_timing(TIMING);
    let mut supervisor = Supervisor::new(limits);
    session
        .handle_frame(&mut supervisor, hello(protocol_minor), 0)
        .unwrap();
    assert!(matches!(
        session.link_state(),
        ConnectionState::CatchingUp { server_epoch } if server_epoch == "server-epoch-1"
    ));
    session.handle_frame(&mut supervisor, attach(), 0).unwrap();
    assert!(matches!(session.link_state(), ConnectionState::Live { .. }));
    (session, supervisor)
}

fn tick_until(session: &mut OwnerSession, supervisor: &Supervisor, from: u64, to: u64) {
    for now_ms in (from..to).step_by(100) {
        let _action = session.tick_link(now_ms);
        let _report = session.link_report(supervisor, now_ms);
    }
}

#[test]
fn metrics_snapshot_reports_owner_link_state() {
    let (mut session, mut supervisor) = attached_session(PROTOCOL_MINOR);
    let request = frame(v1::frame::Payload::MetricsSnapshot(
        v1::MetricsSnapshot::default(),
    ));
    let result = session
        .handle_frame(&mut supervisor, request, 2_500)
        .unwrap();
    let Some(v1::frame::Payload::MetricsSnapshot(snapshot)) = result
        .responses
        .into_iter()
        .next()
        .and_then(|frame| frame.payload)
    else {
        panic!("metrics request did not return a snapshot");
    };
    assert_eq!(snapshot.link_state(), v1::LinkState::Live);
    assert_eq!(snapshot.link_silence_ms, 0);
    assert_eq!(snapshot.consumers.len(), 1);
}

#[test]
fn silent_owner_gets_suspect_then_reconnect_and_recovers_on_heartbeat() {
    let (mut session, mut supervisor) = attached_session(PROTOCOL_MINOR);
    tick_until(&mut session, &supervisor, 100, 15_000);
    let _action = session.tick_link(15_000);
    let suspect = snapshot_link(session.link_report(&supervisor, 15_000));
    assert_eq!(suspect, Some((v1::LinkState::Suspect, 1)));

    let recovered = session
        .handle_frame(&mut supervisor, heartbeat(), 15_050)
        .unwrap();
    assert!(matches!(
        recovered
            .responses
            .first()
            .and_then(|frame| frame.payload.as_ref()),
        Some(v1::frame::Payload::Heartbeat(_))
    ));
    let live = snapshot_link(session.link_report(&supervisor, 15_050));
    assert_eq!(live, Some((v1::LinkState::Live, 1)));

    tick_until(&mut session, &supervisor, 15_100, 35_050);
    assert_eq!(session.tick_link(35_050), ConnectionAction::ForceReconnect);
    let reconnect = snapshot_link(session.link_report(&supervisor, 35_050));
    assert_eq!(reconnect, Some((v1::LinkState::Reconnecting, 1)));
}

#[test]
fn pre_1_5_owner_link_is_tracked_but_never_pushed() {
    let (mut session, supervisor) = attached_session(LINK_REPORT_PROTOCOL_MINOR - 1);
    for now_ms in (100..=20_000).step_by(100) {
        let _action = session.tick_link(now_ms);
        assert_eq!(session.link_report(&supervisor, now_ms), None);
    }
    assert!(matches!(
        session.link_state(),
        ConnectionState::Reconnecting { .. }
    ));
}

#[test]
fn shutdown_marks_the_link_shutting_down() {
    let (mut session, mut supervisor) = attached_session(PROTOCOL_MINOR);
    let shutdown = frame(v1::frame::Payload::Shutdown(v1::Shutdown {
        reason: "server_shutdown".to_owned(),
    }));
    assert!(
        session
            .handle_frame(&mut supervisor, shutdown, 10)
            .unwrap()
            .close
    );
    assert_eq!(session.link_state(), &ConnectionState::ShuttingDown);
}
