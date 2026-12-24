//! Exercise isolation across real owner lifetimes. Metadata::created is not
//! available on Linux musl; the native unit fixtures use descriptor statx there.
#![cfg(any(target_os = "macos", all(target_os = "linux", target_env = "gnu")))]
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use bigbud_protocol::{DEFAULT_MAX_FRAME_BYTES, read_frame, v1, write_frame};
use bigbud_remote_agent::workspace::content_sha256;
use std::fs;
use std::os::unix::fs::{DirBuilderExt, MetadataExt};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Barrier;
use v1::frame::Payload;

struct Fixture(PathBuf);
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
struct Owner {
    child: Child,
    epoch: String,
}
impl Drop for Owner {
    fn drop(&mut self) {
        drop(self.child.stdin.take());
        assert!(self.child.wait().unwrap().success());
    }
}
impl Owner {
    fn open(root: &Path) -> Self {
        let child = Command::new(env!("CARGO_BIN_EXE_bigbud-remote-agent"))
            .env_clear()
            .env("HOME", root)
            .env("TMPDIR", root)
            .env("BIGBUD_SCOPED_PUBLICATION_DIR", root)
            .arg("--ephemeral")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut owner = Self {
            child,
            epoch: String::new(),
        };
        let Payload::AgentHello(hello) = owner.request(Payload::ClientHello(v1::ClientHello {
            protocol_major: 1,
            protocol_minor: 12,
            client_instance_id: "test".into(),
            connection_id: "private".into(),
            max_frame_bytes: DEFAULT_MAX_FRAME_BYTES as u64,
            ..Default::default()
        })) else {
            panic!("expected hello")
        };
        assert!(
            hello
                .capabilities
                .iter()
                .any(|c| c.name == "workspace.scoped-create" && c.major == 1 && c.minor == 4)
        );
        owner.epoch = hello.agent_epoch;
        owner
    }
    fn request(&mut self, payload: Payload) -> Payload {
        write_frame(
            self.child.stdin.as_mut().unwrap(),
            &v1::Frame {
                payload: Some(payload),
            },
            DEFAULT_MAX_FRAME_BYTES,
        )
        .unwrap();
        read_frame(self.child.stdout.as_mut().unwrap(), DEFAULT_MAX_FRAME_BYTES)
            .unwrap()
            .unwrap()
            .payload
            .unwrap()
    }
    fn stage(&mut self, r: &v1::ScopedPublicationRequest) -> v1::ScopedPublicationRequest {
        let open_request_id = "stage".to_owned();
        let Payload::ScopedCreateResponse(reply) = self.request(Payload::ScopedCreateStageRequest(
            v1::ScopedCreateStageRequest {
                request_id: open_request_id.clone(),
                agent_epoch: self.epoch.clone(),
                canonical_root: r.canonical_root.clone(),
                root_identity: r.root_identity.clone(),
                leaf: r.leaf.clone(),
                binding_digest: "b".repeat(64),
                revision: r.revision,
                content: b"data".to_vec(),
                sha256: r.version.clone(),
            },
        )) else {
            panic!("expected stage")
        };
        assert!(reply.error_code.is_empty());
        v1::ScopedPublicationRequest {
            handle: reply.handle,
            binding_digest: reply.binding_digest,
            action: "publish".into(),
            open_request_id,
            ..r.clone()
        }
    }
    fn send(&mut self, r: &v1::ScopedPublicationRequest) -> String {
        let mut request = r.clone();
        request.agent_epoch = self.epoch.clone();
        let Payload::ScopedPublicationResponse(response) =
            self.request(Payload::ScopedPublicationRequest(request))
        else {
            panic!("expected receipt")
        };
        assert_eq!(response.publication_id, r.publication_id);
        response.status
    }
}

#[test]
fn exact_retirement_is_cross_process_and_a_new_stage_cannot_replay_an_old_id() {
    let root = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("bb-retire-{}", std::process::id()));
    fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
    let fixture = Fixture(root);
    let meta = fixture.0.metadata().unwrap();
    let birth = meta
        .created()
        .unwrap()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let mut query = v1::ScopedPublicationRequest {
        request_id: "publication".into(),
        host_id: "host".into(),
        account_id: "account".into(),
        canonical_root: fixture.0.to_str().unwrap().into(),
        root_identity: format!("{}:{}:{birth}", meta.dev(), meta.ino()),
        leaf: "new".into(),
        revision: 2,
        task_revision: 7,
        version: content_sha256(b"data"),
        size: 4,
        action: "status".into(),
        ..Default::default()
    };
    let mut first = Owner::open(&fixture.0);
    let mut publish = first.stage(&query);
    let base = "a".repeat(64);
    query.publication_id = format!("v2:{base}:{}", content_sha256(publish.handle.as_bytes()));
    publish.publication_id = query.publication_id.clone();
    assert_eq!(first.send(&publish), "confirmed");
    drop(first);
    let mut a = Owner::open(&fixture.0);
    let mut b = Owner::open(&fixture.0);
    assert_eq!(a.send(&query), "confirmed");
    let retire = v1::ScopedPublicationRequest {
        action: "retire".into(),
        ..query.clone()
    };
    assert_eq!(
        a.send(&v1::ScopedPublicationRequest {
            handle: publish.handle.clone(),
            ..retire.clone()
        }),
        "unknown"
    );
    assert_eq!(
        b.send(&v1::ScopedPublicationRequest {
            task_revision: 8,
            ..retire.clone()
        }),
        "unknown"
    );
    assert_eq!(a.send(&query), "confirmed");
    let barrier = Barrier::new(2);
    std::thread::scope(|scope| {
        let first = scope.spawn(|| {
            barrier.wait();
            a.send(&retire)
        });
        barrier.wait();
        assert_eq!(b.send(&retire), "retired");
        assert_eq!(first.join().unwrap(), "retired");
    });
    assert_eq!(b.send(&query), "unknown");
    drop((a, b));
    let mut next = Owner::open(&fixture.0);
    let dest = fixture.0.join("new");
    assert_eq!(fs::read(&dest).unwrap(), b"data");
    fs::remove_file(&dest).unwrap();
    let stale = next.stage(&query);
    assert_ne!(stale.handle, publish.handle);
    assert_eq!(next.send(&stale), "unknown");
    assert!(!dest.exists());
    let mut replacement = next.stage(&query);
    replacement.publication_id = format!(
        "v2:{base}:{}",
        content_sha256(replacement.handle.as_bytes())
    );
    assert_eq!(next.send(&replacement), "confirmed");
    assert_eq!(next.send(&retire), "retired");
    assert_eq!(next.send(&query), "unknown");
    query.publication_id = replacement.publication_id;
    assert_eq!(next.send(&query), "confirmed");
    fs::remove_file(&dest).unwrap();
    query.publication_id = base;
    let legacy = next.stage(&query);
    assert_eq!(next.send(&legacy), "confirmed");
    assert_eq!(
        next.send(&v1::ScopedPublicationRequest {
            action: "retire".into(),
            ..query.clone()
        }),
        "unknown"
    );
    assert_eq!(next.send(&query), "confirmed");
}
