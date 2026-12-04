use super::*;

#[test]
fn the_remote_root_and_normalized_folders_are_admitted() {
    for path in ["/", "/srv", "/srv/app", "/home/me/a b"] {
        assert!(is_normal_absolute(path), "{path:?}");
    }
}

#[test]
fn relative_and_non_normalized_paths_are_refused() {
    for path in [
        "",
        "relative",
        "//",
        "/..",
        "/.",
        "/srv/",
        "/srv//app",
        "/srv/./app",
        "/srv/../etc",
        "/../etc",
    ] {
        assert!(!is_normal_absolute(path), "{path:?}");
    }
}

#[test]
fn every_absolute_path_lies_inside_the_remote_root() {
    assert_eq!(relative_within("/", "/"), Some(""));
    assert_eq!(relative_within("/", "/etc"), Some("etc"));
    assert_eq!(
        relative_within("/", "/etc/ssh/sshd_config"),
        Some("etc/ssh/sshd_config")
    );
    assert_eq!(relative_within("/", "relative"), None);
}

#[test]
fn containment_below_a_folder_is_by_whole_segments() {
    assert_eq!(relative_within("/srv/work", "/srv/work"), Some(""));
    assert_eq!(
        relative_within("/srv/work", "/srv/work/a b/c"),
        Some("a b/c")
    );
    for outside in ["/srv/workshop", "/srv", "/srv/work/", "/other"] {
        assert_eq!(relative_within("/srv/work", outside), None, "{outside:?}");
    }
}
