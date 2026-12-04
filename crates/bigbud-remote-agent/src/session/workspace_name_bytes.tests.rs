//! E4d: a file whose name isn't UTF-8 is read by the raw bytes of its path (`path_bytes`),
//! never saved, so no write verdict is reported for it.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::fs;

use super::test_helpers::hello;
use super::*;

fn session_at(root: &std::path::Path) -> AgentSession {
    let mut session = AgentSession::new().unwrap();
    session.handle(hello()).unwrap();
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
    session
}

fn read(session: &mut AgentSession, path: &str, bytes: &[u8], lease: &str) -> v1::ReadFileResponse {
    let frame = session
        .handle(v1::Frame {
            payload: Some(v1::frame::Payload::ReadFileRequest(v1::ReadFileRequest {
                request_id: format!("read-{lease}"),
                operation_id: format!("read-{lease}-{}", bytes.len()),
                request_digest: vec![1],
                workspace_handle: "workspace-1".to_owned(),
                path: path.to_owned(),
                offset: 0,
                max_bytes: 1024 * 1024,
                read_lease: lease.to_owned(),
                release_lease: false,
                path_bytes: bytes.to_vec(),
            })),
        })
        .unwrap();
    let Some(v1::frame::Payload::ReadFileResponse(response)) = frame.payload else {
        panic!("expected a read response");
    };
    response
}

fn temp_root(tag: &str) -> std::path::PathBuf {
    let root = std::env::temp_dir().join(format!("bigbud-agent-{tag}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(root.join("dir")).unwrap();
    root.canonicalize().unwrap()
}

#[test]
fn a_byte_path_reads_like_its_text_but_claims_no_write_access() {
    let root = temp_root("name-bytes");
    fs::write(root.join("dir/plain é.txt"), b"hello\n").unwrap();
    let mut session = session_at(&root);
    let name = "dir/plain é.txt".as_bytes();
    for lease in ["", "lease-1"] {
        let response = read(&mut session, "", name, lease);
        assert_eq!(response.error_code, "", "lease {lease:?}");
        assert_eq!(response.bytes, b"hello\n");
        assert_eq!(
            (response.file_writable, response.folder_writable),
            (None, None)
        );
    }
    // Text and bytes together, or a byte path that escapes, are refused.
    for (path, bytes) in [
        ("dir/plain é.txt", name),
        ("", b"dir/../dir/plain \xc3\xa9.txt".as_slice()),
        ("", b"/etc/hosts".as_slice()),
        ("", b"dir\\plain".as_slice()),
    ] {
        assert_ne!(
            read(&mut session, path, bytes, "").error_code,
            "",
            "{bytes:?}"
        );
    }
    let _ = fs::remove_dir_all(&root);
}

/// APFS refuses names that aren't UTF-8, so this runs on Linux only.
#[cfg(target_os = "linux")]
#[test]
fn a_name_that_is_not_utf8_opens_by_its_bytes() {
    use std::os::unix::ffi::OsStrExt;
    let root = temp_root("name-bytes-latin1");
    let name = b"dir/caf\xe9.txt";
    fs::write(
        root.join(std::ffi::OsStr::from_bytes(name)),
        b"latin-1 name\n",
    )
    .unwrap();
    let mut session = session_at(&root);
    for lease in ["", "lease-1"] {
        let response = read(&mut session, "", name, lease);
        assert_eq!(response.error_code, "", "lease {lease:?}");
        assert_eq!(response.bytes, b"latin-1 name\n");
    }
    let _ = fs::remove_dir_all(&root);
}
