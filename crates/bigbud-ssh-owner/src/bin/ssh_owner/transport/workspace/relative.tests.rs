//! E4d: raw byte paths reach the host only as octal escapes the recipe decodes, and the
//! shared walk then treats them like any path. Run through this host's `/bin/sh`.

use super::super::super::process;
use super::super::tests::Fixture;
use super::super::{ErrorCode, Read};
use super::*;
use std::fs;
use std::process::Command;
use std::time::{Duration, Instant};

fn preview(root: &str, relative: Relative<'_>) -> Result<Vec<u8>, ErrorCode> {
    let read = Read::Preview;
    let mut command = Command::new("/bin/sh");
    command.args(["-c", &read.command(root, relative)]);
    let output = process::run(
        command,
        Instant::now() + Duration::from_secs(30),
        read.capture_limit(),
    )
    .map_err(|_| ErrorCode::WorkspaceReadFailed)?;
    read.decode(output).map(|file| file.data)
}

#[test]
fn octal_escapes_cover_every_byte_and_stay_ascii() {
    assert_eq!(octal_escaped(b"a/\xff\n"), "\\0141\\0057\\0377\\0012");
    let all: Vec<u8> = (1..=255).collect();
    assert!(octal_escaped(&all).is_ascii());
}

#[test]
fn byte_paths_follow_the_text_path_rules() {
    assert!(valid_byte_path(b"dir/caf\xe9.txt"));
    assert!(valid_byte_path(b"a\nb"));
    for refused in [
        &b""[..],
        b"/abs",
        b"a//b",
        b"./a",
        b"a/..",
        b"a\0b",
        b"a\\b",
        b"trailing/",
    ] {
        assert!(!valid_byte_path(refused), "{refused:?}");
    }
    assert!(!valid_byte_path(&vec![b'a'; MAX_PATH_BYTES + 1]));
}

#[test]
fn a_byte_path_reads_the_same_file_as_its_text() {
    let fixture = Fixture::new();
    let name = "it's $(echo x) `y`; \"z\"\nline é.txt";
    fs::write(fixture.0.join(name), b"same bytes\n").expect("write fixture");
    let text = preview(fixture.root(), Relative::Text(name)).expect("text path");
    let bytes = preview(fixture.root(), Relative::Bytes(name.as_bytes())).expect("byte path");
    assert_eq!(text, b"same bytes\n");
    assert_eq!(bytes, text);
}

#[test]
fn a_byte_path_never_follows_a_symlink() {
    let fixture = Fixture::new();
    fs::write(fixture.0.join("real.txt"), b"secret").expect("write fixture");
    std::os::unix::fs::symlink(fixture.0.join("real.txt"), fixture.0.join("link.txt"))
        .expect("symlink");
    assert_eq!(
        preview(fixture.root(), Relative::Bytes(b"link.txt")),
        Err(ErrorCode::WorkspacePathDenied)
    );
}

/// APFS refuses names that aren't UTF-8, so this runs on Linux only.
#[cfg(target_os = "linux")]
#[test]
fn a_name_that_is_not_utf8_opens_by_its_bytes() {
    use std::os::unix::ffi::OsStrExt;
    let fixture = Fixture::new();
    let name = b"caf\xe9 \xff.txt";
    fs::write(
        fixture.0.join(std::ffi::OsStr::from_bytes(name)),
        b"latin-1 name\n",
    )
    .expect("write fixture");
    assert_eq!(
        preview(fixture.root(), Relative::Bytes(name)).expect("byte path"),
        b"latin-1 name\n"
    );
}
