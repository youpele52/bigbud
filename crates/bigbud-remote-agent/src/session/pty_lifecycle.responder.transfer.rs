//! The query responder's state across an in-place upgrade: exactly one side still answers each
//! query, including one printed just before the switch.

use bigbud_protocol::handoff as wire;

use super::{RECENT_QUERIES, Responder, Seen};
use crate::terminal_screen::{DetectedQuery, ModeState, ReplyContext};

fn color_to_wire([red, green, blue]: [u8; 3]) -> u32 {
    u32::from_be_bytes([0, red, green, blue])
}

fn color_from_wire(value: u32) -> [u8; 3] {
    let [_, red, green, blue] = value.to_be_bytes();
    [red, green, blue]
}

fn seen_to_wire(seen: &Seen) -> wire::SeenQuery {
    use wire::seen_query::Kind;
    let mut out = wire::SeenQuery {
        sequence: seen.sequence,
        answered: seen.answered,
        ..Default::default()
    };
    let kind = match seen.query {
        DetectedQuery::PrimaryDeviceAttributes => Kind::PrimaryDeviceAttributes,
        DetectedQuery::DeviceStatus => Kind::DeviceStatus,
        DetectedQuery::CursorPosition { row, col } => {
            out.row = u32::from(row);
            out.col = u32::from(col);
            Kind::CursorPosition
        }
        DetectedQuery::ForegroundColor => Kind::ForegroundColor,
        DetectedQuery::BackgroundColor => Kind::BackgroundColor,
        DetectedQuery::ModeStatus {
            private,
            mode,
            state,
        } => {
            out.private = private;
            out.mode = u32::from(mode);
            out.mode_set = state == ModeState::Set;
            Kind::ModeStatus
        }
    };
    out.kind = kind.into();
    out
}

/// `None` for a query kind this build does not know; it then goes unanswered.
fn seen_from_wire(seen: &wire::SeenQuery) -> Option<Seen> {
    use wire::seen_query::Kind;
    let narrow = |value: u32| u16::try_from(value).ok();
    let query = match seen.kind() {
        Kind::Unspecified => return None,
        Kind::PrimaryDeviceAttributes => DetectedQuery::PrimaryDeviceAttributes,
        Kind::DeviceStatus => DetectedQuery::DeviceStatus,
        Kind::CursorPosition => DetectedQuery::CursorPosition {
            row: narrow(seen.row)?,
            col: narrow(seen.col)?,
        },
        Kind::ForegroundColor => DetectedQuery::ForegroundColor,
        Kind::BackgroundColor => DetectedQuery::BackgroundColor,
        Kind::ModeStatus => DetectedQuery::ModeStatus {
            private: seen.private,
            mode: narrow(seen.mode)?,
            state: if seen.mode_set {
                ModeState::Set
            } else {
                ModeState::Reset
            },
        },
    };
    Some(Seen {
        sequence: seen.sequence,
        query,
        answered: seen.answered,
    })
}

impl Responder {
    /// `None` while an attach is being decided: who answers is not known yet.
    pub(crate) fn export(&self) -> Option<wire::Responder> {
        (self.pending_attaches == 0).then(|| wire::Responder {
            answer_after: self.answer_after,
            stopped: self.stopped,
            foreground: self.context.foreground.map(color_to_wire),
            background: self.context.background.map(color_to_wire),
            recent: self.recent.iter().map(seen_to_wire).collect(),
        })
    }

    pub(crate) fn adopt(responder: &wire::Responder) -> Self {
        Self {
            answer_after: responder.answer_after,
            pending_attaches: 0,
            pending: Vec::new(),
            recent: responder
                .recent
                .iter()
                .filter_map(seen_from_wire)
                .take(RECENT_QUERIES)
                .collect(),
            context: ReplyContext {
                foreground: responder.foreground.map(color_from_wire),
                background: responder.background.map(color_from_wire),
            },
            stopped: responder.stopped,
        }
    }
}

#[cfg(test)]
#[path = "pty_lifecycle.responder.transfer.tests.rs"]
mod tests;
