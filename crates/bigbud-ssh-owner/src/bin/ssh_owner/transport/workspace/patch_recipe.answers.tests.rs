//! E4c: the patch recipe's answers, parsed strictly, and failures that never reached the host.

use super::super::tests::Fixture;
use super::*;
use std::fs;
use std::process::Command;
use std::time::Instant;

const ID: &str = "0123456789abcdef0123456789abcdef";

fn hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

#[test]
fn a_host_without_a_hash_tool_is_refused_as_such() {
    let fixture = Fixture::new();
    fs::write(fixture.0.join("f.txt"), b"x").unwrap();
    let hash = hex(b"x");
    let step = Step::Seal {
        result_size: 1,
        result_sha256: &hash,
        base_sha256: &hash,
    };
    let remote = step
        .command(fixture.root(), "f.txt", ID)
        .replace("PATH=/usr/bin:/bin", "PATH=/nonexistent");
    let mut command = Command::new("/bin/sh");
    command.args(["-c", &remote]);
    let output = process::run(command, Instant::now() + step.timeout(), ANSWER_LIMIT)
        .ok()
        .unwrap();
    // Without PATH even `wc` is missing, so the answer is a refusal or an I/O failure, never ok.
    assert_ne!(decode(&output), Ok(Answer::Ok(1)));
}

#[test]
fn answers_are_parsed_strictly() {
    assert_eq!(
        parse(b"BIGBUD_WORKSPACE_PATCH_V1 ok 12\n"),
        Some(Answer::Ok(12))
    );
    for bad in [
        &b"BIGBUD_WORKSPACE_PATCH_V1 ok 12"[..],
        b"BIGBUD_WORKSPACE_PATCH_V1 ok -1\n",
        b"BIGBUD_WORKSPACE_PATCH_V1 saved abc\n",
        b"BIGBUD_WORKSPACE_PATCH_V1 refused nonsense\n",
        b"OTHER ok 1\n",
    ] {
        assert_eq!(parse(bad), None);
    }
    assert_eq!(
        parse(
            format!(
                "BIGBUD_WORKSPACE_PATCH_V1 refused conflict {}\n",
                "a".repeat(64)
            )
            .as_bytes()
        ),
        Some(Answer::Refused(Refused::Conflict(Some("a".repeat(64)))))
    );
}

#[test]
fn a_session_the_master_refused_never_reached_the_host() {
    use std::os::unix::process::ExitStatusExt;
    let output = |code: i32, stdout: &[u8], stderr: &[u8]| process::Output {
        status: std::process::ExitStatus::from_raw(code << 8),
        stdout: stdout.to_vec(),
        stderr: stderr.to_vec(),
        truncated: false,
    };
    let refused = b"mm_send_fd: sendmsg(2): Message too long\r\nmux_client_request_session: send fds failed\r\n";
    assert!(session_refused(&output(255, b"", refused)));
    // A dropped connection after the command started is not a refusal.
    assert!(!session_refused(&output(
        255,
        b"",
        b"Connection to host closed by remote host.\r\n"
    )));
    assert!(!session_refused(&output(
        0,
        b"BIGBUD_WORKSPACE_PATCH_V1 ok 0\n",
        refused
    )));
    for pre_launch in [
        &b"mux_client_request_session: session request failed: Session open refused by peer\r\n"[..],
        b"mux_client_request_session: master refused session request: Permission denied\r\n",
    ] {
        assert!(session_refused(&output(255, b"", pre_launch)));
    }
    // Review finding 3: `read from master failed` can follow a session whose command already
    // started, so it is never taken as "never launched".
    assert!(!session_refused(&output(
        255,
        b"",
        b"mux_client_request_session: read from master failed: Broken pipe\r\n"
    )));
}
