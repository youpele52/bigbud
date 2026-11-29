//! E4b: parts and digest run through the real quoted recipe on this host's `/bin/sh`.

use super::super::tests::Fixture;
use super::*;
use sha2::{Digest, Sha256};
use std::fs;
use std::process::Command;
use std::time::Instant;
use v1::{Empty, ProofFileChunk, ProofFileDigest};

const DIGEST_TIMEOUT_FOR_TESTS: std::time::Duration = std::time::Duration::from_secs(30);

fn run_local(
    root: &str,
    relative: &str,
    full: FullRead,
) -> Result<v1::ProofWorkspaceFile, ErrorCode> {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", &full.command(root, relative)]);
    let output = process::run(
        command,
        Instant::now() + full.timeout(),
        full.capture_limit(),
    )
    .map_err(|_| ErrorCode::WorkspaceReadFailed)?;
    full.decode(output)
}

fn chunk(index: u64) -> FullRead {
    FullRead::Chunk { index }
}

/// The first (and, below 32 MiB, only) digest segment.
const WHOLE: FullRead = FullRead::Digest {
    index: 0,
    count: DIGEST_MAX_BYTES / CHUNK_BYTES,
};

fn patterned(len: usize) -> Vec<u8> {
    // Every byte value, NUL included: parts are raw bytes of any encoding.
    (0..len).map(|index| (index % 256) as u8).collect()
}

fn read_whole(root: &str, relative: &str) -> (Vec<u8>, Vec<v1::ProofWorkspaceFile>) {
    let mut joined = Vec::new();
    let mut parts = Vec::new();
    for index in 0.. {
        let part = run_local(root, relative, chunk(index)).expect("read part");
        joined.extend_from_slice(&part.data);
        let more = part.truncated;
        parts.push(part);
        if !more {
            break;
        }
    }
    (joined, parts)
}

#[test]
fn parts_split_at_one_mib_and_the_host_digest_is_exact() {
    let fixture = Fixture::new();
    let size = CHUNK_BYTES as usize;
    for len in [0, 1, size - 1, size, size + 1, 2 * size + 5] {
        let bytes = patterned(len);
        fs::write(fixture.0.join("data file.bin"), &bytes).expect("write fixture");
        let (joined, parts) = read_whole(fixture.root(), "data file.bin");
        assert_eq!(joined, bytes, "len {len}");
        assert_eq!(parts.len(), len.div_ceil(size).max(1), "len {len}");
        let first = parts.first().expect("a part");
        assert_eq!(
            (first.file_writable, first.folder_writable),
            (Some(true), Some(true))
        );
        for part in parts.iter().skip(1) {
            assert_eq!((part.file_writable, part.folder_writable), (None, None));
            assert_eq!(part.version, first.version, "len {len}");
        }
        assert!(parts.iter().all(|part| part.sha256.is_none()));
        let digest = run_local(fixture.root(), "data file.bin", WHOLE).expect("digest");
        assert_eq!(
            digest.sha256,
            Some(Sha256::digest(&bytes).to_vec()),
            "len {len}"
        );
        assert!(digest.data.is_empty());
        assert_eq!(digest.size_bytes, len as u64);
        assert_eq!(digest.version, first.version, "len {len}");
    }
}

#[test]
fn digest_segments_hash_exactly_their_range_clipped_at_the_end() {
    let fixture = Fixture::new();
    let size = CHUNK_BYTES as usize;
    let bytes = patterned(2 * size + 5);
    fs::write(fixture.0.join("seg.bin"), &bytes).expect("write fixture");
    for (index, count, range) in [
        (0, 1, 0..size),
        (1, 1, size..2 * size),
        (1, 32, size..bytes.len()),
        (2, 32, 2 * size..bytes.len()),
        (3, 1, bytes.len()..bytes.len()),
    ] {
        let digest = run_local(fixture.root(), "seg.bin", FullRead::Digest { index, count })
            .expect("digest");
        assert_eq!(
            digest.sha256,
            Some(Sha256::digest(&bytes[range]).to_vec()),
            "{index} {count}"
        );
        assert_eq!(digest.size_bytes, bytes.len() as u64);
    }
}

#[test]
fn a_change_between_parts_moves_the_version_and_the_digest() {
    let fixture = Fixture::new();
    let path = fixture.0.join("grow.txt");
    fs::write(&path, patterned(CHUNK_BYTES as usize + 10)).expect("write fixture");
    let first = run_local(fixture.root(), "grow.txt", chunk(0)).expect("first part");
    // Second resolution: wait so mtime/ctime move even on a coarse filesystem.
    std::thread::sleep(std::time::Duration::from_millis(1100));
    // New bytes in the part already read, so the joined parts mix two versions.
    fs::write(&path, vec![b'z'; CHUNK_BYTES as usize + 11]).expect("rewrite fixture");
    let second = run_local(fixture.root(), "grow.txt", chunk(1)).expect("second part");
    assert_ne!(second.version, first.version);
    let digest = run_local(fixture.root(), "grow.txt", WHOLE).expect("digest");
    let mut mixed = first.data.clone();
    mixed.extend_from_slice(&second.data);
    assert_ne!(digest.sha256, Some(Sha256::digest(&mixed).to_vec()));
}

#[test]
fn selections_admit_only_aligned_offsets() {
    let aligned = Selection::Chunk(ProofFileChunk {
        offset: 3 * CHUNK_BYTES,
    });
    assert_eq!(FullRead::from_selection(Some(&aligned)), Some(Ok(chunk(3))));
    let unaligned = Selection::Chunk(ProofFileChunk { offset: 7 });
    assert_eq!(
        FullRead::from_selection(Some(&unaligned)),
        Some(Err(ErrorCode::InvalidOperands))
    );
    let huge = Selection::Chunk(ProofFileChunk {
        offset: u64::MAX - u64::MAX % CHUNK_BYTES,
    });
    assert_eq!(
        FullRead::from_selection(Some(&huge)),
        Some(Err(ErrorCode::InvalidOperands))
    );
    let digest = |offset: u64, length: u64| {
        FullRead::from_selection(Some(&Selection::Digest(ProofFileDigest { offset, length })))
    };
    assert_eq!(digest(0, DIGEST_MAX_BYTES), Some(Ok(WHOLE)));
    assert_eq!(
        digest(64 * CHUNK_BYTES, CHUNK_BYTES),
        Some(Ok(FullRead::Digest {
            index: 64,
            count: 1
        }))
    );
    // Unaligned, empty, longer than one bounded step, or past a safe offset.
    for (offset, length) in [
        (7, CHUNK_BYTES),
        (0, CHUNK_BYTES + 1),
        (0, 0),
        (0, DIGEST_MAX_BYTES + CHUNK_BYTES),
        (u64::MAX - u64::MAX % CHUNK_BYTES, CHUNK_BYTES),
    ] {
        assert_eq!(
            digest(offset, length),
            Some(Err(ErrorCode::InvalidOperands)),
            "{offset} {length}"
        );
    }
    assert_eq!(
        FullRead::from_selection(Some(&Selection::Preview(Empty {}))),
        None
    );
}

#[test]
fn symlinks_folders_and_missing_files_are_refused() {
    let fixture = Fixture::new();
    fs::write(fixture.0.join("real.txt"), b"secret").expect("write fixture");
    std::os::unix::fs::symlink(fixture.0.join("real.txt"), fixture.0.join("link.txt"))
        .expect("symlink");
    fs::create_dir(fixture.0.join("folder")).expect("folder");
    for name in ["link.txt", "folder", "missing.txt"] {
        assert_eq!(
            run_local(fixture.root(), name, chunk(0)),
            Err(ErrorCode::WorkspacePathDenied),
            "{name}"
        );
        // After part 0 found a regular file, the same answer means it changed under the read.
        for full in [chunk(1), WHOLE] {
            assert_eq!(
                run_local(fixture.root(), name, full),
                Err(ErrorCode::WorkspaceFileChanged),
                "{name}"
            );
        }
    }
}

#[test]
fn malformed_or_inconsistent_replies_are_refused() {
    let header = |text: &str| text.as_bytes().to_vec();
    let failed = Err(ErrorCode::WorkspaceReadFailed);
    // A part whose payload disagrees with the reported size (the file changed under dd)
    // still comes back, so the client restarts and can show the start of a file that never
    // settles; never longer than the reported size.
    let mut short = header("BIGBUD_WORKSPACE_CHUNK_V1 5 1 1 9 11\n");
    short.extend_from_slice(b"abc");
    let part = chunk(0).parse(short, false).expect("short part");
    assert_eq!((part.data.as_slice(), part.truncated), (&b"abc"[..], true));
    let mut long = header("BIGBUD_WORKSPACE_CHUNK_V1 2 1 1 9 11\n");
    long.extend_from_slice(b"abcdef");
    let part = chunk(0).parse(long, false).expect("long part");
    assert_eq!((part.data.as_slice(), part.truncated), (&b"ab"[..], false));
    // Part 0 must carry the write verdict, later parts must not.
    assert_eq!(
        chunk(0).parse(header("BIGBUD_WORKSPACE_CHUNK_V1 0 1 1 9\n"), false),
        failed
    );
    assert_eq!(
        chunk(1).parse(header("BIGBUD_WORKSPACE_CHUNK_V1 0 1 1 9 11\n"), false),
        failed
    );
    // Captured output cut short is never a reply.
    assert_eq!(
        chunk(1).parse(header("BIGBUD_WORKSPACE_CHUNK_V1 0 1 1 9\n"), true),
        failed
    );
    // Non-decimal version fields and a bad hash.
    assert_eq!(
        WHOLE.parse(header("BIGBUD_WORKSPACE_DIGEST_V1 1 x 1 9 aa\n"), false),
        failed
    );
    assert_eq!(
        WHOLE.parse(header("BIGBUD_WORKSPACE_DIGEST_V1 1 1 1 9 abc\n"), false),
        failed
    );
    // Data after a digest is refused.
    let mut trailing = header(&format!(
        "BIGBUD_WORKSPACE_DIGEST_V1 1 1 1 9 {}\n",
        "ab".repeat(32)
    ));
    assert!(WHOLE.parse(trailing.clone(), false).is_ok());
    trailing.push(b'x');
    assert_eq!(WHOLE.parse(trailing, false), failed);
    // The wrong marker for the step.
    assert_eq!(
        WHOLE.parse(header("BIGBUD_WORKSPACE_CHUNK_V1 0 1 1 9 11\n"), false),
        failed
    );
}

#[test]
fn a_host_without_a_sha256_tool_is_its_own_error() {
    let fixture = Fixture::new();
    fs::write(fixture.0.join("a.txt"), b"x").expect("write fixture");
    // The recipe runs with PATH=/usr/bin:/bin; an empty PATH hides every hash tool.
    let remote = WHOLE
        .command(fixture.root(), "a.txt")
        .replace("PATH=/usr/bin:/bin", "PATH=/nonexistent");
    let mut command = Command::new("/bin/sh");
    command.args(["-c", &remote]);
    let output = process::run(command, Instant::now() + DIGEST_TIMEOUT_FOR_TESTS, 4096)
        .ok()
        .expect("run digest");
    assert_eq!(
        WHOLE.decode(output),
        Err(ErrorCode::WorkspaceHashToolUnavailable)
    );
}

#[test]
fn a_read_error_or_timeout_is_reported_as_itself() {
    let fixture = Fixture::new();
    let path = fixture.0.join("locked.txt");
    fs::write(&path, b"secret").expect("write fixture");
    fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o000)).expect("chmod");
    // `dd` can't read it: the digest says so (read failure), not "changed".
    assert_eq!(
        run_local(fixture.root(), "locked.txt", WHOLE),
        Err(ErrorCode::WorkspaceReadFailed)
    );
    fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o644))
        .expect("chmod back");
    assert_eq!(
        failure_code(process::Failure::TimedOut),
        ErrorCode::WorkspaceReadTimedOut
    );
}

#[test]
fn stat_reports_the_version_alone_and_moves_with_the_file() {
    let fixture = Fixture::new();
    let path = fixture.0.join("watched file.txt");
    fs::write(&path, b"first").expect("write fixture");
    let before = run_local(fixture.root(), "watched file.txt", FullRead::Stat).expect("stat");
    assert!(before.data.is_empty() && before.sha256.is_none());
    assert_eq!(before.size_bytes, 5);
    let part = run_local(fixture.root(), "watched file.txt", chunk(0)).expect("part");
    assert_eq!(before.version, part.version);
    std::thread::sleep(std::time::Duration::from_millis(1100));
    fs::write(&path, b"second").expect("rewrite fixture");
    let after = run_local(fixture.root(), "watched file.txt", FullRead::Stat).expect("stat");
    assert_ne!(after.version, before.version);
    assert_eq!(
        run_local(fixture.root(), "gone.txt", FullRead::Stat),
        Err(ErrorCode::WorkspacePathDenied)
    );
    assert_eq!(
        FullRead::from_selection(Some(&Selection::Stat(Empty {}))),
        Some(Ok(FullRead::Stat))
    );
}
