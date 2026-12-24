use super::*;

#[test]
fn ordinary_names_pass() {
    for name in [
        "notes.txt",
        "README",
        "a b.md",
        "été.rs",
        "file~name.txt",
        "~1",
        "x.tar.gz",
    ] {
        assert!(windows_component(name), "{name}");
    }
}

#[test]
fn stream_device_and_alias_names_are_refused() {
    for name in [
        "a.txt:stream",
        "a.txt::$DATA",
        "CON",
        "con.txt",
        "Nul",
        "aux .md",
        "COM1",
        "lpt9.log",
        "COM¹",
        "CONIN$",
        "trailing.",
        "trailing ",
        "PROGRA~1",
        "LONGF~12.TXT",
        "tab\tname",
        "a|b",
        "a*b",
        "q?",
        ".bigbud-stage",
        ".",
        "..",
        "",
    ] {
        assert!(!windows_component(name), "{name:?}");
    }
    assert!(!windows_component(&"x".repeat(256)));
}

#[test]
fn com_without_a_single_digit_is_an_ordinary_name() {
    for name in ["COM", "COM10", "LPTX", "console.txt", "nullable.rs"] {
        assert!(windows_component(name), "{name}");
    }
}

#[test]
fn relative_paths_are_split_and_checked() {
    assert_eq!(windows_relative(""), Some(Vec::new()));
    assert_eq!(
        windows_relative("src/main.rs"),
        Some(vec!["src".to_owned(), "main.rs".to_owned()])
    );
    for bad in [
        "src//main.rs",
        "src/../x",
        "src\\main.rs",
        "a/CON",
        "a/b:c",
        "/abs",
    ] {
        assert_eq!(windows_relative(bad), None, "{bad}");
    }
}

#[test]
fn only_plain_drive_letter_roots_are_accepted() {
    assert_eq!(windows_absolute("C:\\"), Some(('C', Vec::new())));
    assert_eq!(
        windows_absolute("d:\\Users\\me\\project"),
        Some(('D', vec!["Users".into(), "me".into(), "project".into()]))
    );
    for bad in [
        "\\\\server\\share\\x",
        "\\\\?\\C:\\x",
        "\\\\.\\C:\\x",
        "C:foo",
        "C:/Users",
        "C:\\Users\\",
        "C:\\Users\\\\me",
        "C:\\Users\\RUNNER~1",
        "C:\\a\\..\\b",
        "1:\\x",
        "relative\\path",
        "",
    ] {
        assert_eq!(windows_absolute(bad), None, "{bad}");
    }
}
