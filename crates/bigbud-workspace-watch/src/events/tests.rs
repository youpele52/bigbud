use notify::{
    EventKind,
    event::{AccessKind, CreateKind},
};

use super::{is_transfer_stage_path, tracks_event};

#[test]
fn ignores_access_only_notifications() {
    assert!(!tracks_event(&EventKind::Access(AccessKind::Read)));
}

#[test]
fn hides_transfer_stage_paths_from_workspace_watch_events() {
    assert!(is_transfer_stage_path(
        "docs/.bigbud-xfer-0123456789abcdef/tree/file"
    ));
    assert!(is_transfer_stage_path(
        "docs/.bigbud-upload-0123456789abcdef.payload"
    ));
    assert!(!is_transfer_stage_path("docs/report.txt"));
}

#[test]
fn retains_content_change_notifications() {
    assert!(tracks_event(&EventKind::Create(CreateKind::File)));
    assert!(tracks_event(&EventKind::Any));
}
