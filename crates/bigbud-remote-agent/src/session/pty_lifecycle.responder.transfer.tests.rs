use std::sync::Mutex;

use super::super::ReplySink;
use super::*;

#[derive(Default)]
struct Replies(Mutex<Vec<Vec<u8>>>);

impl ReplySink for Replies {
    fn write_reply(&self, bytes: &[u8]) {
        self.0.lock().unwrap().push(bytes.to_vec());
    }
}

const QUERIES: [DetectedQuery; 6] = [
    DetectedQuery::PrimaryDeviceAttributes,
    DetectedQuery::DeviceStatus,
    DetectedQuery::CursorPosition { row: 3, col: 70 },
    DetectedQuery::ForegroundColor,
    DetectedQuery::BackgroundColor,
    DetectedQuery::ModeStatus {
        private: true,
        mode: 2004,
        state: ModeState::Set,
    },
];

/// What the host sends for output 5 when its view turns out to have stopped at 4.
fn late_answers(responder: &mut Responder) -> Vec<Vec<u8>> {
    let replies = Replies::default();
    responder.detach(&replies, 4);
    replies.0.into_inner().unwrap()
}

#[test]
fn a_query_seen_before_the_switch_is_answered_once_by_the_right_side() {
    let silent = Replies::default();
    let mut before = Responder {
        context: ReplyContext {
            foreground: Some([1, 2, 3]),
            background: Some([250, 251, 252]),
        },
        ..Responder::default()
    };
    before.observe(&silent, 5, &QUERIES);
    let saved = before.export().unwrap();
    let mut after = Responder::adopt(&saved);
    let expected = late_answers(&mut before);
    assert_eq!(expected.len(), QUERIES.len());
    assert_eq!(late_answers(&mut after), expected);
    // Answered queries stay answered after another switch.
    let mut again = Responder::adopt(&after.export().unwrap());
    assert!(late_answers(&mut again).is_empty());
}

#[test]
fn an_undecided_attach_cannot_be_saved() {
    let mut responder = Responder::default();
    responder.begin_attach();
    assert!(responder.export().is_none());
}
