//! Drives the real worker program through a crash in the middle of an install.
#![cfg(unix)]
#![expect(
    clippy::expect_used,
    clippy::indexing_slicing,
    reason = "a broken fixture must fail the test at once"
)]

use bigbud_protocol::{
    WORKER_PROTOCOL_MAJOR, WORKER_PROTOCOL_MINOR, encode_worker_envelope, read_worker_envelope,
    worker_v1::{Capability, Envelope, MessageKind, Worker as Kind},
};
use serde_json::{Value, json};
use std::fs;
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::{Duration, Instant};

const LIMIT: usize = 64 * 1024;
const BREW: &str = r#"#!/bin/sh
here=$(cd "$(dirname "$0")/.." && pwd)
case "$*" in
  "upgrade --dry-run "*)
    printf '==> Would upgrade 1 requested outdated package\ngh 1.0.0 -> 2.0.0\n' ;;
  "upgrade "*)
    echo run >> "$here/runs"
    sleep 2
    echo still writing
    cp -R "$here/next/2.0.0" "$here/Cellar/gh/2.0.0"
    ln -sf "$here/Cellar/gh/2.0.0/bin/gh" "$here/bin/gh" ;;
esac
"#;

struct Home(PathBuf);

impl Home {
    /// A disposable home folder of its own for each test.
    fn empty(name: &str) -> Self {
        let root =
            std::env::temp_dir().join(format!("bigbud-worker-{}-{name}", std::process::id()));
        fs::create_dir_all(root.join("homebrew/bin")).expect("home");
        Self(root.canonicalize().expect("canonical home"))
    }

    fn new() -> Self {
        let home = Self::empty("brew");
        home.script("bin/brew", BREW);
        home.keg("Cellar/gh/1.0.0", "1.0.0");
        home.keg("next/2.0.0", "2.0.0");
        let brew = home.brew();
        std::os::unix::fs::symlink(brew.join("Cellar/gh/1.0.0/bin/gh"), brew.join("bin/gh"))
            .expect("link");
        home
    }

    fn brew(&self) -> PathBuf {
        self.0.join("homebrew")
    }

    fn script(&self, name: &str, body: &str) {
        let path = self.brew().join(name);
        fs::create_dir_all(path.parent().expect("parent")).expect("folder");
        fs::write(&path, body).expect("script");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).expect("mode");
    }

    fn keg(&self, folder: &str, version: &str) {
        self.script(
            &format!("{folder}/bin/gh"),
            &format!("#!/bin/sh\necho 'gh version {version} (date)'\n"),
        );
        fs::write(
            self.brew().join(folder).join("INSTALL_RECEIPT.json"),
            json!({"source": {"tap": "homebrew/core", "versions": {"stable": version}}})
                .to_string(),
        )
        .expect("receipt");
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Worker {
    child: Child,
    input: ChildStdin,
    output: ChildStdout,
    count: u32,
}

impl Worker {
    fn start(home: &Path) -> (Self, Capability) {
        Self::spawn(command(home))
    }

    fn spawn(mut command: Command) -> (Self, Capability) {
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("worker starts");
        let mut worker = Self {
            input: child.stdin.take().expect("stdin"),
            output: child.stdout.take().expect("stdout"),
            child,
            count: 0,
        };
        let hello = worker.exchange(MessageKind::Hello, "hello", Vec::new());
        (worker, hello.capabilities[0].clone())
    }

    fn exchange(&mut self, kind: MessageKind, id: &str, payload: Vec<u8>) -> Envelope {
        let envelope = Envelope {
            protocol_major: WORKER_PROTOCOL_MAJOR,
            protocol_minor: WORKER_PROTOCOL_MINOR,
            worker: Kind::Maintenance as i32,
            kind: kind as i32,
            generation: 7,
            request_id: id.to_owned(),
            json_payload: payload,
            capabilities: vec![Capability {
                name: "maintenance.v1".to_owned(),
                major: 1,
                minor: 1,
            }],
            max_message_bytes: LIMIT as u32,
        };
        let frame = encode_worker_envelope(&envelope, LIMIT).expect("frame");
        self.input.write_all(&frame).expect("request");
        self.input.flush().expect("flush");
        read_worker_envelope(&mut self.output, LIMIT)
            .expect("answer")
            .expect("worker is running")
    }

    fn ask(&mut self, action: &str, input: Value) -> Value {
        self.count += 1;
        let id = format!("request-{}", self.count);
        let request = json!({
            "protocol_version": 1, "request_id": id, "owner_generation": 7,
            "action": action, "input": input,
        });
        let answer = self.exchange(MessageKind::Request, &id, request.to_string().into_bytes());
        let mut answer: Value = serde_json::from_slice(&answer.json_payload).expect("JSON");
        assert_ne!(answer["outcome"]["kind"], "error", "{answer}");
        answer["outcome"]["data"].take()
    }

    fn wait(&mut self) -> Value {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let status = self.ask("status", json!({"operation_id": "one"}));
            if status["state"] != "running" {
                return status;
            }
            assert!(Instant::now() < deadline, "step did not end");
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

fn command(home: &Path) -> Command {
    let mut command = everyday(home);
    command.args(["--qualify", "git_hub_cli"]);
    command
}

/// A worker that runs the user's own commands, which a qualification run refuses.
fn everyday(home: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_bigbud-maintenance"));
    command
        .args(["--owner-generation", "7"])
        .arg("--state-dir")
        .arg(home.join("state"))
        .env("HOME", home);
    command
}

#[test]
fn an_install_survives_a_worker_crash_and_runs_once() {
    let home = Home::new();
    let (mut worker, capability) = Worker::start(&home.0);
    assert_eq!((capability.major, capability.minor), (1, 1));
    let found = worker.ask(
        "identify",
        json!({
            "installation_id": "gh", "tool": "git_hub_cli",
            "launcher_path": home.brew().join("bin/gh"), "manager_path": null,
        }),
    );
    assert_eq!(found["update_enabled"], true, "{found}");
    let feed = json!({
        "name": "gh", "tap": "homebrew/core", "revision": 0, "disabled": false,
        "versions": {"stable": "2.0.0"}, "urls": {"stable": {"checksum": "a".repeat(64)}},
    });
    let offered = worker.ask(
        "offer",
        json!({"installation": found["proof"], "metadata": feed.to_string()}),
    );
    assert_eq!(offered["status"], "available");
    let step = |kind: &str, digest: Value, attempt: u32| {
        json!({
            "operation_id": "one", "attempt": attempt,
            "step": {
                "kind": kind, "installation": found["proof"], "candidate": offered["candidate"],
                "approved_digest": digest,
                "grant": {
                    "authorized": true, "installation_id": "gh",
                    "candidate_digest": offered["candidate"]["digest"], "grant_generation": 1,
                },
            },
        })
    };
    worker.ask("begin", step("preview", Value::Null, 1));
    let digest = worker.wait()["result"]["digest"].clone();
    worker.ask("begin", step("install", digest.clone(), 1));
    while !home.brew().join("runs").exists() {
        std::thread::sleep(Duration::from_millis(10));
    }
    std::thread::sleep(Duration::from_millis(200));

    worker.child.kill().expect("crash the worker");
    worker.child.wait().expect("worker is gone");

    let (mut worker, _) = Worker::start(&home.0);
    let status = worker.ask("status", json!({"operation_id": "one"}));
    assert_eq!(
        (&status["step"], &status["state"]),
        (&json!("install"), &json!("running"))
    );
    let repeated = worker.ask("begin", step("install", digest, 2));
    assert_eq!(repeated["attempt"], 1);
    // Its exit code died with the first worker, so only the result can be judged.
    assert_eq!(worker.wait()["state"], "unknown");
    worker.ask("begin", step("verify", Value::Null, 1));
    let verified = worker.wait();
    assert_eq!(verified["result"]["version"], "2.0.0", "{verified}");
    let runs = fs::read_to_string(home.brew().join("runs")).expect("runs");
    assert_eq!(runs.lines().count(), 1);

    drop(worker.input);
    assert!(worker.child.wait().expect("worker ends").success());
}

/// Runs a typed command, crashes the worker while it runs, and verifies with a new worker.
fn crash_during_typed_command(name: &str, command: &str, shell_dies: bool) -> Value {
    let home = Home::empty(name);
    let (mut worker, _) = Worker::spawn(everyday(&home.0));
    let found = worker.ask(
        "identify",
        json!({
            "installation_id": "mine", "tool": "custom", "launcher_path": "",
            "manager_path": null, "user_command": command,
        }),
    );
    assert_eq!(found["update_enabled"], true, "{found}");
    let offered = worker.ask(
        "offer",
        json!({"installation": found["proof"], "metadata": null}),
    );
    let step = |kind: &str, digest: Value| {
        json!({
            "operation_id": "one", "attempt": 1,
            "step": {
                "kind": kind, "installation": found["proof"], "candidate": offered["candidate"],
                "approved_digest": digest,
                "grant": {
                    "authorized": true, "installation_id": "mine",
                    "candidate_digest": offered["candidate"]["digest"], "grant_generation": 1,
                },
            },
        })
    };
    worker.ask("begin", step("preview", Value::Null));
    let digest = worker.wait()["result"]["digest"].clone();
    worker.ask("begin", step("install", digest));
    let shell = home.0.join("shell");
    while !shell.exists() {
        std::thread::sleep(Duration::from_millis(10));
    }
    std::thread::sleep(Duration::from_millis(200));
    worker.child.kill().expect("crash the worker");
    worker.child.wait().expect("worker is gone");
    if shell_dies {
        // The shell around the command leads its own process group.
        let group = format!("-{}", fs::read_to_string(&shell).expect("shell").trim());
        let killed = Command::new("kill").args(["-KILL", "--", &group]).status();
        assert!(killed.expect("kill runs").success());
    }

    let (mut worker, _) = Worker::spawn(everyday(&home.0));
    assert_eq!(worker.wait()["state"], "unknown");
    worker.ask("begin", step("verify", Value::Null));
    let verified = worker.wait();
    drop(worker.input);
    assert!(worker.child.wait().expect("worker ends").success());
    verified
}

#[test]
fn a_typed_command_is_judged_by_its_exit_code_after_a_worker_crash() {
    let run = "echo $PPID > \"$HOME/shell.part\"; mv \"$HOME/shell.part\" \"$HOME/shell\"; sleep 2";
    let worked = crash_during_typed_command("worked", &format!("{run}; exit 0"), false);
    assert_eq!(worked["state"], "succeeded", "{worked}");
    assert_eq!(worked["result"]["version"], "latest");
    let failed =
        crash_during_typed_command("failed", &format!("{run}; cat /absent; exit 3"), false);
    assert_eq!(failed["failure"]["code"], "version_unchanged", "{failed}");
    assert_eq!(failed["failure"]["exit_code"], 3);
    let output = failed["failure"]["output"].as_str().expect("output");
    assert!(output.ends_with("No such file or directory"), "{output}");
    // With the shell gone too, nobody knows how the command ended.
    let lost = crash_during_typed_command("lost", run, true);
    assert_eq!(lost["failure"]["code"], "outcome_unknown", "{lost}");
}

#[test]
fn a_qualification_run_needs_a_disposable_home() {
    let real = std::env::home_dir().expect("home");
    let output = command(&real).stdin(Stdio::null()).output().expect("runs");
    assert!(!output.status.success());
    let message = String::from_utf8_lossy(&output.stderr);
    assert!(message.contains("--qualify refuses"), "{message}");
    assert!(!real.join("state").exists());
}

#[test]
fn starts_read_only_without_a_home_folder() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_bigbud-maintenance"))
        .args(["--owner-generation", "1"])
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .expect("worker starts");
    drop(child.stdin.take());
    let output = child.wait_with_output().expect("worker ends");
    // It got as far as waiting for the hello.
    assert!(String::from_utf8_lossy(&output.stderr).contains("worker hello is required"));
}
