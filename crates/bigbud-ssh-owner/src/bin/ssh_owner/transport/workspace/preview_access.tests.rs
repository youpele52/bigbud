//! E4a: the preview reports the host's own write verdict, and tricky names (D10) read through
//! the quoted recipe byte for byte.

use super::tests::Fixture;
use super::*;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::process::Command;

fn run(root: &str, relative: &str, read: Read) -> Result<v1::ProofWorkspaceFile, ErrorCode> {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", &read.command(root, relative)]);
    let output = process::run(command, Instant::now() + READ_TIMEOUT, read.capture_limit())
        .map_err(|_| ErrorCode::WorkspaceReadFailed)?;
    read.decode(output)
}

fn chmod(path: &std::path::Path, mode: u32) {
    fs::set_permissions(path, fs::Permissions::from_mode(mode)).expect("set fixture mode");
}

const TRICKY: &[&str] = &[
    "My Notes \u{fc} \u{2014} $(x).txt",
    "it's \"quoted\" `id`.md",
    "$HOME ; rm -rf x && y | z",
    "line\nbreak.txt",
    "-leading-dash",
    "\u{1f600} emoji.txt",
    "*?[glob] ~user",
];

#[test]
fn preview_reads_tricky_names_and_reports_them_writable() {
    let fixture = Fixture::new();
    for (index, name) in TRICKY.iter().enumerate() {
        let folder = format!("dir {index} '$(x)'");
        fs::create_dir(fixture.0.join(&folder)).expect("create folder");
        fs::write(fixture.0.join(&folder).join(name), name.as_bytes()).expect("write file");
        let relative = format!("{folder}/{name}");
        let file = run(fixture.root(), &relative, Read::Preview).expect("preview tricky name");
        assert_eq!(file.data, name.as_bytes(), "{name:?}");
        assert_eq!(file.file_writable, Some(true), "{name:?}");
        assert_eq!(file.folder_writable, Some(true), "{name:?}");
        let range = run(
            fixture.root(),
            &relative,
            Read::Range {
                offset: 0,
                max_bytes: 4,
            },
        )
        .expect("range read claims nothing");
        assert_eq!((range.file_writable, range.folder_writable), (None, None));
    }
}

#[test]
fn preview_reports_a_read_only_file_or_folder_from_the_host() {
    let fixture = Fixture::new();
    fs::write(fixture.0.join("read only.txt"), b"x").expect("write file");
    chmod(&fixture.0.join("read only.txt"), 0o444);
    fs::create_dir(fixture.0.join("locked")).expect("create folder");
    fs::write(fixture.0.join("locked/inside.txt"), b"y").expect("write file");
    chmod(&fixture.0.join("locked"), 0o555);
    let file = run(fixture.root(), "read only.txt", Read::Preview);
    let inside = run(fixture.root(), "locked/inside.txt", Read::Preview);
    chmod(&fixture.0.join("locked"), 0o755);
    // SAFETY: geteuid has no preconditions.
    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    let file = file.expect("preview read-only file");
    assert_eq!(
        (file.file_writable, file.folder_writable),
        (Some(false), Some(true))
    );
    let inside = inside.expect("preview file in read-only folder");
    assert_eq!(
        (inside.file_writable, inside.folder_writable),
        (Some(true), Some(false))
    );
}

#[test]
fn preview_header_requires_exact_write_flags() {
    for header in [
        &b"BIGBUD_WORKSPACE_FILE_V1 3\nabc"[..],
        b"BIGBUD_WORKSPACE_FILE_V1 3 1\nabc",
        b"BIGBUD_WORKSPACE_FILE_V1 3 12\nabc",
        b"BIGBUD_WORKSPACE_FILE_V1 3 111\nabc",
        b"BIGBUD_WORKSPACE_FILE_V1 3  11\nabc",
    ] {
        assert_eq!(
            Read::Preview.parse(header.to_vec(), false),
            Err(ErrorCode::WorkspaceReadFailed),
            "{header:?}"
        );
    }
    let file = Read::Preview
        .parse(b"BIGBUD_WORKSPACE_FILE_V1 3 10\nabc".to_vec(), false)
        .expect("valid preview header");
    assert_eq!(
        (file.file_writable, file.folder_writable),
        (Some(true), Some(false))
    );
}
