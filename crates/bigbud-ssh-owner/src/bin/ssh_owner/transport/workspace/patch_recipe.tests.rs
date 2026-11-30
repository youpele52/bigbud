//! E4c: the patch recipe run through its exact quoted command line on this host's `/bin/sh`.

use super::super::tests::Fixture;
use super::*;
use sha2::{Digest, Sha256};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::process::Command;
use std::time::Instant;

const ID: &str = "0123456789abcdef0123456789abcdef";

fn hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn local(root: &str, relative: &str, step: &Step<'_>) -> Result<Answer, ErrorCode> {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", &step.command(root, relative, ID)]);
    let output = process::run_with_input(
        command,
        Instant::now() + step.timeout(),
        ANSWER_LIMIT,
        step.input(),
    )
    .map_err(failure_code)?;
    decode(&output)
}

fn lock_name(leaf: &str) -> String {
    format!(".bigbud-lock-{}", hex(leaf.to_lowercase().as_bytes()))
}

fn staged(fixture: &Fixture) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(&fixture.0)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with(".bigbud-"))
        .collect();
    names.sort();
    names
}

/// Begin, two parts, one compose step, seal and commit of a one-edit patch.
fn save(
    fixture: &Fixture,
    relative: &str,
    base: &[u8],
    result: &[u8],
    offset: usize,
    delete: usize,
) {
    let root = fixture.root();
    let inserted = &result[offset..result.len() - (base.len() - offset - delete)];
    let begin = Step::Begin {
        resume: false,
        needed_kib: 1,
        base_size: base.len() as u64,
    };
    assert_eq!(local(root, relative, &begin), Ok(Answer::Ok(0)));
    let middle = inserted.len() / 2;
    for (held, data) in [(0, &inserted[..middle]), (middle, &inserted[middle..])] {
        let part = Step::Part {
            held: held as u64,
            data,
        };
        assert_eq!(
            local(root, relative, &part),
            Ok(Answer::Ok((held + data.len()) as u64))
        );
    }
    let copies = [
        Copy {
            from_base: true,
            start: 0,
            length: offset as u64,
        },
        Copy {
            from_base: false,
            start: 0,
            length: inserted.len() as u64,
        },
        Copy {
            from_base: true,
            start: (offset + delete) as u64,
            length: (base.len() - offset - delete) as u64,
        },
    ];
    let compose = Step::Compose {
        staged: 0,
        copies: &copies,
    };
    assert_eq!(
        local(root, relative, &compose),
        Ok(Answer::Ok(result.len() as u64))
    );
    let (result_hash, base_hash) = (hex(result), hex(base));
    let seal = Step::Seal {
        result_size: result.len() as u64,
        result_sha256: &result_hash,
        base_sha256: &base_hash,
    };
    assert_eq!(
        local(root, relative, &seal),
        Ok(Answer::Ok(result.len() as u64))
    );
    let lock = lock_name(relative.rsplit('/').next().unwrap());
    let commit = Step::Commit {
        base_sha256: &base_hash,
        result_sha256: &result_hash,
        result_size: result.len() as u64,
        lock: &lock,
    };
    assert_eq!(
        local(root, relative, &commit),
        Ok(Answer::Saved(result_hash.clone()))
    );
}

#[test]
fn a_whole_save_replaces_the_file_keeps_its_mode_and_leaves_nothing_behind() {
    let fixture = Fixture::new();
    let path = fixture.0.join("run.sh");
    let base = b"#!/bin/sh\necho one\necho three\n".to_vec();
    fs::write(&path, &base).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o751)).unwrap();
    let result = b"#!/bin/sh\necho one\necho two\necho three\n".to_vec();
    save(&fixture, "run.sh", &base, &result, 19, 0);
    assert_eq!(fs::read(&path).unwrap(), result);
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o7777,
        0o751
    );
    assert!(staged(&fixture).is_empty(), "{:?}", staged(&fixture));
}

#[test]
fn names_with_spaces_quotes_dollars_and_unicode_are_only_ever_arguments() {
    let fixture = Fixture::new();
    let name = "My 'Notes' ü — $(touch pwned) `x`.txt";
    fs::write(fixture.0.join(name), b"alpha beta\n").unwrap();
    save(&fixture, name, b"alpha beta\n", b"alpha, beta\n", 5, 0);
    assert_eq!(fs::read(fixture.0.join(name)).unwrap(), b"alpha, beta\n");
    assert!(!fixture.0.join("pwned").exists());
}

#[test]
fn parts_resume_and_a_gap_is_refused() {
    let fixture = Fixture::new();
    let root = fixture.root();
    fs::write(fixture.0.join("f.txt"), b"base").unwrap();
    let begin = |resume| Step::Begin {
        resume,
        needed_kib: 1,
        base_size: 4,
    };
    assert_eq!(local(root, "f.txt", &begin(false)), Ok(Answer::Ok(0)));
    let part = |held, data| Step::Part { held, data };
    assert_eq!(local(root, "f.txt", &part(0, b"abcdef")), Ok(Answer::Ok(6)));
    // A lost acknowledgement: the host holds 6, the client resends from 3.
    assert_eq!(local(root, "f.txt", &part(3, b"DEF")), Ok(Answer::Ok(6)));
    assert_eq!(
        local(root, "f.txt", &part(9, b"x")),
        Ok(Answer::Refused(Refused::OutOfOrder(6)))
    );
    assert_eq!(local(root, "f.txt", &begin(true)), Ok(Answer::Ok(6)));
    let payload = fixture.0.join(format!(".bigbud-upload-{ID}.payload"));
    assert_eq!(fs::read(&payload).unwrap(), b"abcDEF");
    assert_eq!(local(root, "f.txt", &Step::Abort), Ok(Answer::Ok(0)));
    assert!(staged(&fixture).is_empty());
    assert_eq!(
        local(root, "f.txt", &begin(true)),
        Ok(Answer::Refused(Refused::UploadUnknown))
    );
}

#[test]
fn begin_keeps_the_d16_refusals_and_checks_space() {
    let fixture = Fixture::new();
    let root = fixture.root();
    let begin = |base_size, needed_kib| Step::Begin {
        resume: false,
        needed_kib,
        base_size,
    };
    assert_eq!(
        local(root, "missing.txt", &begin(1, 1)),
        Ok(Answer::Refused(Refused::Conflict(None)))
    );
    fs::write(fixture.0.join("f.txt"), b"base").unwrap();
    assert_eq!(
        local(root, "f.txt", &begin(5, 1)),
        Ok(Answer::Refused(Refused::Conflict(None)))
    );
    assert_eq!(
        local(root, "f.txt", &begin(4, u64::MAX / 2048)),
        Ok(Answer::Refused(Refused::Space))
    );
    fs::hard_link(fixture.0.join("f.txt"), fixture.0.join("alias.txt")).unwrap();
    assert_eq!(
        local(root, "f.txt", &begin(4, 1)),
        Ok(Answer::Refused(Refused::HardLinked))
    );
    fs::remove_file(fixture.0.join("alias.txt")).unwrap();
    fs::create_dir(fixture.0.join("dir")).unwrap();
    assert_eq!(
        local(root, "dir", &begin(0, 1)),
        Ok(Answer::Refused(Refused::NotRegular))
    );
    std::os::unix::fs::symlink("f.txt", fixture.0.join("link.txt")).unwrap();
    assert_eq!(
        local(root, "link.txt", &begin(4, 1)),
        Err(ErrorCode::WorkspacePathDenied)
    );
    // SAFETY: geteuid takes no arguments and cannot fail.
    if unsafe { libc::geteuid() } != 0 {
        fs::set_permissions(fixture.0.join("f.txt"), fs::Permissions::from_mode(0o444)).unwrap();
        assert_eq!(
            local(root, "f.txt", &begin(4, 1)),
            Ok(Answer::Refused(Refused::FileNotWritable))
        );
        fs::set_permissions(fixture.0.join("f.txt"), fs::Permissions::from_mode(0o644)).unwrap();
        fs::create_dir(fixture.0.join("locked")).unwrap();
        fs::write(fixture.0.join("locked/f.txt"), b"base").unwrap();
        fs::set_permissions(fixture.0.join("locked"), fs::Permissions::from_mode(0o555)).unwrap();
        assert_eq!(
            local(root, "locked/f.txt", &begin(4, 1)),
            Ok(Answer::Refused(Refused::FolderNotWritable))
        );
        fs::set_permissions(fixture.0.join("locked"), fs::Permissions::from_mode(0o755)).unwrap();
    }
    assert!(staged(&fixture).is_empty());
}

#[test]
fn seal_tells_a_changed_base_from_a_wrong_patch_and_commit_rechecks_the_base() {
    let fixture = Fixture::new();
    let root = fixture.root();
    fs::write(fixture.0.join("f.txt"), b"base").unwrap();
    let begin = Step::Begin {
        resume: false,
        needed_kib: 1,
        base_size: 4,
    };
    local(root, "f.txt", &begin).unwrap();
    local(
        root,
        "f.txt",
        &Step::Part {
            held: 0,
            data: b"!",
        },
    )
    .unwrap();
    let copies = [
        Copy {
            from_base: true,
            start: 0,
            length: 4,
        },
        Copy {
            from_base: false,
            start: 0,
            length: 1,
        },
    ];
    local(
        root,
        "f.txt",
        &Step::Compose {
            staged: 0,
            copies: &copies,
        },
    )
    .unwrap();
    let (base, wrong, right) = (hex(b"base"), hex(b"base?"), hex(b"base!"));
    assert_eq!(
        local(
            root,
            "f.txt",
            &Step::Seal {
                result_size: 5,
                result_sha256: &wrong,
                base_sha256: &base,
            }
        ),
        Ok(Answer::Refused(Refused::Mismatch))
    );
    fs::write(fixture.0.join("f.txt"), b"theirs").unwrap();
    assert_eq!(
        local(
            root,
            "f.txt",
            &Step::Seal {
                result_size: 5,
                result_sha256: &wrong,
                base_sha256: &base,
            }
        ),
        Ok(Answer::Refused(Refused::Conflict(Some(hex(b"theirs")))))
    );
    let lock = lock_name("f.txt");
    let commit = Step::Commit {
        base_sha256: &base,
        result_sha256: &right,
        result_size: 5,
        lock: &lock,
    };
    assert_eq!(
        local(root, "f.txt", &commit),
        Ok(Answer::Refused(Refused::Conflict(Some(hex(b"theirs")))))
    );
    assert_eq!(fs::read(fixture.0.join("f.txt")).unwrap(), b"theirs");
    // Another save holds the lock: busy, and the lock is left alone.
    fs::write(fixture.0.join("f.txt"), b"base").unwrap();
    fs::create_dir(fixture.0.join(&lock)).unwrap();
    assert_eq!(
        local(root, "f.txt", &commit),
        Ok(Answer::Refused(Refused::Busy))
    );
    assert!(fixture.0.join(&lock).is_dir());
    // A lock a killed commit left long ago is reclaimed.
    let touched = Command::new("touch")
        .args(["-t", "202001010000"])
        .arg(fixture.0.join(&lock))
        .status()
        .unwrap();
    assert!(touched.success());
    assert_eq!(
        local(root, "f.txt", &commit),
        Ok(Answer::Saved(right.clone()))
    );
    assert_eq!(fs::read(fixture.0.join("f.txt")).unwrap(), b"base!");
    assert!(staged(&fixture).is_empty(), "{:?}", staged(&fixture));
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[path = "patch_recipe.metadata.tests.rs"]
mod metadata_tests;

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[path = "patch_recipe.hostbin.tests.rs"]
mod hostbin;

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[path = "patch_recipe.metadata.matrix.tests.rs"]
mod metadata_matrix_tests;

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[path = "patch_recipe.realshell.tests.rs"]
mod realshell_tests;
