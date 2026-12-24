use super::*;
use crate::workspace::{content_sha256, scoped::file_identity};
use std::fs;

#[allow(clippy::panic)] // A wrong response type is a test failure.
fn unpack(frame: v1::Frame) -> v1::ScopedCopyResponse {
    let Some(v1::frame::Payload::ScopedCopyResponse(reply)) = frame.payload else {
        panic!("expected copy reply")
    };
    reply
}

fn step(stream: &v1::ScopedCopyResponse, id: &str, action: &str) -> v1::ScopedCopyStepRequest {
    v1::ScopedCopyStepRequest {
        request_id: format!("{action}-{}", stream.offset),
        agent_epoch: "epoch".into(),
        revision: 2,
        binding_digest: stream.binding_digest.clone(),
        open_request_id: id.into(),
        handle: stream.handle.clone(),
        action: action.into(),
        offset: stream.offset,
        digest: stream.digest.clone(),
        ..Default::default()
    }
}

#[test]
fn scoped_copy_guards_order_integrity_and_publication() {
    let root = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("bb-scoped-stream-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let path = root.join("source");
    let content = vec![42; 3 * 262144 + 3];
    fs::write(&path, &content).unwrap();
    let mut owner = ScopedFiles {
        dedicated: true,
        ..Default::default()
    };
    let mut caps = vec![];
    owner.negotiate(&super::super::tests::hello(), &mut caps);
    assert!(
        caps.iter()
            .any(|c| c.name == "workspace.scoped-read" && c.minor >= 1)
    );
    assert!(
        caps.iter()
            .any(|c| c.name == "workspace.scoped-create" && c.minor >= 2)
    );
    let source = v1::ScopedCopyOpenRequest {
        request_id: "source".into(),
        agent_epoch: "epoch".into(),
        binding_digest: "a".repeat(64),
        revision: 2,
        role: "read".into(),
        canonical_root: root.to_str().unwrap().into(),
        root_identity: file_identity(&fs::File::open(&root).unwrap()).unwrap(),
        leaf: "source".into(),
        leaf_identity: file_identity(&fs::File::open(&path).unwrap()).unwrap(),
        ..Default::default()
    };
    let mut reader = unpack(owner.open_copy(&source, "epoch"));
    assert_eq!(reader.version, content_sha256(&content));
    let target = v1::ScopedCopyOpenRequest {
        request_id: "dest".into(),
        role: "create".into(),
        leaf: "dest".into(),
        leaf_identity: String::new(),
        expected_size: reader.size,
        expected_version: reader.version.clone(),
        ..source.clone()
    };
    let mut writer = unpack(owner.open_copy(&target, "epoch"));
    assert_eq!(writer.error_code, "");
    let mut bad = step(&writer, "dest", "write");
    bad.offset += 1;
    bad.content = vec![1];
    assert_eq!(
        unpack(owner.step_copy(&bad, "epoch")).error_code,
        "SCOPED_STALE"
    );
    writer = unpack(owner.open_copy(&target, "epoch"));
    let premature = step(&writer, "dest", "publish");
    assert!(!unpack(owner.step_copy(&premature, "epoch")).published);
    assert!(!root.join("dest").exists());
    writer = unpack(owner.open_copy(&target, "epoch"));
    while reader.offset < reader.size {
        let mut read = step(&reader, "source", "read");
        read.limit = 262144;
        reader = unpack(owner.step_copy(&read, "epoch"));
        assert!(reader.error_code.is_empty() && !reader.content.is_empty());
        let mut write = step(&writer, "dest", "write");
        write.content = reader.content.clone();
        writer = unpack(owner.step_copy(&write, "epoch"));
        assert_eq!(writer.offset, reader.offset);
        assert_eq!(writer.digest, reader.digest);
    }
    assert_eq!(writer.digest, reader.version);
    assert!(!root.join("dest").exists());
    let publish = step(&writer, "dest", "publish");
    assert!(unpack(owner.step_copy(&publish, "epoch")).published);
    assert_eq!(
        unpack(owner.step_copy(&publish, "epoch")).error_code,
        "SCOPED_STALE"
    );
    assert_eq!(
        unpack(owner.open_copy(&target, "epoch")).error_code,
        "SCOPED_CONFLICT"
    );
    assert_eq!(fs::read(root.join("dest")).unwrap(), content);
    let cancel = step(&reader, "source", "close");
    assert!(unpack(owner.step_copy(&cancel, "epoch")).closed);
    assert!(unpack(owner.step_copy(&cancel, "epoch")).closed);
    assert!(owner.leases.is_empty());
    fs::write(&path, vec![77; content.len()]).unwrap();
    let changed = v1::ScopedCopyOpenRequest {
        expected_size: reader.size,
        expected_version: reader.version,
        ..source
    };
    assert_eq!(
        unpack(owner.open_copy(&changed, "epoch")).error_code,
        "SCOPED_STALE"
    );
    fs::remove_dir_all(root).unwrap();
}
