use super::*;

pub(super) fn hello() -> v1::ClientHello {
    v1::ClientHello {
        protocol_major: 1,
        protocol_minor: 12,
        connection_id: "connection".into(),
        client_instance_id: "client".into(),
        max_frame_bytes: 1024 * 1024,
        ..Default::default()
    }
}

#[test]
fn no_scoped_read_on_shared_or_legacy_sessions() {
    let mut session = AgentSession::new().unwrap();
    let mut caps = Vec::new();
    session.scoped_files.negotiate(&hello(), &mut caps);
    assert!(caps.is_empty());
    session.enable_dedicated_scoped_files();
    for request in [
        v1::ClientHello {
            protocol_minor: 11,
            ..hello()
        },
        v1::ClientHello {
            max_frame_bytes: 1024,
            ..hello()
        },
        v1::ClientHello {
            connection_id: String::new(),
            ..hello()
        },
    ] {
        session.scoped_files.negotiate(&request, &mut caps);
        assert!(caps.is_empty());
    }
    session.scoped_files.negotiate(&hello(), &mut caps);
    assert_eq!(
        caps.len(),
        3 * usize::from(cfg!(any(target_os = "macos", target_os = "linux")))
    );
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn reads_require_live_matching_one_shot_handles() {
    use std::fs;
    use std::time::Instant;
    let identity = |path: &std::path::Path| {
        crate::workspace::scoped::file_identity(&fs::File::open(path).unwrap()).unwrap()
    };
    let root = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("bigbud-scoped-handles-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let leaf = root.join("item");
    fs::write(&leaf, b"data").unwrap();
    let mut owner = ScopedFiles {
        dedicated: true,
        ..Default::default()
    };
    owner.negotiate(&hello(), &mut vec![]);
    let bind = v1::ScopedReadBindRequest {
        request_id: "request".into(),
        agent_epoch: "epoch".into(),
        canonical_root: root.to_str().unwrap().into(),
        root_identity: identity(&root),
        relative_path: "item".into(),
        leaf_identity: identity(&leaf),
        binding_digest: "a".repeat(64),
        revision: 2,
        max_bytes: 4,
    };
    let issue = |owner: &mut ScopedFiles| v1::ScopedReadRequest {
        request_id: "consume".into(),
        handle: owner.open(&bind).unwrap().handle,
        binding_digest: bind.binding_digest.clone(),
        revision: 2,
    };
    let read = issue(&mut owner);
    assert_eq!(owner.read(&read).unwrap().content, b"data");
    assert!(owner.read(&read).is_err());
    let mut wrong = issue(&mut owner);
    wrong.revision += 1;
    assert!(owner.read(&wrong).is_err());
    let mut changed = issue(&mut owner);
    changed.binding_digest = "b".repeat(64);
    assert!(owner.read(&changed).is_err());
    let expired = issue(&mut owner);
    owner.leases.get_mut(&expired.handle).unwrap().expires = Instant::now();
    assert!(owner.read(&expired).is_err());
    let previous = issue(&mut owner);
    owner.negotiate(&hello(), &mut vec![]);
    assert!(owner.read(&previous).is_err());
    verify_directory(&mut owner, &bind, &root);
    verify_create(&mut owner, &bind, &root);
    fs::remove_dir_all(root).unwrap();
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn verify_create(
    owner: &mut ScopedFiles,
    bind: &v1::ScopedReadBindRequest,
    root: &std::path::Path,
) {
    use v1::frame::Payload;
    fn reply(frame: v1::Frame) -> v1::ScopedCreateResponse {
        let Some(Payload::ScopedCreateResponse(response)) = frame.payload else {
            panic!("expected scoped create reply")
        };
        response
    }
    let content = b"new".to_vec();
    let request = v1::ScopedCreateStageRequest {
        request_id: "stage".into(),
        agent_epoch: bind.agent_epoch.clone(),
        canonical_root: bind.canonical_root.clone(),
        root_identity: bind.root_identity.clone(),
        leaf: "proposal".into(),
        binding_digest: bind.binding_digest.clone(),
        revision: bind.revision,
        sha256: crate::workspace::content_sha256(&content),
        content,
    };
    let mut invalid = request.clone();
    invalid.content.push(0);
    assert_eq!(
        reply(owner.stage_create(invalid, "epoch")).error_code,
        "SCOPED_INVALID"
    );
    let stage = |owner: &mut ScopedFiles| {
        let staged = reply(owner.stage_create(request.clone(), "epoch"));
        assert!(staged.error_code.is_empty());
        assert!(!staged.published);
        assert!(!root.join("proposal").exists());
        v1::ScopedCreatePublishRequest {
            request_id: "publish".into(),
            revision: bind.revision,
            binding_digest: staged.binding_digest,
            handle: staged.handle,
        }
    };
    let first = stage(owner);
    let mut other = request.clone();
    other.request_id = "other".into();
    let second = reply(owner.stage_create(other, "epoch"));
    assert!(second.error_code.is_empty());
    let release = v1::ScopedCreateReleaseRequest {
        request_id: "release".into(),
        stage_request_id: request.request_id.clone(),
        agent_epoch: request.agent_epoch.clone(),
        binding_digest: request.binding_digest.clone(),
        revision: request.revision,
        sha256: request.sha256.clone(),
        handle: first.handle.clone(),
    };
    let drop_exact = |owner: &mut ScopedFiles, r: &v1::ScopedCreateReleaseRequest| {
        let Some(Payload::ScopedCreateReleaseResponse(reply)) =
            owner.release_create(r, "epoch").payload
        else {
            panic!("expected release reply")
        };
        reply.released
    };
    for wrong in [
        v1::ScopedCreateReleaseRequest {
            revision: release.revision + 1,
            ..release.clone()
        },
        v1::ScopedCreateReleaseRequest {
            handle: second.handle.clone(),
            ..release.clone()
        },
        v1::ScopedCreateReleaseRequest {
            binding_digest: "b".repeat(64),
            ..release.clone()
        },
        v1::ScopedCreateReleaseRequest {
            agent_epoch: "old".into(),
            ..release.clone()
        },
    ] {
        assert!(!drop_exact(owner, &wrong));
        assert!(owner.leases.contains_key(&first.handle));
    }
    assert!(drop_exact(owner, &release));
    assert!(drop_exact(owner, &release));
    assert!(owner.leases.contains_key(&second.handle));
    assert_eq!(
        reply(owner.publish_create(first)).error_code,
        "SCOPED_STALE"
    );
    assert!(drop_exact(
        owner,
        &v1::ScopedCreateReleaseRequest {
            stage_request_id: "other".into(),
            handle: String::new(),
            ..release.clone()
        }
    ));
    assert!(owner.leases.is_empty());
    let mut mismatch = stage(owner);
    mismatch.revision += 1;
    assert_eq!(
        reply(owner.publish_create(mismatch)).error_code,
        "SCOPED_STALE"
    );
    let wrong = stage(owner);
    assert!(
        owner
            .read(&v1::ScopedReadRequest {
                request_id: "wrong".into(),
                handle: wrong.handle.clone(),
                binding_digest: wrong.binding_digest.clone(),
                revision: wrong.revision
            })
            .is_err()
    );
    assert_eq!(
        reply(owner.publish_create(wrong)).error_code,
        "SCOPED_STALE"
    );
    let publish = stage(owner);
    assert!(reply(owner.publish_create(publish.clone())).published);
    assert_eq!(
        reply(owner.publish_create(publish)).error_code,
        "SCOPED_STALE"
    );
    assert!(drop_exact(owner, &release));
    assert_eq!(std::fs::read(root.join("proposal")).unwrap(), b"new");
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn verify_directory(
    owner: &mut ScopedFiles,
    bind: &v1::ScopedReadBindRequest,
    root: &std::path::Path,
) {
    use std::{fs, os::unix::fs::symlink};
    fn reply(frame: v1::Frame) -> v1::ScopedListResponse {
        let Some(v1::frame::Payload::ScopedListResponse(response)) = frame.payload else {
            panic!("list reply")
        };
        response
    }
    fs::create_dir(root.join("child")).unwrap();
    fs::write(root.join("child/secret"), "not listed").unwrap();
    symlink("child", root.join("link")).unwrap();
    fs::hard_link(root.join("child/secret"), root.join("alias")).unwrap();
    let issue = |owner: &mut ScopedFiles, max_entries| {
        let bound = reply(owner.bind_list(
            v1::ScopedListBindRequest {
                request_id: "list-bind".into(),
                agent_epoch: bind.agent_epoch.clone(),
                canonical_root: bind.canonical_root.clone(),
                root_identity: bind.root_identity.clone(),
                binding_digest: bind.binding_digest.clone(),
                revision: bind.revision,
                max_entries,
            },
            "epoch",
        ));
        assert!(bound.error_code.is_empty());
        v1::ScopedListRequest {
            request_id: "list".into(),
            handle: bound.handle,
            binding_digest: bind.binding_digest.clone(),
            revision: bind.revision,
        }
    };
    let request = issue(owner, 10);
    let listed = reply(owner.consume_list(request.clone()));
    assert!(!listed.truncated);
    assert_eq!(
        listed
            .entries
            .iter()
            .map(|e| (e.name.as_str(), e.kind.as_str()))
            .collect::<Vec<_>>(),
        vec![("child", "directory"), ("item", "file")]
    );
    assert_eq!(listed.entries[1].identity, bind.leaf_identity);
    assert_eq!(
        reply(owner.consume_list(request)).error_code,
        "SCOPED_STALE"
    );
    let request = issue(owner, 1);
    let limited = reply(owner.consume_list(request));
    assert!(limited.truncated && limited.entries.len() <= 1);
    let request = issue(owner, 10);
    let moved = root.with_extension("swapped");
    fs::rename(root, &moved).unwrap();
    fs::create_dir(root).unwrap();
    let rejected = reply(owner.consume_list(request));
    fs::remove_dir(root).unwrap();
    fs::rename(moved, root).unwrap();
    assert_eq!(rejected.error_code, "SCOPED_STALE");
    assert!(rejected.entries.is_empty());
}
