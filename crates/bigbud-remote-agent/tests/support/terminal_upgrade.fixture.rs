//! Helpers for in-place upgrades of a real terminal host.
#![allow(dead_code)]

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use bigbud_protocol::v1;

use super::fixture::{Client, Host, Payload, create_request};

pub const LOCAL: &[&str] = &["--local-desktop-host"];

/// Runs `--upgrade-supervisor` and returns its outcome line.
pub fn upgrade(host: &Host, flags: &[&str]) -> String {
    let output = Command::new(env!("CARGO_BIN_EXE_bigbud-remote-agent"))
        .arg("--upgrade-supervisor")
        .args(flags)
        .env("BIGBUD_AGENT_STATE_DIR", &host.state)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}\nhost log:\n{}",
        String::from_utf8_lossy(&output.stderr),
        log(host)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

pub fn log(host: &Host) -> String {
    std::fs::read_to_string(host.state.join("supervisor.log")).unwrap_or_default()
}

pub fn assert_upgraded(host: &Host) {
    let outcome = upgrade(host, &["--same-build"]);
    assert_eq!(outcome, "upgrade-complete", "host log:\n{}", log(host));
}

pub fn start_shell(client: &mut Client, pty_id: &str, script: &str) -> u64 {
    let response = client.create(create_request(pty_id, "/bin/sh", &["-c", script]));
    assert!(response.accepted, "{response:?}");
    response.pid
}

/// Asks for output after `after`; frames arrive through [`Transcript::read`].
pub fn attach(client: &mut Client, pty_id: &str, after: u64) -> v1::PtyAttachResponse {
    let request_id = client.request_id("attach");
    client.send(Payload::PtyAttachRequest(v1::PtyAttachRequest {
        request_id: request_id.clone(),
        pty_id: pty_id.to_owned(),
        after_sequence: after,
    }));
    match client
        .wait_for(|p| matches!(p, Payload::PtyAttachResponse(r) if r.request_id == request_id))
    {
        Payload::PtyAttachResponse(response) => response,
        _ => panic!("wait_for returned another frame"),
    }
}

pub fn type_line(client: &mut Client, pty_id: &str, sequence: u64, line: &str) {
    let request_id = client.request_id("input");
    client.send(Payload::PtyInput(v1::PtyInput {
        request_id: request_id.clone(),
        pty_id: pty_id.to_owned(),
        sequence,
        bytes: format!("{line}\n").into_bytes(),
    }));
    match client
        .wait_for(|p| matches!(p, Payload::PtyInputResponse(r) if r.request_id == request_id))
    {
        Payload::PtyInputResponse(response) => assert!(response.accepted, "{response:?}"),
        _ => panic!("wait_for returned another frame"),
    }
}

/// One terminal's output, joined across connections without a gap or a repeat.
#[derive(Default)]
pub struct Transcript {
    pub text: Vec<u8>,
    pub sequence: u64,
}

impl Transcript {
    pub fn push(&mut self, output: &v1::PtyOutput) {
        if output.sequence <= self.sequence {
            return;
        }
        assert_eq!(output.sequence, self.sequence + 1, "output was skipped");
        self.sequence = output.sequence;
        self.text.extend_from_slice(&output.bytes);
    }

    pub fn contains(&self, wanted: &str) -> bool {
        String::from_utf8_lossy(&self.text).contains(wanted)
    }

    /// Reads this terminal's output until `wanted` appears in it.
    pub fn read_until(&mut self, client: &mut Client, pty_id: &str, wanted: &str) {
        let deadline = Instant::now() + Duration::from_secs(30);
        while !self.contains(wanted) {
            assert!(Instant::now() < deadline, "{wanted:?} never appeared");
            match client.wait_for(|p| matches!(p, Payload::PtyOutput(o) if o.pty_id == pty_id)) {
                Payload::PtyOutput(output) => self.push(&output),
                _ => panic!("wait_for returned another frame"),
            }
        }
    }
}

/// Asks the host directly to become `binary`, and returns the reason it refused.
pub fn refused(client: &mut Client, binary: &Path, digest: &str) -> String {
    let request_id = client.request_id("upgrade");
    let request = v1::SupervisorUpgradeRequest {
        request_id: request_id.clone(),
        expected_epoch: client.hello.agent_epoch.clone(),
        binary_path: binary.to_string_lossy().into_owned(),
        expected_build_digest: digest.to_owned(),
    };
    client.send(Payload::SupervisorUpgradeRequest(Box::new(request)));
    match client.wait_for(
        |p| matches!(p, Payload::SupervisorUpgradeRefusal(r) if r.request_id == request_id),
    ) {
        Payload::SupervisorUpgradeRefusal(refusal) => refusal.reason,
        _ => panic!("wait_for returned another frame"),
    }
}

/// An executable shell script standing in for a new build.
pub fn fake_build(root: &Path, name: &str, body: &str) -> PathBuf {
    let path = root.join(name);
    std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
    path
}

pub fn alive(pid: u64) -> bool {
    Command::new("kill")
        .args(["-0", &pid.to_string()])
        .stderr(std::process::Stdio::null())
        .status()
        .unwrap()
        .success()
}

pub fn open_descriptors(pid: u32) -> usize {
    if let Ok(entries) = std::fs::read_dir(format!("/proc/{pid}/fd")) {
        return entries.count();
    }
    let output = Command::new("lsof")
        .args(["-n", "-P", "-a", "-d", "0-65535", "-p", &pid.to_string()])
        .output()
        .unwrap();
    String::from_utf8_lossy(&output.stdout).lines().count()
}
