#![allow(clippy::unwrap_used, clippy::expect_used, clippy::indexing_slicing)]

use std::fs;
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

use super::*;

struct TestRoot(std::path::PathBuf);

impl TestRoot {
    fn new(name: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "bigbud-agent-full-read-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TestRoot {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn request<'a>(lease: &'a str, path: &'a str, offset: u64) -> FullReadRequest<'a> {
    FullReadRequest {
        workspace_handle: "workspace-1",
        lease,
        path: std::ffi::OsStr::new(path),
        offset,
        max_bytes: FULL_READ_PART_BYTES,
    }
}

/// Reads the whole file through one lease, returning the parts.
fn read_all(
    leases: &mut FullReadLeases,
    workspace: &WorkspaceRoot,
    path: &str,
) -> Result<Vec<FullReadPart>, WorkspaceError> {
    let mut parts = Vec::new();
    let mut offset = 0;
    loop {
        let part = leases.read(workspace, &request("lease-1", path, offset), Instant::now())?;
        offset += part.bytes.len() as u64;
        let done = !part.truncated;
        parts.push(part);
        if done {
            return Ok(parts);
        }
    }
}

fn patterned(len: usize) -> Vec<u8> {
    (0..len).map(|index| (index % 251) as u8).collect()
}

#[test]
fn parts_split_at_the_part_size_and_hash_the_whole_file_exactly() {
    let root = TestRoot::new("boundaries");
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut leases = FullReadLeases::default();
    for len in [
        0,
        1,
        FULL_READ_PART_BYTES - 1,
        FULL_READ_PART_BYTES,
        FULL_READ_PART_BYTES + 1,
        2 * FULL_READ_PART_BYTES,
        2 * FULL_READ_PART_BYTES + 7,
    ] {
        let bytes = patterned(len);
        fs::write(root.0.join("data.bin"), &bytes).unwrap();
        let parts = read_all(&mut leases, &workspace, "data.bin").unwrap();
        assert_eq!(
            parts.len(),
            len.div_ceil(FULL_READ_PART_BYTES).max(1),
            "len {len}"
        );
        let joined: Vec<u8> = parts.iter().flat_map(|part| part.bytes.clone()).collect();
        assert_eq!(joined, bytes, "len {len}");
        for part in &parts[..parts.len() - 1] {
            assert_eq!(part.bytes.len(), FULL_READ_PART_BYTES);
            assert!(part.truncated && part.sha256.is_none());
        }
        let last = parts.last().unwrap();
        assert!(!last.truncated);
        assert_eq!(last.total_bytes, len as u64);
        let expected: [u8; 32] = Sha256::digest(&bytes).into();
        assert_eq!(last.sha256, Some(expected), "len {len}");
        // A finished lease is dropped.
        assert!(leases.is_empty());
    }
}

#[test]
fn a_smaller_requested_size_is_honoured_but_never_above_the_part_cap() {
    let root = TestRoot::new("sizes");
    fs::write(root.0.join("a.txt"), patterned(10)).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut leases = FullReadLeases::default();
    let mut small = request("lease-1", "a.txt", 0);
    small.max_bytes = 4;
    let part = leases.read(&workspace, &small, Instant::now()).unwrap();
    assert_eq!(part.bytes.len(), 4);
    assert!(part.truncated);
    let mut huge = request("lease-1", "a.txt", 4);
    huge.max_bytes = usize::MAX;
    let part = leases.read(&workspace, &huge, Instant::now()).unwrap();
    assert_eq!(part.bytes.len(), 6);
    assert_eq!(part.sha256, Some(Sha256::digest(patterned(10)).into()));
}

#[test]
fn an_in_place_change_during_the_read_refuses_and_a_fresh_read_succeeds() {
    let root = TestRoot::new("change");
    let path = root.0.join("data.bin");
    fs::write(&path, patterned(2 * FULL_READ_PART_BYTES)).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut leases = FullReadLeases::default();
    let first = leases
        .read(
            &workspace,
            &request("lease-1", "data.bin", 0),
            Instant::now(),
        )
        .unwrap();
    assert!(first.truncated);
    // Same inode, one byte longer: size, mtime and ctime move.
    std::thread::sleep(Duration::from_millis(20));
    fs::write(&path, patterned(2 * FULL_READ_PART_BYTES + 1)).unwrap();
    let offset = first.bytes.len() as u64;
    let refused = leases.read(
        &workspace,
        &request("lease-1", "data.bin", offset),
        Instant::now(),
    );
    assert!(matches!(refused, Err(WorkspaceError::FileChanged)));
    // The refused lease is gone; the restart reads the new version whole.
    assert!(leases.is_empty());
    let parts = read_all(&mut leases, &workspace, "data.bin").unwrap();
    let expected: [u8; 32] = Sha256::digest(patterned(2 * FULL_READ_PART_BYTES + 1)).into();
    assert_eq!(parts.last().unwrap().sha256, Some(expected));
}

#[test]
fn a_rename_over_the_path_is_caught_at_the_final_part() {
    let root = TestRoot::new("rename");
    let path = root.0.join("data.bin");
    fs::write(&path, patterned(FULL_READ_PART_BYTES + 3)).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut leases = FullReadLeases::default();
    let first = leases
        .read(
            &workspace,
            &request("lease-1", "data.bin", 0),
            Instant::now(),
        )
        .unwrap();
    // An editor's atomic save: the old descriptor still reads the old, consistent bytes.
    fs::write(root.0.join("new.bin"), patterned(FULL_READ_PART_BYTES + 3)).unwrap();
    fs::rename(root.0.join("new.bin"), &path).unwrap();
    let refused = leases.read(
        &workspace,
        &request("lease-1", "data.bin", first.bytes.len() as u64),
        Instant::now(),
    );
    assert!(matches!(refused, Err(WorkspaceError::FileChanged)));
}

#[test]
fn out_of_order_unknown_or_foreign_requests_are_refused_and_drop_the_lease() {
    let root = TestRoot::new("order");
    fs::write(root.0.join("a.txt"), patterned(FULL_READ_PART_BYTES + 1)).unwrap();
    fs::write(root.0.join("b.txt"), b"other").unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut leases = FullReadLeases::default();
    let unknown = leases.read(&workspace, &request("missing", "a.txt", 5), Instant::now());
    assert!(matches!(unknown, Err(WorkspaceError::ReadLeaseUnknown)));
    leases
        .read(&workspace, &request("lease-1", "a.txt", 0), Instant::now())
        .unwrap();
    let skipped = leases.read(&workspace, &request("lease-1", "a.txt", 1), Instant::now());
    assert!(matches!(skipped, Err(WorkspaceError::ReadLeaseUnknown)));
    assert!(leases.is_empty());
    leases
        .read(&workspace, &request("lease-1", "a.txt", 0), Instant::now())
        .unwrap();
    let other_path = leases.read(
        &workspace,
        &request("lease-1", "b.txt", FULL_READ_PART_BYTES as u64),
        Instant::now(),
    );
    assert!(matches!(other_path, Err(WorkspaceError::ReadLeaseUnknown)));
}

#[test]
fn leases_are_bounded_and_expire_when_idle() {
    let root = TestRoot::new("bounded");
    fs::write(root.0.join("a.txt"), patterned(FULL_READ_PART_BYTES + 1)).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut leases = FullReadLeases::default();
    let start = Instant::now();
    for index in 0..MAX_FULL_READ_LEASES + 3 {
        let id = format!("lease-{index}");
        let now = start + Duration::from_millis(index as u64);
        leases
            .read(&workspace, &request(&id, "a.txt", 0), now)
            .unwrap();
    }
    assert_eq!(leases.len(), MAX_FULL_READ_LEASES);
    // The oldest leases were dropped first.
    let evicted = leases.read(
        &workspace,
        &request("lease-0", "a.txt", FULL_READ_PART_BYTES as u64),
        start + Duration::from_secs(1),
    );
    // Eviction is its own refusal: the file didn't change, the reader was crowded out.
    assert!(matches!(evicted, Err(WorkspaceError::ReadLeaseEvicted)));
    let later = start + FULL_READ_LEASE_IDLE + Duration::from_secs(5);
    let expired = leases.read(
        &workspace,
        &request("lease-9", "a.txt", FULL_READ_PART_BYTES as u64),
        later,
    );
    assert!(matches!(expired, Err(WorkspaceError::ReadLeaseEvicted)));
    assert!(leases.is_empty());
}

#[cfg(unix)]
#[test]
fn a_final_symlink_or_a_folder_is_never_read() {
    let root = TestRoot::new("symlink");
    fs::write(root.0.join("real.txt"), b"secret").unwrap();
    std::os::unix::fs::symlink(root.0.join("real.txt"), root.0.join("link.txt")).unwrap();
    fs::create_dir(root.0.join("folder")).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut leases = FullReadLeases::default();
    assert!(
        leases
            .read(&workspace, &request("l", "link.txt", 0), Instant::now())
            .is_err()
    );
    assert!(
        leases
            .read(&workspace, &request("l", "folder", 0), Instant::now())
            .is_err()
    );
    assert!(leases.is_empty());
}

#[test]
fn a_released_lease_is_dropped_at_once() {
    let root = TestRoot::new("release");
    fs::write(root.0.join("a.txt"), patterned(FULL_READ_PART_BYTES + 1)).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut leases = FullReadLeases::default();
    leases
        .read(&workspace, &request("lease-1", "a.txt", 0), Instant::now())
        .unwrap();
    assert!(leases.release("lease-1"));
    assert!(leases.is_empty());
    assert!(!leases.release("lease-1"));
}

#[test]
fn the_final_check_refuses_bytes_the_descriptor_no_longer_holds() {
    let root = TestRoot::new("rehash");
    let path = root.0.join("a.txt");
    fs::write(&path, b"served bytes").unwrap();
    let file = fs::File::open(&path).unwrap();
    let served: [u8; 32] = Sha256::digest(b"served bytes").into();
    assert!(super::files_full_read_version::verify_served(&file, 12, &served).is_ok());
    // A same-size change the version checks could miss (coarse timestamps, mmap writers).
    let mixed: [u8; 32] = Sha256::digest(b"served BYTES").into();
    assert!(matches!(
        super::files_full_read_version::verify_served(&file, 12, &mixed),
        Err(WorkspaceError::FileChanged)
    ));
    // Above the re-hash limit the version checks stand alone.
    assert!(
        super::files_full_read_version::verify_served(
            &file,
            super::FULL_READ_REHASH_MAX_BYTES + 1,
            &mixed
        )
        .is_ok()
    );
}

#[cfg(unix)]
fn make_fifo(path: &std::path::Path) {
    use std::os::unix::ffi::OsStrExt;
    let name = std::ffi::CString::new(path.as_os_str().as_bytes()).unwrap();
    // SAFETY: The path is a valid NUL-terminated string.
    assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
}

#[cfg(unix)]
#[test]
fn a_fifo_at_the_path_never_blocks_the_read() {
    let root = TestRoot::new("fifo");
    let path = root.0.join("data.bin");
    make_fifo(&root.0.join("pipe"));
    fs::write(&path, patterned(FULL_READ_PART_BYTES + 3)).unwrap();
    let workspace = WorkspaceRoot::open(&root.0).unwrap();
    let mut leases = FullReadLeases::default();
    // Opening a FIFO without a writer would block forever without O_NONBLOCK.
    let opened = leases.read(&workspace, &request("l0", "pipe", 0), Instant::now());
    assert!(matches!(opened, Err(WorkspaceError::NotRegularFile)));
    assert!(workspace.read_file("pipe", 0, 4).is_err());
    let first = leases
        .read(
            &workspace,
            &request("lease-1", "data.bin", 0),
            Instant::now(),
        )
        .unwrap();
    // A FIFO swapped in before the final part: the path check uses fstatat, never open.
    fs::remove_file(&path).unwrap();
    make_fifo(&path);
    let refused = leases.read(
        &workspace,
        &request("lease-1", "data.bin", first.bytes.len() as u64),
        Instant::now(),
    );
    assert!(matches!(refused, Err(WorkspaceError::FileChanged)));
}
