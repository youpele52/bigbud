//! Model API: queries and replies, snapshot caps and trimming, checkpoints, memory estimate.

use super::super::grid::Color;
use super::super::{
    CheckpointError, DetectedQuery, ExclusionKind, Fidelity, ModeState, ReplyContext, ScreenError,
    ScreenModel, SnapshotError, SnapshotLimits, query_reply,
};
use super::corpus::restore_from_snapshot;
use super::dump::{diff, dump};

fn model(cols: u16, rows: u16) -> ScreenModel {
    ScreenModel::new(cols, rows, 1_000).expect("model")
}

#[test]
fn background_runs_match_bytewise_feeds_at_wraps_controls_and_margins() {
    for cols in [7, 8, 9, 16, 80] {
        let mut batched = model(cols, 5);
        let mut bytewise = model(cols, 5);
        for input in [
            "\x1b[44m\x1b[2;4r\x1b[4;1H",
            "abcdefghABCDEFGH 0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
            "\x1b[6n\r\n12345678\twith tabs\x08!\r\n",
            "first row\r\nsecond row\r\nthird row\r\nfourth row\r\n",
            "12345678界abcdefghi🌱jklmnopqr\x1b[6n",
            "\x1b[0m\x1b[6n",
        ] {
            let events = batched.feed(input.as_bytes());
            let expected = input
                .as_bytes()
                .chunks(1)
                .flat_map(|byte| bytewise.feed(byte).queries)
                .collect::<Vec<_>>();
            assert_eq!(events.queries, expected, "{cols} columns: {input:?}");
            let limits = SnapshotLimits::default();
            assert_eq!(
                batched.snapshot(&limits),
                bytewise.snapshot(&limits),
                "{cols} columns: {input:?}"
            );
        }
    }
}

#[test]
fn invalid_lead_before_background_ascii_still_repairs_bottom_wrap() {
    let input = b"\xc2\xc2abcdefgh";
    // Invalid bytes print nothing, like xterm.js's decoder.
    // Column 1 fits the eight printable bytes; column 3 forces a bottom-row wrap.
    for col in [1, 3] {
        for split in 0..=input.len() {
            let mut batched = model(9, 3);
            let mut bytewise = model(9, 3);
            for screen in [&mut batched, &mut bytewise] {
                let _ = screen.feed(format!("\x1b[44m\x1b[3;{col}H").as_bytes());
            }
            let (left, right) = input.split_at(split);
            let _ = batched.feed(left);
            let _ = batched.feed(right);
            for byte in input.chunks(1) {
                let _ = bytewise.feed(byte);
            }
            let limits = SnapshotLimits::default();
            assert_eq!(
                batched.snapshot(&limits),
                bytewise.snapshot(&limits),
                "column {col}, split {split}"
            );
            let buffer = batched.screen.active();
            assert_eq!(buffer.history_len(), usize::from(col == 3));
            if col == 3 {
                assert_eq!(buffer.line(2).unwrap().cell(8).bg(), Color::Idx(4));
            }
        }
    }
}

#[test]
fn detects_the_bounded_query_set_with_state_captured_in_order() {
    let mut screen = model(20, 5);
    let output = screen.feed(
        concat!(
            "\x1b[c\x1b[0c\x1b[>c\x1b[5n\x1b[3;7H\x1b[6n\x1b[1;1H",
            "\x1b]10;?\x07\x1b]11;?\x1b\\\x1b]10;?;?\x07\x1b]52;c;?\x07\x1b[21t",
            "\x1b[?1$p\x1b[4$p\x1b[?2004h\x1b[?2004$p\x1b[?2026$p\x1b[?9999$p",
        )
        .as_bytes(),
    );
    let mode = |private, mode, state| DetectedQuery::ModeStatus {
        private,
        mode,
        state,
    };
    assert_eq!(
        output.queries,
        [
            DetectedQuery::PrimaryDeviceAttributes,
            DetectedQuery::PrimaryDeviceAttributes,
            DetectedQuery::DeviceStatus,
            DetectedQuery::CursorPosition { row: 3, col: 7 },
            DetectedQuery::ForegroundColor,
            DetectedQuery::BackgroundColor,
            DetectedQuery::ForegroundColor,
            DetectedQuery::BackgroundColor,
            mode(true, 1, ModeState::Reset),
            mode(false, 4, ModeState::Reset),
            mode(true, 2004, ModeState::Set),
            mode(true, 2026, ModeState::Reset),
        ]
    );
}

#[test]
fn a_query_split_across_feeds_is_reported_once() {
    let mut screen = model(10, 3);
    assert!(screen.feed(b"ab\x1b[").queries.is_empty());
    assert_eq!(
        screen.feed(b"6n").queries,
        [DetectedQuery::CursorPosition { row: 1, col: 3 }]
    );
}

#[test]
fn replies_match_xterm_js() {
    let context = ReplyContext {
        foreground: Some([0xff, 0x80, 0x00]),
        background: None,
    };
    let reply =
        |query| query_reply(&query, &context).map(|bytes| String::from_utf8(bytes).expect("utf8"));
    assert_eq!(
        reply(DetectedQuery::PrimaryDeviceAttributes).as_deref(),
        Some("\x1b[?1;2c")
    );
    assert_eq!(
        reply(DetectedQuery::DeviceStatus).as_deref(),
        Some("\x1b[0n")
    );
    assert_eq!(
        reply(DetectedQuery::CursorPosition { row: 4, col: 9 }).as_deref(),
        Some("\x1b[4;9R")
    );
    assert_eq!(
        reply(DetectedQuery::ForegroundColor).as_deref(),
        Some("\x1b]10;rgb:ffff/8080/0000\x1b\\")
    );
    assert_eq!(
        reply(DetectedQuery::BackgroundColor),
        None,
        "no theme colour, no reply"
    );
    let status = DetectedQuery::ModeStatus {
        private: true,
        mode: 2004,
        state: ModeState::Set,
    };
    assert_eq!(reply(status).as_deref(), Some("\x1b[?2004;1$y"));
    let ansi = DetectedQuery::ModeStatus {
        private: false,
        mode: 4,
        state: ModeState::Reset,
    };
    assert_eq!(reply(ansi).as_deref(), Some("\x1b[4;2$y"));
}

fn fill(screen: &mut ScreenModel, lines: usize) {
    for line in 0..lines {
        let colour = line % 200 + 16;
        let text = format!("\x1b[38;5;{colour}m{line:06} {}\x1b[m\r\n", "x".repeat(150));
        let _ = screen.feed(text.as_bytes());
    }
}

#[test]
fn caps_trim_oldest_scrollback_and_never_the_screen() {
    let mut screen = model(200, 50);
    fill(&mut screen, 1_100);
    let limits = SnapshotLimits {
        max_utf16_units: 120_000,
        max_utf8_bytes: 100_000,
        max_scrollback_rows: usize::MAX,
    };
    let snapshot = screen.snapshot(&limits).expect("snapshot");
    assert!(snapshot.ansi.len() <= limits.max_utf8_bytes);
    assert!(snapshot.utf16_units <= limits.max_utf16_units);
    assert_eq!(snapshot.utf16_units, snapshot.ansi.encode_utf16().count());
    assert_eq!(snapshot.fidelity.fidelity, Fidelity::Trimmed);
    assert_eq!(
        snapshot.fidelity.trimmed_rows + snapshot.scrollback_rows,
        1_000
    );
    let mut restored = model(200, 50);
    let _ = restored.feed(snapshot.ansi.as_bytes());
    let (ours, theirs) = (dump(&screen), dump(&restored));
    assert_eq!(
        ours.visible, theirs.visible,
        "visible rows are never trimmed"
    );
    let kept = theirs.scrollback.len();
    assert_eq!(
        ours.scrollback.get(ours.scrollback.len() - kept..),
        Some(theirs.scrollback.as_slice())
    );
}

#[test]
fn unicode_snapshot_counts_include_visible_and_alternate_rows_after_trimming() {
    let mut screen = model(80, 10);
    for _ in 0..50 {
        let _ = screen.feed("界🌱abc\r\n".as_bytes());
    }
    for extra in ["", "\x1b[?1049h🌱界"] {
        let _ = screen.feed(extra.as_bytes());
        for rows in [0, 7, 100] {
            let limits = SnapshotLimits {
                max_scrollback_rows: rows,
                ..SnapshotLimits::default()
            };
            let full = screen.snapshot(&limits).expect("full");
            assert_eq!(full.utf16_units, full.ansi.encode_utf16().count());
            let reduced = screen.snapshot(&SnapshotLimits {
                max_utf16_units: full.utf16_units - 1,
                ..limits
            });
            if rows == 0 {
                assert!(matches!(
                    reduced,
                    Err(SnapshotError::VisibleExceedsLimits { .. })
                ));
            } else {
                let trimmed = reduced.expect("one history row can be dropped");
                assert_eq!(trimmed.scrollback_rows + 1, full.scrollback_rows);
                assert_eq!(trimmed.utf16_units, trimmed.ansi.encode_utf16().count());
                assert_eq!(trimmed.alternate_screen, !extra.is_empty());
            }
        }
    }
}

#[test]
fn default_caps_hold_for_a_full_200x50_model() {
    let mut screen = model(200, 50);
    fill(&mut screen, 1_200);
    let snapshot = screen
        .snapshot(&SnapshotLimits::default())
        .expect("snapshot");
    assert!(snapshot.ansi.len() <= 3 * 1024 * 1024);
    assert!(snapshot.utf16_units <= 1_048_576);
    let restored = restore_from_snapshot(&screen);
    let trimmed = snapshot.fidelity.trimmed_rows;
    if trimmed == 0 {
        assert!(diff(&dump(&screen), &dump(&restored)).is_empty());
    }
}

#[test]
fn request_limits_cap_scrollback_and_visible_overflow_is_an_error() {
    let mut screen = model(80, 10);
    fill(&mut screen, 100);
    let limits = SnapshotLimits::from_request(0, 0, 25);
    let snapshot = screen.snapshot(&limits).expect("snapshot");
    assert_eq!(snapshot.scrollback_rows, 25);
    assert_eq!(
        snapshot.fidelity.trimmed_rows, 0,
        "request limits are not cap trimming"
    );
    let tiny = SnapshotLimits {
        max_utf8_bytes: 100,
        ..SnapshotLimits::default()
    };
    assert!(matches!(
        screen.snapshot(&tiny),
        Err(SnapshotError::VisibleExceedsLimits { .. })
    ));
}

#[test]
fn checkpoint_restores_an_equivalent_model_and_rejects_damage() {
    let mut screen = model(30, 4);
    let _ =
        screen.feed(b"\x1b]8;;https://x\x07link\x1b]8;;\x07\r\n\x1b[31mred\x1b[?1004h\x1b(0q\x1b[");
    let blob = screen.checkpoint().expect("checkpoint");
    let restored = ScreenModel::restore(&blob).expect("restore");
    assert!(diff(&dump(&screen), &dump(&restored)).is_empty());
    assert_eq!(restored.scanner.pending_tail().as_ref(), b"\x1b[");
    let snapshot = restored
        .snapshot(&SnapshotLimits::default())
        .expect("snapshot");
    let kinds: Vec<_> = snapshot
        .fidelity
        .exclusions
        .iter()
        .map(|e| e.kind)
        .collect();
    assert_eq!(
        kinds,
        [ExclusionKind::Osc8LinkTargets],
        "marks survive the checkpoint"
    );
    let mut damaged = blob.clone();
    if let Some(byte) = damaged.get_mut(20) {
        *byte ^= 1;
    }
    assert_eq!(
        ScreenModel::restore(&damaged).err(),
        Some(CheckpointError::Digest)
    );
    assert!(matches!(
        ScreenModel::restore(&blob[..10]),
        Err(CheckpointError::Digest | CheckpointError::Malformed(_))
    ));
}

#[test]
fn geometry_and_scrollback_are_validated() {
    assert_eq!(
        ScreenModel::new(0, 5, 10).err(),
        Some(ScreenError::InvalidGeometry { cols: 0, rows: 5 })
    );
    assert_eq!(
        ScreenModel::new(5, 5, 10_001).err(),
        Some(ScreenError::ScrollbackTooLarge(10_001))
    );
    let mut screen = model(5, 5);
    assert!(screen.resize(5, 0).is_err());
    assert_eq!(screen.geometry().rows, 5);
}

#[test]
fn estimated_bytes_tracks_allocated_rows() {
    let mut screen = model(200, 50);
    let empty = screen.estimated_bytes();
    fill(&mut screen, 1_100);
    let full = screen.estimated_bytes();
    assert!(full > empty);
    let _ = screen.feed("x".repeat(200 * 1_100).as_bytes());
    let full = screen.estimated_bytes();
    // Every cell of 1,050 rows, at 16 bytes each, within the plan's 6 MiB budget.
    assert!(full >= 1_050 * 200 * 16);
    assert!(full <= 6 * 1024 * 1024, "{full} bytes");
    let _ = screen.feed(b"\x1b[44m\x1b[?1049h\x1b[2J");
    assert!(
        screen.estimated_bytes() >= full + 50 * 200 * 16,
        "alternate rows counted"
    );
}

#[test]
fn history_keeps_its_text_through_a_narrower_width() {
    let mut screen = model(10, 2);
    let _ = screen.feed("0123中6789\r\na\r\nb".as_bytes());
    screen.resize(5, 2).unwrap();
    // Half of a wide character would wrap in the client, so it is left out.
    let narrow = dump(&restore_from_snapshot(&screen));
    assert_eq!(narrow.scrollback.first().unwrap().text(), "0123");
    assert_eq!(narrow.scrollback.len(), 1);
    screen.resize(10, 2).unwrap();
    let wide = dump(&restore_from_snapshot(&screen));
    assert_eq!(wide.scrollback.first().unwrap().text(), "0123中6789");
}

#[test]
fn a_resize_that_moves_the_cursor_ends_a_joined_character() {
    let mut screen = model(3, 2);
    let _ = screen.feed(b"x");
    screen.resize(1, 2).unwrap();
    screen.resize(9, 2).unwrap();
    let _ = screen.feed("\u{200d}💻y".as_bytes());
    assert_eq!(
        diff(&dump(&screen), &dump(&restore_from_snapshot(&screen))),
        Vec::<String>::new()
    );
}
