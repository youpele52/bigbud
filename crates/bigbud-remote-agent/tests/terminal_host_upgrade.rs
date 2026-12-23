//! In-place upgrade of a real local terminal host: the program is replaced while its shells
//! run (terminal engine plan, Phase 3).
#![cfg(unix)]
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]

#[path = "support/terminal_host.fixture.rs"]
mod fixture;
#[path = "support/terminal_upgrade.fixture.rs"]
mod support;

use std::time::Duration;

use bigbud_protocol::v1;
use fixture::{Client, Host, Payload, scratch};
use support::*;

const ECHO_LINES: &str = "while read line; do echo \"got $line from $$\"; done";

fn exit_code(client: &mut Client, pty_id: &str) -> Option<i32> {
    match client.wait_for(|p| matches!(p, Payload::PtyExited(e) if e.pty_id == pty_id)) {
        Payload::PtyExited(exit) => exit.has_exit_code.then_some(exit.exit_code),
        _ => None,
    }
}

#[test]
fn a_shell_keeps_its_process_screen_history_and_input_order() {
    let root = scratch();
    let host = Host::start(&root, LOCAL);
    let mut client = Client::connect(&host, "before");
    client.open_workspace("workspace", &root);
    let pid = start_shell(&mut client, "pty", ECHO_LINES);
    type_line(&mut client, "pty", 1, "one");
    let mut transcript = Transcript::default();
    transcript.read_until(&mut client, "pty", &format!("got one from {pid}"));
    let (header, screen) = client.snapshot("pty");
    assert!(header.accepted, "{header:?}");
    let (host_pid, epoch, started) = (
        client.hello.process_id,
        client.hello.agent_epoch.clone(),
        client.hello.process_start_time_ms,
    );

    assert_upgraded(&host);

    let mut client = Client::connect(&host, "after");
    assert_eq!(client.hello.process_id, host_pid);
    assert_eq!(client.hello.agent_epoch, epoch);
    assert_eq!(client.hello.process_start_time_ms, started);
    let (after, restored) = client.snapshot("pty");
    assert_eq!(after.through_sequence, header.through_sequence);
    assert_eq!(restored, screen);
    let attached = attach(&mut client, "pty", transcript.sequence);
    assert_eq!((attached.pid, attached.replay_gap), (pid, false));
    // A repeat of input the old program wrote is answered, not typed again.
    type_line(&mut client, "pty", 1, "one");
    type_line(&mut client, "pty", 2, "two");
    transcript.read_until(&mut client, "pty", &format!("got two from {pid}"));
    let text = String::from_utf8_lossy(&transcript.text).into_owned();
    assert_eq!(text.matches("got one").count(), 1, "{text}");
    // The workspace the client opened is still known.
    assert!(start_shell(&mut client, "second", "echo ready; sleep 60") > 0);
    // Nothing the terminals showed stays behind on disk.
    assert!(!root.join("upgrade.handoff").exists());
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn repeated_upgrades_under_load_lose_and_repeat_nothing() {
    // The release check runs 100; the default keeps the suite quick.
    let upgrades = std::env::var("BBTH_UPGRADES")
        .ok()
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(8);
    let root = scratch();
    let host = Host::start(&root, LOCAL);
    let mut client = Client::connect(&host, "load-0");
    client.open_workspace("workspace", &root);
    let count = "i=0; while :; do i=$((i+1)); echo \"line $i end\"; sleep 0.005; done";
    let ids = (0..24).map(|n| format!("pty-{n}")).collect::<Vec<_>>();
    let pids = ids
        .iter()
        .map(|id| start_shell(&mut client, id, count))
        .collect::<Vec<_>>();
    let mut transcripts = ids
        .iter()
        .map(|_| Transcript::default())
        .collect::<Vec<_>>();
    let mut descriptors = Vec::new();
    for round in 1..=upgrades {
        // The client stays connected and behind: what it has not read must come back.
        while let Some(frame) = client
            .backlog
            .pop_front()
            .or_else(|| client.recv(Duration::from_millis(50)))
        {
            if let Some(Payload::PtyOutput(output)) = frame.payload {
                let index = ids.iter().position(|id| *id == output.pty_id).unwrap();
                transcripts[index].push(&output);
            }
            if transcripts
                .iter()
                .all(|one| one.sequence > round as u64 * 3)
            {
                break;
            }
        }
        assert_upgraded(&host);
        client = Client::connect(&host, &format!("load-{round}"));
        for ((id, transcript), pid) in ids.iter().zip(&mut transcripts).zip(&pids) {
            let attached = attach(&mut client, id, transcript.sequence);
            assert_eq!((attached.pid, attached.replay_gap), (*pid, false), "{id}");
        }
        descriptors.push(open_descriptors(host.pid()));
    }
    for (id, transcript) in ids.iter().zip(&mut transcripts) {
        let reached = transcript.sequence;
        while transcript.sequence < reached + 5 {
            match client.wait_for(|p| matches!(p, Payload::PtyOutput(o) if o.pty_id == *id)) {
                Payload::PtyOutput(output) => transcript.push(&output),
                _ => panic!("wait_for returned another frame"),
            }
        }
        // macOS writes a line end again when its terminal buffer was full: `\r\r\n`. Any
        // program that is slow to read a terminal sees that, upgraded or not.
        let text = String::from_utf8_lossy(&transcript.text).replace("\r\r\n", "\r\n");
        let (complete, _tail) = text.rsplit_once("\r\n").unwrap();
        for (index, line) in complete.split("\r\n").enumerate() {
            assert_eq!(line, format!("line {} end", index + 1), "{id}");
        }
    }
    let (first, last) = (descriptors[0], *descriptors.last().unwrap());
    assert!(last <= first + 4, "descriptors grew: {descriptors:?}");
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn shells_that_end_around_the_switch_report_their_exit() {
    let root = scratch();
    let host = Host::start(&root, LOCAL);
    let mut client = Client::connect(&host, "exits");
    client.open_workspace("workspace", &root);
    for n in 0..24 {
        // Spread across the switch, which takes a few hundred milliseconds.
        let script = format!("echo started; sleep 0.{:02}; exit {}", n * 4, n + 1);
        start_shell(&mut client, &format!("pty-{n}"), &script);
    }
    assert_upgraded(&host);
    let mut client = Client::connect(&host, "exits-after");
    std::thread::sleep(Duration::from_secs(1));
    for n in 0..24 {
        let id = format!("pty-{n}");
        let attached = attach(&mut client, &id, 0);
        assert_eq!(attached.state, "exited", "{id}");
        assert_eq!(exit_code(&mut client, &id), Some(n + 1), "{id}");
    }
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn every_refusal_leaves_the_old_host_and_its_shells_working() {
    let root = scratch();
    let mut host = Host::start(&root, LOCAL);
    let mut client = Client::connect(&host, "refusals");
    client.open_workspace("workspace", &root);
    let pid = start_shell(&mut client, "pty", ECHO_LINES);
    let good = "printf 'bigbud-upgrade\\t1\\tnew\\n'";
    let builds = [
        ("/bin/sh".into(), "binary-not-trusted"),
        (root.join("missing"), "binary-unavailable"),
        (
            fake_build(&root, "wrong", "echo hello"),
            "new-build-rejected",
        ),
        (
            fake_build(&root, "failing", &format!("{good}; exit 1")),
            "new-build-rejected",
        ),
        // Starts, but cannot read the saved host.
        (
            fake_build(&root, "unable", &format!("[ $# = 1 ] && {good}")),
            "new-build-rejected",
        ),
        // Accepts the saved host, then disappears before it can take over.
        (
            fake_build(&root, "gone", &format!("{good}; [ $# = 1 ] || rm \"$0\"")),
            "exec-failed",
        ),
    ];
    let mut transcript = Transcript::default();
    for (index, (binary, reason)) in builds.iter().enumerate() {
        assert_eq!(refused(&mut client, binary, "new"), *reason, "{binary:?}");
        let word = format!("word-{index}");
        type_line(&mut client, "pty", index as u64 + 1, &word);
        transcript.read_until(&mut client, "pty", &format!("got {word} from {pid}"));
        assert!(!root.join("upgrade.handoff").exists(), "{binary:?}");
    }
    assert!(log(&host).contains("terminal host upgrade refused: exec-failed"));
    // A later good build still works, and the host still ends its shells when it is told to.
    assert_upgraded(&host);
    assert!(alive(pid));
    std::process::Command::new("kill")
        .arg(host.pid().to_string())
        .status()
        .unwrap();
    assert_eq!(host.child.wait().unwrap().code(), Some(143));
    assert!(!alive(pid));
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_termination_request_still_works_after_a_refused_upgrade() {
    let root = scratch();
    let mut host = Host::start(&root, LOCAL);
    let mut client = Client::connect(&host, "signal");
    let gone = "printf 'bigbud-upgrade\\t1\\tnew\\n'; [ $# = 1 ] || rm \"$0\"";
    let build = fake_build(&root, "gone", gone);
    assert_eq!(refused(&mut client, &build, "new"), "exec-failed");
    std::process::Command::new("kill")
        .arg(host.pid().to_string())
        .status()
        .unwrap();
    assert_eq!(host.child.wait().unwrap().code(), Some(143));
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_running_command_and_a_wrong_epoch_refuse_the_upgrade() {
    let root = scratch();
    let host = Host::start(&root, LOCAL);
    let mut client = Client::connect(&host, "busy");
    client.open_workspace("workspace", &root);
    let request_id = client.request_id("process");
    client.send(Payload::ProcessRequest(v1::ProcessRequest {
        request_id,
        operation_id: "operation".to_owned(),
        request_digest: b"operation".to_vec(),
        workspace_handle: "workspace".to_owned(),
        command: "/bin/sleep".to_owned(),
        args: vec!["3".to_owned()],
        timeout_ms: 10_000,
        max_output_bytes: 1024,
        ..Default::default()
    }));
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(
        upgrade(&host, &["--same-build"]),
        "upgrade-refused\tprocess-active"
    );
    let build = fake_build(&root, "any", "exit 1");
    client.hello.agent_epoch = "another".to_owned();
    assert_eq!(refused(&mut client, &build, "new"), "another-host");
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_current_host_and_a_managed_host_are_left_alone() {
    let root = scratch();
    let host = Host::start(&root, LOCAL);
    assert_eq!(upgrade(&host, &[]), "upgrade-current");
    let managed_root = scratch();
    std::fs::write(managed_root.join("upgrade.handoff"), b"stale").unwrap();
    let managed = Host::start(&managed_root, &[]);
    assert!(!managed_root.join("upgrade.handoff").exists());
    assert_eq!(upgrade(&managed, &["--same-build"]), "upgrade-unsupported");
    let mut client = Client::connect(&managed, "managed");
    let build = fake_build(&managed_root, "any", "exit 1");
    let reason = refused(&mut client, &build, "new");
    assert!(!reason.is_empty() && reason != "exec-failed", "{reason}");
    let _ = std::fs::remove_dir_all(root);
    let _ = std::fs::remove_dir_all(managed_root);
}
