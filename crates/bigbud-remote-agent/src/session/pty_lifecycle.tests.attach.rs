use super::fixture::Host;
use bigbud_protocol::v1::{PtyAttachRequest, frame::Payload};
use std::sync::Arc;
use std::time::Instant;

#[test]
fn replay_is_frozen_before_unlock_but_copies_bytes_only_on_demand() {
    let mut host = Host::new(false);
    host.create(host.request("freeze", true, "/bin/sleep", &["60"]));
    let owner = host.lifecycle("freeze");
    let handle = owner.handle();
    let first = handle.append_output(b"first".to_vec()).unwrap();
    handle.append_output(b"second".to_vec()).unwrap();
    let request = PtyAttachRequest {
        pty_id: host.id("freeze"),
        request_id: "attach".to_owned(),
        after_sequence: 0,
    };
    let expected = host
        .session
        .lock()
        .unwrap()
        .handle_pty_attach(request.clone())
        .unwrap();
    let before = Arc::strong_count(&first.bytes);
    let (header, replay) = host
        .session
        .lock()
        .unwrap()
        .prepare_pty_replay(request.clone())
        .unwrap();
    assert_eq!(Arc::strong_count(&first.bytes), before + 1);
    handle.acknowledge(2).unwrap();
    handle.append_output(b"later".to_vec()).unwrap();
    let actual = std::iter::once(header).chain(replay).collect::<Vec<_>>();
    assert_eq!(expected, actual);
    assert_eq!(actual.len(), 3);
    assert!(
        matches!(&actual[1].payload, Some(Payload::PtyOutput(out)) if out.sequence == 1 && out.bytes == b"first")
    );
    assert!(
        matches!(&actual[2].payload, Some(Payload::PtyOutput(out)) if out.sequence == 2 && out.bytes == b"second")
    );
    assert_eq!(Arc::strong_count(&first.bytes), 1);
    let mut session = host.session.lock().unwrap();
    let (gap, mut empty) = session.prepare_pty_replay(request.clone()).unwrap();
    assert!(
        matches!(gap.payload, Some(Payload::PtyAttachResponse(r)) if r.replay_gap && r.first_retained_sequence == 3)
    );
    assert!(empty.next().is_none());
    let (fresh, mut suffix) = session
        .prepare_pty_replay(PtyAttachRequest {
            after_sequence: 2,
            ..request
        })
        .unwrap();
    assert!(
        matches!(fresh.payload, Some(Payload::PtyAttachResponse(r)) if !r.replay_gap && r.next_sequence == 4)
    );
    assert!(
        matches!(suffix.next().unwrap().payload, Some(Payload::PtyOutput(out)) if out.sequence == 3 && out.bytes == b"later")
    );
    assert!(suffix.next().is_none());
}

#[test]
#[ignore = "release diagnostic: eager and paced replay under the same session mutex"]
fn measure_pty_attach_lock() {
    let mut host = Host::new(false);
    let mut create = host.request("measure", false, "/bin/sleep", &["60"]);
    create.screen_scrollback_rows = 0;
    host.create(create);
    let request = PtyAttachRequest {
        pty_id: host.id("measure"),
        request_id: "attach".to_owned(),
        after_sequence: 0,
    };
    let handle = host
        .session
        .lock()
        .unwrap()
        .pty_operation_handle(&request.pty_id)
        .unwrap();
    for i in 0..64 {
        handle.append_output(vec![i; 65536]).unwrap();
    }
    for (name, cursor) in [
        ("full", 0),
        ("screen-sized", 60),
        ("tail", 63),
        ("idle", 64),
    ] {
        let mut samples = [Vec::new(), Vec::new()];
        for round in 0..32 {
            for version in [round % 2, 1 - round % 2] {
                let mut req = request.clone();
                req.after_sequence = cursor;
                let mut session = host.session.lock().unwrap();
                let start = Instant::now();
                let (locked, bytes) = if version == 0 {
                    let frames = session.handle_pty_attach(req).unwrap();
                    drop(session);
                    (start.elapsed(), count(frames.into_iter()))
                } else {
                    let (header, chunks) = session.prepare_pty_replay(req).unwrap();
                    let headers = vec![header];
                    drop(session);
                    (start.elapsed(), count(headers.into_iter().chain(chunks)))
                };
                assert_eq!(bytes, (64 - cursor) * 65536);
                samples[version].push((locked.as_nanos(), start.elapsed().as_nanos()));
            }
        }
        eprintln!("{name} lock/total ns: {samples:?}");
    }
}

fn count(frames: impl Iterator<Item = bigbud_protocol::v1::Frame>) -> u64 {
    frames
        .map(|frame| match std::hint::black_box(frame).payload {
            Some(Payload::PtyOutput(chunk)) => chunk.bytes.len() as u64,
            _ => 0,
        })
        .sum()
}
