#![allow(clippy::expect_used, clippy::unwrap_used)]

use super::keep_link;

#[test]
fn keeps_only_relative_targets_that_stay_within_the_transferred_tree() {
    assert!(keep_link(b"dir/link", b"../shared/file"));
    assert!(keep_link(b"dir/link", b"./sibling"));
    assert!(keep_link(b"link", b"inside/file"));
    assert!(!keep_link(b"link", b"../outside"));
    assert!(!keep_link(b"dir/link", b"../../outside"));
    assert!(!keep_link(b"link", b"/absolute"));
    assert!(!keep_link(b"link", b"bad\0target"));
    assert!(!keep_link(b"../bad", b"inside"));
}
