use super::*;

const TIMING: LinkTiming = LinkTiming {
    heartbeat_interval_ms: 5_000,
    suspect_after_ms: 15_000,
    reconnect_after_ms: 20_000,
};

fn live_link(owner_minor: u32) -> OwnerLink {
    let mut link = OwnerLink::new(TIMING);
    link.handshake("epoch-1".to_owned(), owner_minor, 0);
    link.observe_responses(
        &[v1::Frame {
            payload: Some(v1::frame::Payload::ConsumerAttached(
                v1::ConsumerAttached::default(),
            )),
        }],
        0,
    );
    link
}

fn reported_state(frame: Option<v1::Frame>) -> Option<(v1::LinkState, u64)> {
    match frame?.payload? {
        v1::frame::Payload::MetricsSnapshot(snapshot) => {
            Some((snapshot.link_state(), snapshot.link_silence_ms))
        }
        _ => None,
    }
}

fn report(link: &mut OwnerLink, now_ms: u64) -> Option<(v1::LinkState, u64)> {
    reported_state(link.report(v1::MetricsSnapshot::default, now_ms))
}

#[test]
fn handshake_catches_up_on_attach_without_reporting() {
    let mut link = OwnerLink::new(TIMING);
    link.handshake("epoch-1".to_owned(), LINK_REPORT_PROTOCOL_MINOR, 0);
    assert!(matches!(link.state(), ConnectionState::CatchingUp { .. }));
    assert_eq!(report(&mut link, 0), None);
    let mut link = live_link(LINK_REPORT_PROTOCOL_MINOR);
    assert!(matches!(link.state(), ConnectionState::Live { .. }));
    assert_eq!(report(&mut link, 0), None);
}

#[test]
fn owner_silence_reports_heartbeat_suspect_then_reconnect() {
    let mut link = live_link(LINK_REPORT_PROTOCOL_MINOR);
    assert_eq!(link.tick(4_900), ConnectionAction::None);
    assert_eq!(link.tick(5_000), ConnectionAction::SendHeartbeat);
    assert_eq!(report(&mut link, 5_000), Some((v1::LinkState::Live, 5_000)));
    for now_ms in (5_100..15_000).step_by(100) {
        let _action = link.tick(now_ms);
        let _report = report(&mut link, now_ms);
    }
    let _action = link.tick(15_000);
    assert_eq!(
        report(&mut link, 15_000),
        Some((v1::LinkState::Suspect, 15_000))
    );
    assert_eq!(report(&mut link, 15_000), None);
    for now_ms in (15_100..20_000).step_by(100) {
        let _action = link.tick(now_ms);
        let _report = report(&mut link, now_ms);
    }
    assert_eq!(link.tick(20_000), ConnectionAction::ForceReconnect);
    assert_eq!(
        report(&mut link, 20_000),
        Some((v1::LinkState::Reconnecting, 20_000))
    );
}

#[test]
fn owner_frame_recovers_suspect_and_reconnecting_links() {
    let mut link = live_link(LINK_REPORT_PROTOCOL_MINOR);
    let _action = link.tick(15_000);
    assert_eq!(
        report(&mut link, 15_000),
        Some((v1::LinkState::Suspect, 15_000))
    );
    link.observe_owner_frame(15_500);
    assert_eq!(report(&mut link, 15_500), Some((v1::LinkState::Live, 0)));

    for now_ms in (15_600..=35_500).step_by(100) {
        let _action = link.tick(now_ms);
    }
    assert!(matches!(link.state(), ConnectionState::Reconnecting { .. }));
    let _report = report(&mut link, 35_500);
    link.observe_owner_frame(36_000);
    assert!(matches!(link.state(), ConnectionState::Live { .. }));
    assert_eq!(report(&mut link, 36_000), Some((v1::LinkState::Live, 0)));
}

#[test]
fn owner_heartbeats_keep_the_link_quiet() {
    let mut link = live_link(LINK_REPORT_PROTOCOL_MINOR);
    let heartbeat = [v1::Frame {
        payload: Some(v1::frame::Payload::Heartbeat(v1::Heartbeat::default())),
    }];
    for now_ms in (0..60_000).step_by(100) {
        if now_ms % 4_000 == 0 {
            link.observe_owner_frame(now_ms);
            link.observe_responses(&heartbeat, now_ms);
        }
        assert_eq!(link.tick(now_ms), ConnectionAction::None);
        assert_eq!(report(&mut link, now_ms), None);
    }
}

#[test]
fn a_supervisor_stall_is_not_owner_silence() {
    let mut link = live_link(LINK_REPORT_PROTOCOL_MINOR);
    let _action = link.tick(1_000);
    assert_eq!(link.tick(61_000), ConnectionAction::None);
    assert!(matches!(link.state(), ConnectionState::Live { .. }));
}

#[test]
fn older_owners_never_receive_pushed_snapshots() {
    let mut link = live_link(LINK_REPORT_PROTOCOL_MINOR - 1);
    for now_ms in (100..=20_000).step_by(100) {
        let _action = link.tick(now_ms);
        assert_eq!(report(&mut link, now_ms), None);
    }
    assert!(matches!(link.state(), ConnectionState::Reconnecting { .. }));
    let mut snapshot = v1::MetricsSnapshot::default();
    link.annotate(&mut snapshot, 20_000);
    assert_eq!(snapshot.link_state(), v1::LinkState::Reconnecting);
}

#[test]
fn overload_requires_bootstrap_until_the_consumer_is_reattached() {
    let mut link = live_link(LINK_REPORT_PROTOCOL_MINOR);
    link.observe_responses(
        &[v1::Frame {
            payload: Some(v1::frame::Payload::RecoveryRequired(v1::RecoveryRequired {
                kind: v1::RecoveryKind::Overload as i32,
                ..v1::RecoveryRequired::default()
            })),
        }],
        10,
    );
    assert!(matches!(
        link.state(),
        ConnectionState::BootstrapRequired { .. }
    ));
    link.observe_responses(
        &[v1::Frame {
            payload: Some(v1::frame::Payload::BaselineInstalled(
                v1::BaselineInstalled::default(),
            )),
        }],
        20,
    );
    assert!(matches!(link.state(), ConnectionState::Live { .. }));
}

#[test]
fn shutdown_is_reported_in_metrics() {
    let mut link = live_link(LINK_REPORT_PROTOCOL_MINOR);
    link.shutdown();
    let mut snapshot = v1::MetricsSnapshot::default();
    link.annotate(&mut snapshot, 100);
    assert_eq!(snapshot.link_state(), v1::LinkState::ShuttingDown);
}
