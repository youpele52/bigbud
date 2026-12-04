#![cfg(unix)]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use std::fs;
use std::io::BufReader;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use bigbud_protocol::{
    DEFAULT_MAX_FRAME_BYTES, PROTOCOL_MAJOR, PROTOCOL_MINOR, read_frame, v1, write_frame,
};

static NEXT_ROOT: AtomicU64 = AtomicU64::new(0);

fn create_private_dir(path: impl AsRef<Path>) {
    fs::DirBuilder::new().mode(0o700).create(path).unwrap();
}

struct TestRoot(PathBuf);

impl TestRoot {
    fn new() -> Self {
        loop {
            let sequence = NEXT_ROOT.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "bigbud-transfer-process-{}-{sequence}",
                std::process::id()
            ));
            match fs::DirBuilder::new().mode(0o700).create(&path) {
                Ok(()) => return Self(path),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => panic!("create test root: {error}"),
            }
        }
    }
}

impl Drop for TestRoot {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Agent {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl Agent {
    fn spawn(home: &Path) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_bigbud-remote-agent"))
            .arg("--ephemeral")
            .env("HOME", home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let input = child.stdin.take().unwrap();
        let output = BufReader::new(child.stdout.take().unwrap());
        Self {
            child,
            input,
            output,
        }
    }

    fn send(&mut self, frame: &v1::Frame) {
        write_frame(&mut self.input, frame, DEFAULT_MAX_FRAME_BYTES).unwrap();
    }

    fn receive(&mut self) -> v1::Frame {
        read_frame(&mut self.output, DEFAULT_MAX_FRAME_BYTES)
            .unwrap()
            .expect("agent frame")
    }

    fn hello_and_open_workspace(&mut self, root: &Path) {
        self.send(&v1::Frame {
            payload: Some(v1::frame::Payload::ClientHello(v1::ClientHello {
                protocol_major: PROTOCOL_MAJOR,
                protocol_minor: PROTOCOL_MINOR,
                client_instance_id: "process-transfer-test".to_owned(),
                connection_id: "transfer-process-test".to_owned(),
                server_nonce: "test-nonce".to_owned(),
                max_frame_bytes: DEFAULT_MAX_FRAME_BYTES as u64,
            })),
        });
        assert!(matches!(
            self.receive().payload,
            Some(v1::frame::Payload::AgentHello(_))
        ));
        self.send(&v1::Frame {
            payload: Some(v1::frame::Payload::WorkspaceOpenRequest(
                v1::WorkspaceOpenRequest {
                    request_id: "workspace-open".to_owned(),
                    workspace_handle: "workspace-1".to_owned(),
                    root: root.to_string_lossy().into_owned(),
                },
            )),
        });
        assert!(matches!(
            self.receive().payload,
            Some(v1::frame::Payload::WorkspaceOpenResponse(_))
        ));
    }

    fn replay_staged_manifest(&mut self, manifest: &v1::Frame, transfer_id: &[u8; 16]) {
        self.send(manifest);
        assert!(
            matches!(self.receive().payload, Some(v1::frame::Payload::TransferFileResult(result)) if result.transfer_id == transfer_id && result.index == 0 && result.state == 1 && result.error_code.is_empty())
        );
    }

    fn stop(&mut self) {
        if self.child.try_wait().unwrap().is_none() {
            let _killed = self.child.kill();
        }
        let _waited = self.child.wait();
    }
}

impl Drop for Agent {
    fn drop(&mut self) {
        self.stop();
    }
}

fn open_request(
    transfer_id: &[u8; 16],
    role: i32,
    destination: &[u8],
    sources: Vec<Vec<u8>>,
    resume: bool,
) -> v1::Frame {
    v1::Frame {
        payload: Some(v1::frame::Payload::TransferOpenRequest(Box::new(
            v1::TransferOpenRequest {
                request_id: "transfer-open".to_owned(),
                transfer_id: transfer_id.to_vec(),
                role,
                workspace_handle: "workspace-1".to_owned(),
                destination: destination.to_vec(),
                sources,
                placement: 1,
                resume,
                limits: Some(v1::TransferLimits {
                    max_entries: 1000,
                    max_total_bytes: 4 * 1024 * 1024,
                    credit_bytes: 8 * 1024 * 1024,
                }),
            },
        ))),
    }
}

#[test]
fn two_ephemeral_agents_upload_resume_after_receiver_restart_and_cancel() {
    exercise_restart(false, false);
}

#[test]
fn legacy_receiver_replays_same_manifest_after_restart_but_refuses_cold_commit() {
    exercise_restart(false, true);
}

#[test]
fn cold_terminal_commit_returns_the_published_absolute_path() {
    exercise_restart(true, false);
}

fn exercise_restart(terminal: bool, legacy: bool) {
    let root = TestRoot::new();
    let sender_home = root.0.join("sender-home");
    let receiver_home = root.0.join("receiver-home");
    let source_root = root.0.join("source");
    let destination_root = root.0.join("destination");
    create_private_dir(&sender_home);
    create_private_dir(&receiver_home);
    create_private_dir(&source_root);
    create_private_dir(&destination_root);
    create_private_dir(destination_root.join("dest"));
    fs::write(
        source_root.join("payload.txt"),
        b"two-process transfer payload",
    )
    .unwrap();

    let mut sender = Agent::spawn(&sender_home);
    let mut receiver = Agent::spawn(&receiver_home);
    sender.hello_and_open_workspace(&source_root);
    receiver.hello_and_open_workspace(&destination_root);
    let transfer_id = [0x71; 16];
    sender.send(&open_request(
        &transfer_id,
        1,
        b"",
        vec![b"payload.txt".to_vec()],
        false,
    ));
    assert!(matches!(
        sender.receive().payload,
        Some(v1::frame::Payload::TransferOpenResponse(_))
    ));
    let manifest_frame = sender.receive();
    assert!(matches!(
        manifest_frame.payload,
        Some(v1::frame::Payload::TransferManifest(_))
    ));
    let receiver_open = |resume| {
        let role = if terminal || legacy { 2 } else { 3 };
        let mut frame = open_request(&transfer_id, role, b"dest", Vec::new(), resume);
        if terminal
            && let Some(v1::frame::Payload::TransferOpenRequest(request)) = &mut frame.payload
        {
            request.placement = 2;
            request.workspace_handle.clear();
        }
        frame
    };
    receiver.send(&receiver_open(false));
    assert!(matches!(
        receiver.receive().payload,
        Some(v1::frame::Payload::TransferOpenResponse(_))
    ));
    receiver.send(&manifest_frame);
    let file_request = receiver.receive();
    assert!(matches!(
        file_request.payload,
        Some(v1::frame::Payload::TransferFileRequest(_))
    ));
    sender.send(&file_request);
    let delta = sender.receive();
    assert!(matches!(
        delta.payload,
        Some(v1::frame::Payload::TransferDelta(_))
    ));
    receiver.send(&delta);
    let credit = receiver.receive();
    assert!(matches!(
        credit.payload,
        Some(v1::frame::Payload::TransferCredit(_))
    ));
    sender.send(&credit);
    let staged = receiver.receive();
    assert!(matches!(
        staged.payload,
        Some(v1::frame::Payload::TransferFileResult(result)) if result.state == 1
    ));
    receiver.stop();

    let mut resumed_receiver = Agent::spawn(&receiver_home);
    resumed_receiver.hello_and_open_workspace(&destination_root);
    resumed_receiver.send(&receiver_open(true));
    assert!(matches!(
        resumed_receiver.receive().payload,
        Some(v1::frame::Payload::TransferOpenResponse(response)) if response.resume.is_some()
    ));
    sender.stop();
    fs::remove_file(source_root.join("payload.txt")).unwrap();
    fs::write(destination_root.join("dest/payload.txt"), b"prior").unwrap();
    let commit_id = [0x72; 16];
    resumed_receiver.send(&open_request(&commit_id, 2, b"dest", Vec::new(), false));
    assert!(matches!(
        resumed_receiver.receive().payload,
        Some(v1::frame::Payload::TransferOpenResponse(_))
    ));
    resumed_receiver.send(&v1::Frame {
        payload: Some(v1::frame::Payload::TransferControlRequest(Box::new(
            v1::TransferControlRequest {
                request_id: "cancel".to_owned(),
                transfer_id: commit_id.to_vec(),
                action: 4,
            },
        ))),
    });
    assert!(matches!(
        resumed_receiver.receive().payload,
        Some(v1::frame::Payload::TransferControlResponse(response)) if response.state == 5
    ));
    let commit = v1::Frame {
        payload: Some(v1::frame::Payload::TransferControlRequest(Box::new(
            v1::TransferControlRequest {
                request_id: "commit".to_owned(),
                transfer_id: transfer_id.to_vec(),
                action: 3,
            },
        ))),
    };
    if !terminal {
        let map = destination_root.join(format!("dest/.bigbud-xfer-{}/path-map", "71".repeat(16)));
        let original = fs::read(&map).unwrap();
        let mut modified = original.clone();
        if legacy {
            modified.get_mut(..8).unwrap().copy_from_slice(b"BBXPATH1");
            modified.truncate(61);
        } else {
            let last_path_byte = modified.len() - 5;
            *modified.get_mut(last_path_byte).unwrap() ^= 1;
        }
        fs::write(&map, modified).unwrap();
        resumed_receiver.send(&commit);
        assert!(
            matches!(resumed_receiver.receive().payload, Some(v1::frame::Payload::TransferControlResponse(response)) if response.error_code == "TRANSFER_UNKNOWN")
        );
        assert!(!destination_root.join("dest/payload (2).txt").exists());
        if legacy {
            resumed_receiver.replay_staged_manifest(&manifest_frame, &transfer_id);
        } else {
            fs::write(map, original).unwrap();
        }
    }
    resumed_receiver.send(&commit);
    let receipt = resumed_receiver.receive();
    assert!(
        matches!(&receipt.payload, Some(v1::frame::Payload::TransferControlResponse(response)) if response.state == 4 && response.published.len() == 1 && response.published.first().unwrap().renamed != terminal),
        "{receipt:?}"
    );
    resumed_receiver.stop();
    let mut fresh = Agent::spawn(&receiver_home);
    fresh.hello_and_open_workspace(&destination_root);
    fresh.send(&receiver_open(true));
    assert!(
        matches!(fresh.receive().payload, Some(v1::frame::Payload::TransferOpenResponse(response)) if response.resume.is_some())
    );
    if legacy {
        fresh.replay_staged_manifest(&manifest_frame, &transfer_id);
    }
    fresh.send(&commit);
    assert_eq!(fresh.receive(), receipt);
    if terminal {
        let published = receiver_home
            .join(format!(
                ".bigbud/transfers/dest/{}/payload.txt",
                "71".repeat(16)
            ))
            .canonicalize()
            .unwrap();
        assert!(
            matches!(receipt.payload, Some(v1::frame::Payload::TransferControlResponse(response)) if response.published.first().unwrap().relative_path == published.as_os_str().as_encoded_bytes())
        );
        assert_eq!(
            fs::read(published).unwrap(),
            b"two-process transfer payload"
        );
        return;
    }
    assert_eq!(
        fs::read(destination_root.join("dest/payload.txt")).unwrap(),
        b"prior"
    );
    assert_eq!(
        fs::read(destination_root.join("dest/payload (2).txt")).unwrap(),
        b"two-process transfer payload"
    );
    assert!(!destination_root.join("dest/payload (3).txt").exists());
    if !legacy {
        fresh.stop();
        let mut cleanup_agent = Agent::spawn(&receiver_home);
        cleanup_agent.hello_and_open_workspace(&destination_root);
        let cleanup = |request_id: &str| {
            let mut frame = open_request(&transfer_id, 4, b"dest", Vec::new(), false);
            if let Some(v1::frame::Payload::TransferOpenRequest(request)) = &mut frame.payload {
                request.request_id = request_id.to_owned();
                request.limits = None;
            }
            frame
        };
        cleanup_agent.send(&cleanup("remove-committed-stage"));
        assert!(
            matches!(cleanup_agent.receive().payload, Some(v1::frame::Payload::TransferOpenResponse(response)) if response.error_code.is_empty())
        );
        assert!(
            !destination_root
                .join(format!("dest/.bigbud-xfer-{}", "71".repeat(16)))
                .exists()
        );
        assert_eq!(
            fs::read(destination_root.join("dest/payload (2).txt")).unwrap(),
            b"two-process transfer payload"
        );
        cleanup_agent.send(&cleanup("remove-absent-stage"));
        assert!(
            matches!(cleanup_agent.receive().payload, Some(v1::frame::Payload::TransferOpenResponse(response)) if response.error_code.is_empty())
        );
    }
}
