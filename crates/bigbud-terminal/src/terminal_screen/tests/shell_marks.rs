//! Tagged shell markers survive into snapshots (command suggestions plan, Phase 6a).

use super::super::{ScreenModel, SnapshotLimits};
use super::corpus::restore_from_snapshot;

fn model() -> ScreenModel {
    ScreenModel::new(40, 4, 100).expect("model")
}

fn restored_marker(model: &ScreenModel) -> String {
    let mut out = String::new();
    model.tracker.shell_marks.write_restored(&mut out);
    out
}

fn snapshot(model: &ScreenModel) -> String {
    model
        .snapshot(&SnapshotLimits::default())
        .expect("snapshot")
        .ansi
}

#[test]
fn nothing_is_restored_before_a_tagged_marker() {
    let mut model = model();
    let _ = model.feed(b"\x1b]133;A\x07\x1b]133;C;cmdline_url=ls\x07\x1b]133;D;0\x07$ ");
    let _ = model.feed(b"\x1b]133;A;bb=2\x07\x1b]7;file:///x\x07");
    assert_eq!(restored_marker(&model), "");
    assert!(!snapshot(&model).contains("133;"));
}

#[test]
fn each_tagged_kind_restores_as_the_view_needs_it() {
    let mut model = model();
    let _ = model.feed(b"\x1b]133;A;bb=1;native=fish;cwd_url=/srv/a%20b;cwd_full=1\x07$ ");
    let prompt = "\x1b]133;A;bb=1;restored=1;cwd_url=/srv/a%20b;cwd_full=1\x07";
    assert_eq!(restored_marker(&model), prompt);
    assert!(snapshot(&model).ends_with(prompt));
    let _ = model.feed(b"\x1b]133;C;bb=1;cmdline_url=make;cmdline_full=1\x07");
    assert_eq!(restored_marker(&model), "\x1b]133;C;bb=1\x07");
    // bigbud's D is untagged; it ends the command in a pane that is already marked.
    let _ = model.feed(b"\x1b]133;D;0\x07");
    assert_eq!(restored_marker(&model), prompt);
    let _ = model.feed(b"\x1b]133;A;bb=1;native=none;cwd_url=/cut\x07");
    assert_eq!(restored_marker(&model), "\x1b]133;A;bb=1;restored=1\x07");
}

#[test]
fn markers_split_across_feeds_are_read_whole() {
    let input = b"\x1b]133;A;bb=1;cwd_url=/w;cwd_full=1\x07$ \x1b]133;C;bb=1\x07";
    let mut whole = model();
    let _ = whole.feed(input);
    let mut bytewise = model();
    for byte in input {
        let _ = bytewise.feed(std::slice::from_ref(byte));
    }
    assert_eq!(restored_marker(&bytewise), restored_marker(&whole));
    assert_eq!(restored_marker(&whole), "\x1b]133;C;bb=1\x07");
}

#[test]
fn oversized_or_unsafe_folders_are_dropped_not_cut() {
    let mut model = model();
    let long = format!(
        "\x1b]133;A;bb=1;cwd_url=/{};cwd_full=1\x07",
        "a".repeat(5000)
    );
    let _ = model.feed(long.as_bytes());
    // The scanner truncates the payload, so the whole marker is ignored.
    assert_eq!(restored_marker(&model), "");
    let _ = model.feed(b"\x1b]133;A;bb=1;cwd_url=/ok;cwd_full=1\x07");
    let _ = model.feed("\x1b]133;A;bb=1;cwd_url=/é;cwd_full=1\x07".as_bytes());
    assert_eq!(restored_marker(&model), "\x1b]133;A;bb=1;restored=1\x07");
}

#[test]
fn a_full_reset_forgets_markers_and_alternate_screens_do_not() {
    let mut model = model();
    let _ = model.feed(b"\x1b]133;C;bb=1\x07\x1b[?1049h\x1b[?1049l");
    assert_eq!(restored_marker(&model), "\x1b]133;C;bb=1\x07");
    let _ = model.feed(b"\x1bc");
    assert_eq!(restored_marker(&model), "");
}

#[test]
fn restored_models_keep_the_marker_and_count_its_bytes() {
    let mut model = model();
    let before = model.estimated_bytes();
    let _ = model.feed(b"\x1b]133;A;bb=1;cwd_url=/projects/bigbud;cwd_full=1\x07$ ");
    assert!(model.estimated_bytes() >= before + "/projects/bigbud".len());
    let restored = restore_from_snapshot(&model);
    assert_eq!(restored_marker(&restored), restored_marker(&model));
    assert_eq!(snapshot(&restored), snapshot(&model));
}
