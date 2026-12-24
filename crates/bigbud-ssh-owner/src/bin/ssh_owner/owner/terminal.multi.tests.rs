//! Several live terminals on one target at once (Phase 7: one per host before).
//!
//! A scripted `ssh` runs the fixed proof command under a real local PTY, so each
//! terminal is its own child with its own lease, status, input and close. Closing
//! one leaves the others running; revoking the target reaps them all.

use super::*;
use crate::{
    owner::{self, OwnerStartup, Pipe, TargetStartup},
    owner_pipe::encode_payload,
    transport::TransportConfig,
    v1::{ErrorCode, Hello, StorageSnapshot, frame::Payload},
};
use bigbud_ssh_owner::framing::Endpoint;
use std::{
    collections::HashSet,
    fs,
    net::Ipv4Addr,
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    thread,
    time::Duration,
};

const TARGET: &str = "terminal-multi";
const PIN: &str = "[127.0.0.1]:2201 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n";
/// Runs only the fixed command passed as the last argument, under the PTY.
const LOCAL_SSH: &str =
    "#!/bin/sh\nset -eu\n[ -t 0 ] && [ -t 1 ]\nfor arg; do :; done\nexec /bin/sh -c \"$arg\"\n";
const ECHO: &str = "BIGBUD_SSH_OWNER_PROOF_PTY_ECHO:";
static NEXT: AtomicU64 = AtomicU64::new(0);

fn frame(payload: Payload) -> Vec<u8> {
    let mut bytes = Vec::new();
    Endpoint::Client
        .write_frame(&mut bytes, &encode_payload(payload))
        .unwrap();
    bytes
}

fn snapshot(writer: &str, disconnected: bool) -> Vec<u8> {
    frame(Payload::ProofStorageSnapshot(StorageSnapshot {
        target_id: TARGET.into(),
        writer_epoch: writer.into(),
        seq: 1,
        disconnected,
        error: 0,
    }))
}

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "bigbud-terminal-multi-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _leftover = fs::remove_dir_all(&root);
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        let ssh = root.join("ssh");
        fs::write(&ssh, LOCAL_SSH).unwrap();
        fs::set_permissions(&ssh, fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(root.join("known_hosts"), PIN).unwrap();
        fs::set_permissions(root.join("known_hosts"), fs::Permissions::from_mode(0o600)).unwrap();
        Self(root)
    }

    fn owner(&self) -> Owner {
        let mut input = frame(Payload::Hello(Hello {
            major: 1,
            profile_binding: vec![1],
            ..Hello::default()
        }));
        input.extend(snapshot("writer", false));
        let config = TransportConfig {
            ssh: self.0.join("ssh"),
            keyscan: "/usr/bin/false".into(),
            host: Ipv4Addr::LOCALHOST.into(),
            port: 2201,
            user: "fixture".into(),
            identity: crate::transport::write_identity_fixture(&self.0),
            known_hosts: self.0.join("known_hosts"),
            alias_config: None,
            system_config: None,
            workspace_root: None,
            dev_interactive_terminal: false,
            host_identity: Default::default(),
        };
        let lock = self.0.join("owner.lock");
        owner::bootstrap(
            &mut Pipe::new(input.as_slice(), Vec::new()),
            OwnerStartup {
                profile: &[1],
                startup: TargetStartup::Pinned {
                    target: TARGET.into(),
                    config,
                },
                route_facts: Default::default(),
                profile_lock_path: &lock,
                posix_picker: None,
                workspace_snapshot_cancel: None,
                attach_path: None,
                agent_fixture: None,
                #[cfg(any(target_os = "macos", target_os = "linux"))]
                agent_service: None,
                identity_agent_path: None,
                stage: None,
                #[cfg(target_os = "linux")]
                tracked_push: None,
                #[cfg(any(target_os = "macos", target_os = "linux"))]
                opencode_v2: None,
            },
        )
        .unwrap()
        .0
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn wait_for(owner: &Owner, lease: &[u8], expected: &str) {
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        let status = owner.terminal_status(lease).unwrap();
        assert!(status.live);
        if String::from_utf8_lossy(&status.sample)
            .lines()
            .any(|line| line.trim_end_matches('\r') == expected)
        {
            return;
        }
        assert!(std::time::Instant::now() < deadline, "missing {expected}");
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn eight_terminals_on_one_target_run_side_by_side_and_close_one_by_one() {
    let fixture = Fixture::new();
    let mut owner = fixture.owner();
    let leases: Vec<Vec<u8>> = (0..8)
        .map(|_| owner.open_terminal(&[]).expect("terminal opens").lease)
        .collect();
    assert_eq!(owner.lanes.terminals.live_count(), 8);
    let pids: HashSet<u32> = leases
        .iter()
        .map(|lease| owner.terminal_status(lease).unwrap().pid)
        .collect();
    assert_eq!(pids.len(), 8, "each terminal is its own child");

    // Input reaches only the terminal it names.
    for (index, lease) in leases.iter().enumerate() {
        let line = format!("pane-{index}\n");
        owner
            .write_terminal_input(lease, 1, line.as_bytes())
            .unwrap();
    }
    for (index, lease) in leases.iter().enumerate() {
        wait_for(&owner, lease, &format!("{ECHO}pane-{index}"));
        let sample = owner.terminal_status(lease).unwrap().sample;
        let text = String::from_utf8_lossy(&sample);
        assert_eq!(text.matches(ECHO).count(), 1, "terminal {index}");
    }

    // Closing one terminal leaves the other seven live and usable.
    let closed = owner.close_terminal(&leases[3]).unwrap();
    assert!(!closed.live);
    assert_eq!(owner.lanes.terminals.live_count(), 7);
    assert_eq!(
        owner.terminal_status(&leases[3]).err(),
        Some(ErrorCode::OperationDenied)
    );
    for (index, lease) in leases.iter().enumerate().filter(|(index, _)| *index != 3) {
        assert!(
            owner.terminal_status(lease).unwrap().live,
            "terminal {index}"
        );
    }
    owner
        .write_terminal_input(&leases[5], 2, b"again\n")
        .unwrap();
    wait_for(&owner, &leases[5], &format!("{ECHO}again"));

    // Revoking the target reaps every remaining terminal.
    owner.revoke_terminal().unwrap();
    assert_eq!(owner.lanes.terminals.live_count(), 0);
    assert!(!owner.lanes.terminal_uncertain);
}

#[test]
fn an_unconfirmed_close_fences_only_its_own_terminal() {
    let fixture = Fixture::new();
    let mut owner = fixture.owner();
    let leases: Vec<Vec<u8>> = (0..3)
        .map(|_| owner.open_terminal(&[]).expect("terminal opens").lease)
        .collect();
    // As after a close whose reap could not be confirmed.
    owner.lanes.terminals.get_mut(&leases[1]).unwrap().unsettled = true;
    assert_eq!(
        owner.terminal_status(&leases[1]).err(),
        Some(ErrorCode::OutcomeUnknown)
    );
    assert_eq!(
        owner.write_terminal_input(&leases[1], 1, b"x\n").err(),
        Some(ErrorCode::OutcomeUnknown)
    );
    // The target is not fenced: the other terminals and new ones still work.
    assert!(!owner.lanes.terminal_uncertain());
    assert!(owner.lanes.terminals_unsettled());
    for lease in [&leases[0], &leases[2]] {
        assert!(owner.terminal_status(lease).unwrap().live);
    }
    owner.write_terminal_input(&leases[2], 1, b"ok\n").unwrap();
    wait_for(&owner, &leases[2], &format!("{ECHO}ok"));
    assert!(owner.open_terminal(&[]).is_ok());
    // It keeps its cap slot until a retried close confirms the reap.
    assert_eq!(owner.lanes.terminals.live_count(), 4);
    assert!(!owner.close_terminal(&leases[1]).unwrap().live);
    assert!(!owner.lanes.terminals_unsettled());
    assert_eq!(owner.lanes.terminals.live_count(), 3);
    owner.revoke_terminal().unwrap();
}

#[test]
fn a_connected_writer_rebind_keeps_the_pinned_targets_terminals_reachable() {
    let fixture = Fixture::new();
    let mut owner = fixture.owner();
    let lease = owner.open_terminal(&[]).expect("terminal opens").lease;
    let pid = owner.terminal_status(&lease).unwrap().pid;
    // Twice: a terminal follows every rebind, not only the first.
    for writer in ["writer-b", "writer-c"] {
        let replaced = owner.generation;
        owner.park();
        owner
            .rebind(&mut Pipe::new(
                snapshot(writer, false).as_slice(),
                Vec::new(),
            ))
            .unwrap();
        assert_ne!(owner.generation, replaced);
        let status = owner.terminal_status(&lease).unwrap();
        assert!(status.live);
        assert_eq!(status.pid, pid);
    }
    owner
        .write_terminal_input(&lease, 1, b"after rebind\n")
        .unwrap();
    wait_for(&owner, &lease, &format!("{ECHO}after rebind"));

    // A Disconnect committed before the rebind still reaps the terminal.
    owner.park();
    owner
        .rebind(&mut Pipe::new(
            snapshot("writer-d", true).as_slice(),
            Vec::new(),
        ))
        .unwrap();
    assert_eq!(owner.lanes.terminals.live_count(), 0);
    assert_eq!(
        owner.terminal_status(&lease).err(),
        Some(ErrorCode::OperationDenied)
    );
}
