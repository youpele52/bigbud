use super::*;
use sha2::{Digest, Sha256};

#[test]
fn receiver_replays_nested_rename_mapping_and_uses_raw_path_for_existing_basis() {
    let root = TestRoot::new();
    let probe = root.0.join("alias-probe");
    fs::create_dir(&probe).unwrap();
    fs::create_dir(probe.join("Parent")).unwrap();
    let aliases_collide = fs::create_dir(probe.join("parent")).is_err();
    fs::remove_dir_all(&probe).unwrap();
    if !aliases_collide {
        return;
    }

    fs::create_dir(root.0.join("dest")).unwrap();
    fs::create_dir(root.0.join("dest/parent")).unwrap();
    let payload = b"replacement payload";
    fs::write(
        root.0.join("dest/parent/child.bin"),
        vec![b'b'; payload.len()],
    )
    .unwrap();
    let id = [0x52; 16];
    let mut receiver = AgentSession::with_epoch("nested-path-receiver");
    receiver.handle(hello()).unwrap();
    open_workspace(&mut receiver, &root.0);
    receiver
        .handle_transfer_open(transfer_open(&id, 2, b"dest", Vec::new()))
        .unwrap();
    let entries = vec![
        bigbud_transfer::Entry {
            relative_path: b"Parent".to_vec(),
            kind: bigbud_transfer::EntryKind::Directory,
            skip: bigbud_transfer::EntrySkip::None,
            size: 0,
            mode: 0o755,
            mtime_ns: 0,
            link_target: None,
        },
        bigbud_transfer::Entry {
            relative_path: b"parent".to_vec(),
            kind: bigbud_transfer::EntryKind::Directory,
            skip: bigbud_transfer::EntrySkip::None,
            size: 0,
            mode: 0o755,
            mtime_ns: 0,
            link_target: None,
        },
        bigbud_transfer::Entry {
            relative_path: b"parent/child.bin".to_vec(),
            kind: bigbud_transfer::EntryKind::File,
            skip: bigbud_transfer::EntrySkip::None,
            size: payload.len() as u64,
            mode: 0o644,
            mtime_ns: 0,
            link_target: None,
        },
    ];
    let digest = bigbud_transfer::manifest_digest(&entries).unwrap();
    let manifest = manifest_frame(&id, &entries, digest);
    let requests = receiver.handle_transfer_manifest(manifest.clone()).unwrap();
    let request = requests
        .iter()
        .find_map(|frame| match &frame.payload {
            Some(Payload::TransferFileRequest(request)) => Some(request),
            _ => None,
        })
        .unwrap();
    assert_eq!(request.index, 2);
    assert_eq!(request.basis, 3, "basis lookup must use raw manifest path");

    receiver
        .handle_transfer_delta(v1::TransferDelta {
            transfer_id: id.to_vec(),
            index: 2,
            seq: 0,
            ops: vec![v1::TransferOp {
                op: Some(v1::transfer_op::Op::Literal(payload.to_vec())),
            }],
            last: true,
            file_sha256: Sha256::digest(payload).to_vec(),
            source_changed: false,
        })
        .unwrap();
    assert_eq!(
        fs::read(
            root.0.join(
                "dest/.bigbud-xfer-52525252525252525252525252525252/tree/parent (2)/child.bin"
            )
        )
        .unwrap(),
        payload,
    );
    drop(receiver);

    let mut resumed = AgentSession::with_epoch("nested-path-resume");
    resumed.handle(hello()).unwrap();
    open_workspace(&mut resumed, &root.0);
    let mut open = transfer_open(&id, 2, b"dest", Vec::new());
    open.resume = true;
    resumed.handle_transfer_open(open).unwrap();
    let replay_frames = resumed.handle_transfer_manifest(manifest).unwrap();
    assert!(
        !replay_frames
            .iter()
            .any(|frame| matches!(frame.payload, Some(Payload::TransferFileRequest(_))))
    );
    let committed = resumed
        .handle(v1::Frame {
            payload: Some(Payload::TransferControlRequest(Box::new(
                v1::TransferControlRequest {
                    request_id: "nested-commit".to_owned(),
                    transfer_id: id.to_vec(),
                    action: 3,
                },
            ))),
        })
        .unwrap();
    let Some(Payload::TransferControlResponse(response)) = committed.payload else {
        panic!("transfer control response")
    };
    assert_eq!(response.state, 4);
    let nested_path = b"parent (2) (2)/child.bin";
    assert!(
        response
            .published
            .iter()
            .any(|item| { item.index == 2 && item.relative_path == nested_path && item.renamed })
    );
    let repeated = commit_transfer(&mut resumed, &id);
    assert_eq!(repeated, response.published);
    assert_eq!(
        fs::read(root.0.join("dest/parent/child.bin")).unwrap(),
        vec![b'b'; payload.len()]
    );
    let names = fs::read_dir(root.0.join("dest"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect::<Vec<_>>();
    println!(
        "dest entries: {names:?}; published: {:?}",
        response.published
    );
    assert_eq!(
        fs::read(root.0.join("dest/parent (2) (2)/child.bin")).unwrap(),
        payload
    );
}

fn commit_transfer(session: &mut AgentSession, id: &[u8; 16]) -> Vec<v1::TransferPublished> {
    let frame = session
        .handle(v1::Frame {
            payload: Some(Payload::TransferControlRequest(Box::new(
                v1::TransferControlRequest {
                    request_id: "repeat-commit".to_owned(),
                    transfer_id: id.to_vec(),
                    action: 3,
                },
            ))),
        })
        .unwrap();
    let Some(Payload::TransferControlResponse(response)) = frame.payload else {
        panic!("transfer control response")
    };
    assert_eq!(response.state, 4);
    response.published
}

fn open_workspace(session: &mut AgentSession, root: &std::path::Path) {
    session
        .handle(v1::Frame {
            payload: Some(Payload::WorkspaceOpenRequest(v1::WorkspaceOpenRequest {
                request_id: "workspace-open".to_owned(),
                workspace_handle: "workspace-1".to_owned(),
                root: root.to_str().unwrap().to_owned(),
            })),
        })
        .unwrap();
}

fn manifest_frame(
    id: &[u8; 16],
    entries: &[bigbud_transfer::Entry],
    digest: [u8; 32],
) -> v1::TransferManifest {
    v1::TransferManifest {
        transfer_id: id.to_vec(),
        seq: 0,
        last: true,
        manifest_digest: digest.to_vec(),
        entries: entries
            .iter()
            .enumerate()
            .map(|(position, entry)| v1::TransferEntry {
                index: u32::try_from(position).unwrap(),
                relative_path: entry.relative_path.clone(),
                kind: match entry.kind {
                    bigbud_transfer::EntryKind::File => 1,
                    bigbud_transfer::EntryKind::Directory => 2,
                    bigbud_transfer::EntryKind::Symlink => 3,
                },
                size: entry.size,
                mode: entry.mode,
                mtime_ns: entry.mtime_ns,
                link_target: entry.link_target.clone().unwrap_or_default(),
                skip: 1,
            })
            .collect(),
    }
}
