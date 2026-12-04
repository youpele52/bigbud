use super::*;

const NFC: &str = "caf\u{e9}.txt";
const NFD: &str = "cafe\u{301}.txt";

#[test]
fn any_posix_component_is_editable() {
    let longest = "a".repeat(MAX_COMPONENT_BYTES);
    // 85 three-byte characters: exactly 255 bytes.
    let longest_unicode = "\u{96ea}".repeat(85);
    for name in [
        "My Notes \u{fc} \u{2014} $(x).txt",
        "it's \"quoted\".md",
        "$HOME and ${PATH}",
        "`whoami`",
        "a;b && c | d > e",
        "line\nbreak",
        "tab\there",
        "-leading-dash",
        "--",
        " leading and trailing ",
        "\u{1f600} emoji.txt",
        NFC,
        NFD,
        "*?[glob]",
        "...",
        "._resource",
        ".bigbud",
        "bigbud-x",
        "x.bigbud-y",
        longest.as_str(),
        longest_unicode.as_str(),
    ] {
        assert!(editable_component(name.as_bytes()), "{name:?}");
        assert!(editable_relative_path(name), "{name:?}");
        assert!(
            editable_relative_path(&format!("dir with space/{name}")),
            "{name:?}"
        );
    }
    assert!(editable_component(&[0xff, b'.', b't']));
}

#[test]
fn reserved_and_unaddressable_components_are_refused() {
    let too_long = "a".repeat(MAX_COMPONENT_BYTES + 1);
    let too_long_unicode = format!("{}a", "\u{96ea}".repeat(85));
    for name in [
        "",
        ".",
        "..",
        "a\0b",
        "back\\slash",
        "\\leading",
        ".bigbud-lock-1",
        ".BIGBUD-edit-2",
        ".BigBud-x",
        too_long.as_str(),
        too_long_unicode.as_str(),
    ] {
        assert!(!editable_component(name.as_bytes()), "{name:?}");
    }
    assert!(!editable_component(b"a/b"));
}

#[test]
fn relative_paths_refuse_empty_dot_and_reserved_parts() {
    for path in [
        "",
        "/abs",
        "a//b",
        "a/",
        "./a",
        "a/./b",
        "a/../b",
        "..",
        ".bigbud-lock-x/file",
        "dir/.bigbud-edit-1",
    ] {
        assert!(!editable_relative_path(path), "{path:?}");
    }
    let deep = vec!["a"; 2048].join("/");
    assert_eq!(deep.len(), MAX_PATH_BYTES);
    assert!(editable_relative_path(&deep));
    assert!(!editable_relative_path(&format!("{deep}b")));
}

#[test]
fn display_names_keep_utf8_and_escape_invalid_bytes_losslessly() {
    assert_eq!(display_name(NFD.as_bytes()), (NFD.to_owned(), false));
    assert_eq!(
        display_name(b"back\\slash"),
        ("back\\slash".to_owned(), false)
    );
    assert_eq!(
        display_name(b"caf\xe9.txt"),
        ("caf\\xE9.txt".to_owned(), true)
    );
    assert_eq!(
        display_name(b"a\\\xff\xfe\xe2\x80"),
        ("a\\\\\\xFF\\xFE\\xE2\\x80".to_owned(), true)
    );
    // A literal "\xE9" spelling and the raw byte never collide.
    assert_ne!(
        display_name(b"caf\\xE9.txt\xff").0,
        display_name(b"caf\xe9.txt\xff").0
    );
    assert_eq!(
        display_name(b"\xc3\xbc\xff"),
        ("\u{fc}\\xFF".to_owned(), true)
    );
}
