use super::*;

#[test]
fn receiver_checkpoints_only_bytes_that_have_been_fsynced() {
    let source_root = TestRoot::new();
    let destination_root = TestRoot::new();
    let source = vec![0x5a; 9 * 1024 * 1024];
    fs::write(source_root.0.join("large.bin"), &source).unwrap();
    fs::create_dir(destination_root.0.join("dest")).unwrap();
    let mut sender = AgentSession::with_epoch("checkpoint-sender-test");
    let mut receiver = AgentSession::with_epoch("checkpoint-receiver-test");
    sender.handle(hello()).unwrap();
    receiver.handle(hello()).unwrap();
    for (session, root) in [
        (&mut sender, &source_root.0),
        (&mut receiver, &destination_root.0),
    ] {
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
    let id = [0x41; 16];
    let mut sender_request = transfer_open(&id, 1, b"", vec![b"large.bin".to_vec()]);
    sender_request.limits.as_mut().unwrap().max_total_bytes = 16 * 1024 * 1024;
    let sender_frames = sender.handle_transfer_open(sender_request).unwrap();
    let mut receiver_request = transfer_open(&id, 2, b"dest", Vec::new());
    receiver_request.limits.as_mut().unwrap().max_total_bytes = 16 * 1024 * 1024;
    receiver.handle_transfer_open(receiver_request).unwrap();
    let manifest = sender_frames
        .into_iter()
        .find_map(|frame| match frame.payload {
            Some(Payload::TransferManifest(manifest)) => Some(*manifest),
            _ => None,
        })
        .unwrap();
    let initial_frames = receiver.handle_transfer_manifest(manifest).unwrap();
    let prepared = prepare_sender_file(&mut sender, initial_frames);
    let flow = prepared.flow();
    let (frames_tx, frames_rx) = mpsc::channel();
    let sender_worker = std::thread::spawn(move || {
        prepared.execute(&AtomicBool::new(false), &mut |frame| {
            frames_tx.send(frame).is_ok()
        })
    });
    let mut transferred = 0u64;
    // Silence means the sender ran out of credit, but only once the first
    // checkpoint is due: before that, a busy machine can pause it for longer.
    while let Ok(frame) = frames_rx.recv_timeout(if transferred < 8 * 1024 * 1024 {
        Duration::from_secs(30)
    } else {
        Duration::from_millis(250)
    }) {
        let Some(Payload::TransferDelta(delta)) = frame.payload else {
            panic!("transfer delta")
        };
        transferred += delta
            .ops
            .iter()
            .map(|operation| match operation.op.as_ref() {
                Some(v1::transfer_op::Op::Literal(bytes)) => bytes.len() as u64,
                _ => 0,
            })
            .sum::<u64>();
        let _responses = receiver.handle_transfer_delta(*delta).unwrap();
    }
    let verified_bytes = {
        let stage = receiver
            .transfer_sessions
            .get(&id)
            .and_then(|transfer| transfer.stage.as_ref())
            .unwrap();
        let journal = crate::transfer::JournalStore::for_stage(stage)
            .read()
            .unwrap()
            .unwrap();
        let progress = journal.entries.first().unwrap();
        assert_eq!(progress.state, bigbud_transfer::JournalState::Partial);
        assert!(progress.verified_bytes >= 8 * 1024 * 1024);
        assert!(progress.verified_bytes <= transferred);
        progress.verified_bytes
    };
    assert!(transferred < source.len() as u64);
    flow.cancel();
    assert!(sender_worker.join().unwrap().is_err());
    drop(receiver);

    let mut resumed_sender = AgentSession::with_epoch("resumed-sender-test");
    let mut resumed_receiver = AgentSession::with_epoch("resumed-receiver-test");
    resumed_sender.handle(hello()).unwrap();
    resumed_receiver.handle(hello()).unwrap();
    for (session, root) in [
        (&mut resumed_sender, &source_root.0),
        (&mut resumed_receiver, &destination_root.0),
    ] {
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
    let mut open_sender = transfer_open(&id, 1, b"", vec![b"large.bin".to_vec()]);
    open_sender.limits.as_mut().unwrap().max_total_bytes = 16 * 1024 * 1024;
    let sender_frames = resumed_sender.handle_transfer_open(open_sender).unwrap();
    let mut open_receiver = transfer_open(&id, 2, b"dest", Vec::new());
    open_receiver.resume = true;
    open_receiver.limits.as_mut().unwrap().max_total_bytes = 16 * 1024 * 1024;
    resumed_receiver
        .handle_transfer_open(open_receiver)
        .unwrap();
    let manifest = sender_frames
        .into_iter()
        .find_map(|frame| match frame.payload {
            Some(Payload::TransferManifest(manifest)) => Some(*manifest),
            _ => None,
        })
        .unwrap();
    let request_frames = resumed_receiver.handle_transfer_manifest(manifest).unwrap();
    let request = request_frames
        .iter()
        .find_map(|frame| match &frame.payload {
            Some(Payload::TransferFileRequest(request)) => Some(request),
            _ => None,
        })
        .unwrap();
    assert_eq!(request.basis, 2);
    assert_eq!(request.resume_from, verified_bytes);
    let resume_block_size = request.block_size as u64;
    let prepared = prepare_sender_file(&mut resumed_sender, request_frames);
    let resumed_flow = prepared.flow();
    let mut resumed_bytes = 0u64;
    prepared
        .execute(&AtomicBool::new(false), &mut |frame| {
            let Some(Payload::TransferDelta(delta)) = frame.payload else {
                panic!("resumed transfer delta")
            };
            resumed_bytes += delta
                .ops
                .iter()
                .map(|operation| match operation.op.as_ref() {
                    Some(v1::transfer_op::Op::Literal(bytes)) => bytes.len() as u64,
                    Some(v1::transfer_op::Op::Copy(copy)) => {
                        u64::from(copy.count) * resume_block_size
                    }
                    None => 0,
                })
                .sum::<u64>();
            for response in resumed_receiver.handle_transfer_delta(*delta).unwrap() {
                if let Some(Payload::TransferCredit(credit)) = response.payload {
                    resumed_sender.accept_transfer_credit(*credit).unwrap();
                }
            }
            true
        })
        .unwrap();
    assert_eq!(resumed_bytes, source.len() as u64 - verified_bytes);
    assert!(resumed_bytes < source.len() as u64);
    assert_eq!(
        fs::read(
            destination_root
                .0
                .join("dest/.bigbud-xfer-41414141414141414141414141414141/tree/large.bin")
        )
        .unwrap(),
        source
    );
    resumed_flow.cancel();
}
