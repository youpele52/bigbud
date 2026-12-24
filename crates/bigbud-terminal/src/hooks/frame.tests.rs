use super::*;

#[test]
fn normalized_facts_round_trip_without_provider_payload() {
    for fact in [
        Fact::Started { turn: 1 },
        Fact::ApprovalRequested {
            turn: 2,
            request: 3,
        },
        Fact::ApprovalResolved {
            turn: 2,
            request: 3,
        },
        Fact::QuestionRequested {
            turn: 2,
            request: 4,
        },
        Fact::QuestionResolved {
            turn: 2,
            request: 4,
        },
        Fact::Completed { turn: 4 },
        Fact::Failed { turn: 5 },
        Fact::Interrupted { turn: 6 },
        Fact::Exited,
        Fact::Observed,
        Fact::Degraded,
    ] {
        let frame = Frame { launch: 123, fact };
        let mut bytes = Vec::new();
        assert!(frame.write_to(&mut bytes).is_ok());
        assert_eq!(bytes.len(), FRAME_BYTES);
        assert_eq!(Frame::read_from(bytes.as_slice()).ok(), Some(frame));
    }
}

#[test]
fn rejects_partial_and_unknown_frames() {
    assert_eq!(
        Frame::read_from(&[VERSION, 1][..]).err().map(|e| e.kind()),
        Some(io::ErrorKind::UnexpectedEof)
    );
    assert_eq!(
        Frame::read_from(&[255; FRAME_BYTES][..])
            .err()
            .map(|e| e.kind()),
        Some(io::ErrorKind::InvalidData)
    );
}
