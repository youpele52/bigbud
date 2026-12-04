#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;

use super::WorkspaceRoot;
use super::write_test_support::TestRoot;

#[test]
fn hides_transfer_and_patch_stages_from_listing_and_search() {
    let root = TestRoot::new();
    fs::create_dir(root.0.join(".bigbud-xfer-0123456789abcdef")).unwrap();
    fs::write(
        root.0.join(".bigbud-xfer-0123456789abcdef/hidden.txt"),
        "transfer secret",
    )
    .unwrap();
    fs::write(
        root.0.join(".bigbud-upload-0123456789abcdef.payload"),
        "patch secret",
    )
    .unwrap();
    fs::write(root.0.join("visible.txt"), "visible result").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();

    let entries = workspace.list_directory("").unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(
        entries.first().map(|entry| entry.path.as_str()),
        Some("visible.txt")
    );
    assert!(
        workspace
            .search_names(".", "hidden", 10)
            .unwrap()
            .is_empty()
    );
    assert!(
        workspace
            .search_content(".", "secret", 10)
            .unwrap()
            .is_empty()
    );
}
