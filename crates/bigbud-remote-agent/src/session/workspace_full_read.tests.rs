#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::fs;

use sha2::{Digest, Sha256};

use super::test_helpers::hello;
use super::*;
use crate::workspace::FULL_READ_PART_BYTES;

fn open_session(root: &std::path::Path) -> (AgentSession, v1::AgentHello) {
    let mut session = AgentSession::new().unwrap();
    let Some(v1::frame::Payload::AgentHello(agent_hello)) =
        session.handle(hello()).unwrap().payload
    else {
        panic!("expected agent hello");
    };
    session
        .handle(v1::Frame {
            payload: Some(v1::frame::Payload::WorkspaceOpenRequest(
                v1::WorkspaceOpenRequest {
                    request_id: "open-1".to_owned(),
                    workspace_handle: "workspace-1".to_owned(),
                    root: root.to_string_lossy().into_owned(),
                },
            )),
        })
        .unwrap();
    (session, agent_hello)
}

fn part(session: &mut AgentSession, lease: &str, offset: u64) -> v1::ReadFileResponse {
    request(session, lease, offset, false)
}

fn request(
    session: &mut AgentSession,
    lease: &str,
    offset: u64,
    release_lease: bool,
) -> v1::ReadFileResponse {
    let frame = session
        .handle(v1::Frame {
            payload: Some(v1::frame::Payload::ReadFileRequest(v1::ReadFileRequest {
                request_id: format!("read-{offset}"),
                operation_id: format!("full-read-{lease}-{offset}"),
                request_digest: vec![1],
                workspace_handle: "workspace-1".to_owned(),
                path: "big.txt".to_owned(),
                offset,
                max_bytes: 2 * 1024 * 1024,
                read_lease: lease.to_owned(),
                release_lease,
                path_bytes: Vec::new(),
            })),
        })
        .unwrap();
    let Some(v1::frame::Payload::ReadFileResponse(response)) = frame.payload else {
        panic!("expected a read response");
    };
    response
}

#[test]
fn a_leased_full_read_reports_mtime_access_and_the_final_hash() {
    let root = std::env::temp_dir().join(format!("bigbud-agent-full-read-{}", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    let bytes: Vec<u8> = (0..FULL_READ_PART_BYTES + 10)
        .map(|index| b'a' + (index % 26) as u8)
        .collect();
    fs::write(root.join("big.txt"), &bytes).unwrap();
    let (mut session, agent_hello) = open_session(&root);
    assert!(
        agent_hello
            .capabilities
            .iter()
            .any(|capability| capability.name == "workspace.read-full")
    );

    let first = part(&mut session, "lease-a", 0);
    assert_eq!(first.error_code, "");
    assert_eq!(first.bytes.len(), FULL_READ_PART_BYTES);
    assert!(first.truncated);
    assert!(first.sha256.is_empty());
    assert!(first.modified_unix_ms.is_some_and(|ns| ns > 0));
    #[cfg(unix)]
    assert_eq!(
        (first.file_writable, first.folder_writable),
        (Some(true), Some(true))
    );

    let second = part(&mut session, "lease-a", first.bytes.len() as u64);
    assert_eq!(second.error_code, "");
    assert_eq!(second.bytes.len(), 10);
    assert!(!second.truncated);
    assert_eq!(second.modified_unix_ms, first.modified_unix_ms);
    assert_eq!(second.file_writable, None);
    assert_eq!(second.sha256, Sha256::digest(&bytes).to_vec());

    // The lease is finished: asking again is refused typed, so the client restarts.
    let stale = part(&mut session, "lease-a", first.bytes.len() as u64);
    assert_eq!(stale.error_code, "READ_LEASE_UNKNOWN");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_change_between_parts_is_refused_with_file_changed() {
    let root = std::env::temp_dir().join(format!(
        "bigbud-agent-full-read-change-{}",
        std::process::id()
    ));
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("big.txt"), vec![b'x'; FULL_READ_PART_BYTES * 2]).unwrap();
    let (mut session, _) = open_session(&root);
    let first = part(&mut session, "lease-b", 0);
    assert!(first.truncated);
    fs::write(
        root.join("big.txt"),
        vec![b'y'; FULL_READ_PART_BYTES * 2 + 1],
    )
    .unwrap();
    let refused = part(&mut session, "lease-b", first.bytes.len() as u64);
    assert_eq!(refused.error_code, "FILE_CHANGED");
    assert!(refused.bytes.is_empty() && refused.sha256.is_empty());
    let _ = fs::remove_dir_all(&root);
}

// Boundary evidence: v1 read-full is stream continuity, not an exact-file grant. Never
// adapt it as one merely because a peer authenticated and negotiated workspace.read-full.
#[cfg(unix)]
#[test]
fn scoped_owner_cannot_use_an_offset_zero_full_read_as_file_authority() {
    let root = std::env::temp_dir().join(format!("bigbud-owner-boundary-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let target = root.join("big.txt");
    fs::write(&target, b"original").unwrap();
    let (mut session, _) = open_session(&root);
    let workspace = crate::workspace::WorkspaceRoot::open(&root).unwrap();
    let exact = crate::workspace::scoped::ExactRead::bind(&workspace, "big.txt", 1).unwrap();
    assert_eq!(exact.read(1, 8).unwrap(), b"original");
    assert_eq!(part(&mut session, "same-id", 0).bytes, b"original");

    fs::rename(&target, root.join("saved")).unwrap();
    let sibling = root.join("sibling");
    fs::write(&sibling, b"replaced").unwrap();
    fs::hard_link(&sibling, &target).unwrap();
    let legacy = part(&mut session, "same-id", 0);
    let scoped = exact.read(1, 8);
    fs::remove_dir_all(&root).unwrap();
    assert!(scoped.is_err());
    assert_eq!(legacy.bytes, b"replaced");
}

#[test]
fn a_client_that_stops_early_releases_its_lease() {
    let root = std::env::temp_dir().join(format!(
        "bigbud-agent-full-read-release-{}",
        std::process::id()
    ));
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("big.txt"), vec![b'x'; FULL_READ_PART_BYTES * 2]).unwrap();
    let (mut session, _) = open_session(&root);
    let first = part(&mut session, "lease-c", 0);
    assert!(first.truncated);
    let released = request(&mut session, "lease-c", 1, true);
    assert_eq!(released.error_code, "");
    assert!(released.terminal && released.bytes.is_empty());
    assert_eq!(session.full_reads.len(), 0);
    let gone = part(&mut session, "lease-c", first.bytes.len() as u64);
    assert_eq!(gone.error_code, "READ_LEASE_UNKNOWN");
    let _ = fs::remove_dir_all(&root);
}
