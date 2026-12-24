#![allow(clippy::unwrap_used, clippy::panic, clippy::indexing_slicing)]

use std::ffi::OsString;

use crate::plan::{ModelHandles, command_line, environment, environment_block};
use crate::spec::{Command, SandboxSpec, parse};

fn spec(extra: &str, program: &str) -> SandboxSpec {
    let text = format!(r"run --payload C:\p --state C:\s {extra} -- {program}");
    let Command::Run(spec) = parse(text.split_whitespace().map(OsString::from).collect()).unwrap()
    else {
        panic!("expected run");
    };
    spec
}

#[test]
fn environment_is_fixed_sorted_and_carries_the_model_handles() {
    let pairs = environment(
        &spec("--env ZED=1 --env ALPHA=2", "x.exe"),
        r"C:\Windows",
        Some(ModelHandles {
            child_reads: 0x1a4,
            child_writes: 0x1a8,
        }),
    );
    let get = |key: &str| {
        pairs
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
    };
    assert_eq!(get("PATH"), Some(r"C:\p"));
    assert_eq!(get("USERPROFILE"), Some(r"C:\s\home"));
    assert_eq!(get("HOME"), Some(r"C:\s\home"));
    assert_eq!(get("TEMP"), Some(r"C:\s\tmp"));
    assert_eq!(get("APPDATA"), Some(r"C:\s\appdata"));
    assert_eq!(get("LOCALAPPDATA"), Some(r"C:\s\localappdata"));
    assert_eq!(get("SystemRoot"), Some(r"C:\Windows"));
    assert_eq!(get("BIGBUD_MODEL_PIPE_IN"), Some("420"));
    assert_eq!(get("BIGBUD_MODEL_PIPE_OUT"), Some("424"));
    let keys: Vec<String> = pairs
        .iter()
        .map(|(key, _)| key.to_ascii_uppercase())
        .collect();
    let mut sorted = keys.clone();
    sorted.sort();
    assert_eq!(keys, sorted);
    assert_eq!(keys.first().map(String::as_str), Some("ALPHA"));
}

#[test]
fn environment_block_is_double_nul_terminated() {
    let block = environment_block(&[("A".to_owned(), "1".to_owned())]);
    let expected: Vec<u16> = "A=1\0\0".encode_utf16().collect();
    assert_eq!(block, expected);
    assert_eq!(environment_block(&[]), vec![0, 0]);
}

#[test]
fn command_line_round_trips_msvc_quoting() {
    let line = command_line(&spec("", r"bin\a.exe plain")).to_owned();
    assert_eq!(line, r#""C:\p\bin\a.exe" plain"#);
    // Arguments with spaces, quotes and trailing backslashes (built directly:
    // the test argument splitter cannot express spaces).
    let mut with_args = spec("", "a.exe");
    with_args.args = vec![
        "two words".to_owned(),
        r#"say "hi""#.to_owned(),
        r"C:\dir with space\".to_owned(),
        r"a\\b".to_owned(),
        String::new(),
    ];
    assert_eq!(
        command_line(&with_args),
        r#""C:\p\a.exe" "two words" "say \"hi\"" "C:\dir with space\\" a\\b """#
    );
}
