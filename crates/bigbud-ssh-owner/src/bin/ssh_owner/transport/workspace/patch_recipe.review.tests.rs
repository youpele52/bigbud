//! E4c review fixes in the patch recipe, run through its exact quoted command line on this
//! host's `/bin/sh`: commit re-hashes the stage, steps of one upload never overlap, a missing
//! stage is rebuilt, and the folder sweep removes only stale residue.

use super::super::tests::Fixture;
use super::*;
use sha2::{Digest, Sha256};
use std::fs;
use std::process::Command;
use std::time::Instant;

const ID: &str = "0123456789abcdef0123456789abcdef";

fn hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn local(root: &str, relative: &str, id: &str, step: &Step<'_>) -> Result<Answer, ErrorCode> {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", &step.command(root, relative, id)]);
    let output = process::run_with_input(
        command,
        Instant::now() + step.timeout(),
        ANSWER_LIMIT,
        step.input(),
    )
    .map_err(failure_code)?;
    decode(&output)
}

fn age(path: &std::path::Path) {
    let touched = Command::new("touch")
        .args(["-t", "202001010000"])
        .arg(path)
        .status()
        .unwrap();
    assert!(touched.success());
}

const COPIES: [Copy; 2] = [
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

/// "base" + "!" begun, uploaded and composed (not sealed).
fn composed(fixture: &Fixture) {
    let root = fixture.root();
    fs::write(fixture.0.join("f.txt"), b"base").unwrap();
    let begin = Step::Begin {
        resume: false,
        needed_kib: 1,
        base_size: 4,
    };
    assert_eq!(local(root, "f.txt", ID, &begin), Ok(Answer::Ok(0)));
    let part = Step::Part {
        held: 0,
        data: b"!",
    };
    assert_eq!(local(root, "f.txt", ID, &part), Ok(Answer::Ok(1)));
    let compose = Step::Compose {
        staged: 0,
        copies: &COPIES,
    };
    assert_eq!(local(root, "f.txt", ID, &compose), Ok(Answer::Ok(5)));
}

#[test]
fn commit_never_publishes_a_stage_changed_after_its_seal() {
    let fixture = Fixture::new();
    let root = fixture.root();
    composed(&fixture);
    let (base, result) = (hex(b"base"), hex(b"base!"));
    let seal = Step::Seal {
        result_size: 5,
        result_sha256: &result,
        base_sha256: &base,
    };
    assert_eq!(local(root, "f.txt", ID, &seal), Ok(Answer::Ok(5)));
    // Same size, other bytes (the VM reproduction): the commit hashes the stage again.
    fs::write(
        fixture.0.join(format!(".bigbud-upload-{ID}.stage")),
        b"evil!",
    )
    .unwrap();
    let lock = format!(".bigbud-lock-{}", hex(b"f.txt"));
    let commit = Step::Commit {
        base_sha256: &base,
        result_sha256: &result,
        result_size: 5,
        lock: &lock,
    };
    assert_eq!(
        local(root, "f.txt", ID, &commit),
        Ok(Answer::Refused(Refused::Mismatch))
    );
    assert_eq!(fs::read(fixture.0.join("f.txt")).unwrap(), b"base");
    assert!(!fixture.0.join(&lock).exists());
    assert!(!fixture.0.join(format!(".bigbud-upload-{ID}.lock")).exists());
}

#[test]
fn a_step_waits_for_an_earlier_step_still_running_and_reclaims_a_stale_lock() {
    let fixture = Fixture::new();
    let root = fixture.root().to_owned();
    composed(&fixture);
    let staging = fixture.0.join(format!(".bigbud-upload-{ID}.lock"));
    let (base, result) = (hex(b"base"), hex(b"base!"));
    let seal = Step::Seal {
        result_size: 5,
        result_sha256: &result,
        base_sha256: &base,
    };
    // A live step holds the lock for about 1.5 s: the seal waits for it.
    fs::create_dir(&staging).unwrap();
    let release = {
        let staging = staging.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(1_500));
            fs::remove_dir(staging).unwrap();
        })
    };
    let started = Instant::now();
    assert_eq!(local(&root, "f.txt", ID, &seal), Ok(Answer::Ok(5)));
    assert!(started.elapsed() >= std::time::Duration::from_secs(1));
    release.join().unwrap();
    // A lock a killed step left long ago is reclaimed at once.
    fs::create_dir(&staging).unwrap();
    age(&staging);
    assert_eq!(local(&root, "f.txt", ID, &seal), Ok(Answer::Ok(5)));
    assert!(!staging.exists());
}

#[test]
fn a_missing_stage_is_rebuilt_not_reported_unknown() {
    let fixture = Fixture::new();
    let root = fixture.root();
    composed(&fixture);
    fs::remove_file(fixture.0.join(format!(".bigbud-upload-{ID}.stage"))).unwrap();
    let (base, result) = (hex(b"base"), hex(b"base!"));
    let seal = Step::Seal {
        result_size: 5,
        result_sha256: &result,
        base_sha256: &base,
    };
    assert_eq!(
        local(root, "f.txt", ID, &seal),
        Ok(Answer::Refused(Refused::Restart(0)))
    );
}

#[test]
fn the_folder_sweep_removes_only_stale_residue() {
    let fixture = Fixture::new();
    let root = fixture.root();
    let other = "fedcba9876543210fedcba9876543210";
    for name in [
        format!(".bigbud-upload-{other}.payload"),
        format!(".bigbud-upload-{other}.stage"),
        format!(".bigbud-upload-{ID}.payload"),
    ] {
        fs::write(fixture.0.join(&name), b"x").unwrap();
    }
    let stale_lock = fixture.0.join(format!(".bigbud-upload-{other}.lock"));
    fs::create_dir(&stale_lock).unwrap();
    age(&fixture.0.join(format!(".bigbud-upload-{other}.payload")));
    age(&fixture.0.join(format!(".bigbud-upload-{other}.stage")));
    age(&stale_lock);
    // The target may be gone; the sweep still runs in its folder.
    assert_eq!(
        local(root, "gone.txt", NO_UPLOAD, &Step::Sweep),
        Ok(Answer::Ok(0))
    );
    assert!(
        !fixture
            .0
            .join(format!(".bigbud-upload-{other}.payload"))
            .exists()
    );
    assert!(
        !fixture
            .0
            .join(format!(".bigbud-upload-{other}.stage"))
            .exists()
    );
    assert!(!stale_lock.exists());
    assert!(
        fixture
            .0
            .join(format!(".bigbud-upload-{ID}.payload"))
            .exists()
    );
}

#[test]
fn the_sweep_touches_only_names_the_recipe_creates() {
    let fixture = Fixture::new();
    let root = fixture.root();
    // Old files whose names merely start like the recipe's (second review, finding 8).
    let lookalikes = [
        ".bigbud-upload-notes.payload".to_owned(),
        format!(".bigbud-upload-{}.stage", "a".repeat(31)),
        format!(".bigbud-upload-{}.payload.keep", "b".repeat(32)),
    ];
    for name in &lookalikes {
        fs::write(fixture.0.join(name), b"keep").unwrap();
        age(&fixture.0.join(name));
    }
    assert_eq!(
        local(root, "f.txt", NO_UPLOAD, &Step::Sweep),
        Ok(Answer::Ok(0))
    );
    for name in &lookalikes {
        assert!(fixture.0.join(name).exists(), "{name}");
    }
}

#[test]
fn a_reclaimed_stale_step_lock_leaves_no_residue() {
    let fixture = Fixture::new();
    let root = fixture.root();
    composed(&fixture);
    let staging = fixture.0.join(format!(".bigbud-upload-{ID}.lock"));
    fs::create_dir(&staging).unwrap();
    age(&staging);
    let (base, result) = (hex(b"base"), hex(b"base!"));
    let seal = Step::Seal {
        result_size: 5,
        result_sha256: &result,
        base_sha256: &base,
    };
    assert_eq!(local(root, "f.txt", ID, &seal), Ok(Answer::Ok(5)));
    let residue: Vec<String> = fs::read_dir(&fixture.0)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains(".lock"))
        .collect();
    assert!(residue.is_empty(), "{residue:?}");
}
