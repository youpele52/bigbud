#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use std::fs;
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use bigbud_protocol::{
    DEFAULT_MAX_FRAME_BYTES, PROTOCOL_MAJOR, PROTOCOL_MINOR, read_frame, v1, write_frame,
};

static NEXT_ROOT: AtomicU64 = AtomicU64::new(0);

struct TestRoot(PathBuf);

impl TestRoot {
    fn new() -> Self {
        loop {
            let sequence = NEXT_ROOT.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "bigbud-transfer-process-{}-{sequence}",
                std::process::id()
            ));
            match fs::create_dir(&path) {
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
    let root = TestRoot::new();
    let sender_home = root.0.join("sender-home");
    let receiver_home = root.0.join("receiver-home");
    let source_root = root.0.join("source");
    let destination_root = root.0.join("destination");
    fs::create_dir(&sender_home).unwrap();
    fs::create_dir(&receiver_home).unwrap();
    fs::create_dir(&source_root).unwrap();
    fs::create_dir(&destination_root).unwrap();
    fs::create_dir(destination_root.join("dest")).unwrap();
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
    let manifest = match manifest_frame.payload.as_ref() {
        Some(v1::frame::Payload::TransferManifest(manifest)) => (**manifest).clone(),
        _ => panic!("sender manifest frame"),
    };
    receiver.send(&open_request(&transfer_id, 2, b"dest", Vec::new(), false));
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
    resumed_receiver.send(&open_request(&transfer_id, 2, b"dest", Vec::new(), true));
    assert!(matches!(
        resumed_receiver.receive().payload,
        Some(v1::frame::Payload::TransferOpenResponse(response)) if response.resume.is_some()
    ));
    resumed_receiver.send(&v1::Frame {
        payload: Some(v1::frame::Payload::TransferManifest(Box::new(manifest))),
    });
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
    resumed_receiver.send(&v1::Frame {
        payload: Some(v1::frame::Payload::TransferControlRequest(Box::new(
            v1::TransferControlRequest {
                request_id: "commit".to_owned(),
                transfer_id: transfer_id.to_vec(),
                action: 3,
            },
        ))),
    });
    assert!(matches!(
        resumed_receiver.receive().payload,
        Some(v1::frame::Payload::TransferControlResponse(response)) if response.state == 4
    ));
    assert_eq!(
        fs::read(destination_root.join("dest/payload.txt")).unwrap(),
        b"two-process transfer payload"
    );
}
