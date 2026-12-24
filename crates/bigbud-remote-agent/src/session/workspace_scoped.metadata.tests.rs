use super::*;
use crate::AgentSession;
use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};

#[test]
fn machine_identity_matches_workspace_mode_without_echoing_the_native_id() {
    let raw = "0123456789ABCDEF0123456789ABCDEF\n";
    assert_eq!(
        machine_identity(raw).as_deref(),
        Some("machine-v1:3039270ecc13d53109512de2c01674f71be54208925e7442dcc6a847f8b2decd")
    );
    for invalid in [
        "",
        "00000000000000000000000000000000",
        "not-a-machine-id",
        &"a".repeat(129),
    ] {
        assert!(machine_identity(invalid).is_none());
    }
}

#[test]
fn unverified_supervisors_never_issue_metadata_or_file_capabilities() {
    let mut session = AgentSession::new().unwrap();
    let frame = v1::Frame {
        payload: Some(Payload::ClientHello(
            crate::session::core::workspace_scoped::tests::hello(),
        )),
    };
    let Some(Payload::AgentHello(hello)) = session.handle(frame).unwrap().payload else {
        panic!("expected hello")
    };
    assert!(
        !hello
            .capabilities
            .iter()
            .any(|cap| cap.name.starts_with("workspace.scoped-"))
    );
    let frame = v1::Frame {
        payload: Some(Payload::ScopedMetadataRequest(
            v1::ScopedMetadataRequest::default(),
        )),
    };
    assert!(session.handle(frame).is_err());
}

#[test]
fn probes_metadata_without_content_permission_and_rejects_identity_or_path_drift() {
    let owner = Identity {
        host: "host".into(),
        account: "uid:65534".into(),
    };
    let mut request = v1::ScopedMetadataRequest {
        request_id: "id".into(),
        agent_epoch: "epoch".into(),
        ..Default::default()
    };
    assert!(owner.probe("other", &request).is_err());
    assert_eq!(
        owner.probe("epoch", &request).unwrap().account_identity,
        "uid:65534"
    );
    let base = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("bb-meta-{}", std::process::id()));
    fs::create_dir(&base).unwrap();
    let root = base.to_str().unwrap();
    let file = base.join("file");
    fs::write(&file, b"private bytes").unwrap();
    fs::set_permissions(&file, fs::Permissions::from_mode(0o000)).unwrap();
    request.path = format!("{root}/file");
    request.scope = "file".into();
    assert!(owner.probe("epoch", &request).is_err());
    request.host_identity = owner.host.clone();
    request.account_identity = owner.account.clone();
    let found = owner.probe("epoch", &request).unwrap();
    assert_eq!(found.canonical_root, root);
    assert_eq!(found.leaf, "file");
    assert!(!found.leaf_identity.is_empty() && !found.absent);
    assert!(found.measurement.is_none());
    let pins = v1::ScopedMeasure {
        root_identity: found.root_identity.clone(),
        leaf_identity: found.leaf_identity.clone(),
    };
    request.measure = Some(pins.clone());
    let measured = owner.probe("epoch", &request).unwrap();
    assert_eq!(measured.measurement.unwrap().size_bytes, 13);
    for wrong in [
        v1::ScopedMeasure {
            root_identity: "other".into(),
            ..pins.clone()
        },
        v1::ScopedMeasure {
            leaf_identity: "other".into(),
            ..pins.clone()
        },
    ] {
        request.measure = Some(wrong);
        assert!(owner.probe("epoch", &request).is_err());
    }
    request.measure = Some(pins.clone());
    fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
    let handle = fs::File::options().write(true).open(&file).unwrap();
    for size in [0, 65_536] {
        handle.set_len(size).unwrap();
        let measured = owner.probe("epoch", &request).unwrap();
        assert_eq!(u64::from(measured.measurement.unwrap().size_bytes), size);
    }
    handle.set_len(65_537).unwrap();
    assert!(owner.probe("epoch", &request).is_err());
    handle.set_len(1).unwrap();
    request.path = format!("{root}/new");
    assert!(owner.probe("epoch", &request).is_err());
    request.measure = None;
    let absent = owner.probe("epoch", &request).unwrap();
    assert!(absent.absent && absent.leaf_identity.is_empty());
    assert!(!base.join("new").exists());
    symlink("file", base.join("link")).unwrap();
    symlink(".", base.join("jump")).unwrap();
    fs::hard_link(&file, base.join("alias")).unwrap();
    for suffix in [
        "file",
        "link",
        "jump/file",
        "a/../file",
        "missing/file",
        "./file",
        "/file",
    ] {
        request.path = format!("{root}/{suffix}");
        request.measure = None;
        assert!(owner.probe("epoch", &request).is_err());
        request.measure = Some(pins.clone());
        assert!(owner.probe("epoch", &request).is_err());
    }
    request.path = root.to_owned();
    request.scope = "subtree".into();
    assert!(owner.probe("epoch", &request).is_err());
    request.measure = None;
    let folder = owner.probe("epoch", &request).unwrap();
    assert_eq!(folder.root_identity, found.root_identity);
    assert_eq!(folder.leaf_identity, folder.root_identity);
    assert!(folder.leaf.is_empty());
    fs::remove_dir_all(base).unwrap();
}
