//! Codex hooks and `notify` through the real binary: one turn completes exactly once.
#![cfg(unix)]

use serde_json::{Value, json};
use std::fs::DirBuilder;
use std::io::{self, BufRead, BufReader, Write};
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};

const BINARY: &str = env!("CARGO_BIN_EXE_bigbud-remote-agent");
const HOOK_KEYS: [&str; 4] = [
    "BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET",
    "BIGBUD_TERMINAL_HOOK_TOKEN",
    "BIGBUD_TERMINAL_HOOK_PANE",
    "BIGBUD_TERMINAL_HOOK_LAUNCH",
];

struct Fixture {
    child: Child,
    directory: PathBuf,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.directory);
    }
}

fn require(condition: bool, message: &'static str) -> io::Result<()> {
    if condition {
        Ok(())
    } else {
        Err(io::Error::other(message))
    }
}

fn callback(environment: &Value, args: &[&str], stdin: &[u8]) -> io::Result<()> {
    let mut command = Command::new(BINARY);
    command.args(args);
    for key in HOOK_KEYS {
        let value = environment
            .get(key)
            .and_then(Value::as_str)
            .ok_or_else(|| io::Error::other("incomplete launch environment"))?;
        command.env(key, value);
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    child
        .stdin
        .take()
        .ok_or_else(|| io::Error::other("no hook stdin"))?
        .write_all(stdin)?;
    let output = child.wait_with_output()?;
    require(
        output.status.success() && output.stdout.is_empty() && output.stderr.is_empty(),
        "codex callback was not a passive no-op",
    )
}

#[test]
fn codex_hooks_and_notify_complete_one_turn_once() {
    let result = exercise();
    assert!(result.is_ok(), "{result:?}");
}

fn exercise() -> io::Result<()> {
    let directory = std::env::temp_dir().join(format!("bb-codex-hooks-{}", std::process::id()));
    DirBuilder::new().mode(0o700).create(&directory)?;
    let child = Command::new(BINARY)
        .arg("--terminal-hook-control")
        .arg(directory.join("o.sock"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut fixture = Fixture { child, directory };
    let mut input = fixture
        .child
        .stdin
        .take()
        .ok_or_else(|| io::Error::other("no stdin"))?;
    let mut output = BufReader::new(
        fixture
            .child
            .stdout
            .take()
            .ok_or_else(|| io::Error::other("no stdout"))?,
    );
    let mut read = || -> io::Result<Value> {
        let mut line = String::new();
        output.read_line(&mut line)?;
        serde_json::from_str(&line).map_err(io::Error::other)
    };
    require(read()? == json!({"version":1}), "bad handshake")?;
    let mut request = |command: Value| -> io::Result<Value> {
        writeln!(input, "{command}")?;
        input.flush()?;
        read()
    };
    let registered = request(json!({
        "op":"register","pane":"4","launch":"8","completionOnly":false,
        "provider":"codex","providerArgs":["--model","x"],
        "codexHome": fixture.directory.join("codex-home").to_str(),
    }))?;
    let launch_args = registered
        .get("launchArgs")
        .and_then(Value::as_array)
        .ok_or_else(|| io::Error::other("missing codex launch args"))?;
    require(
        launch_args.len() == 14
            && launch_args.get(12..) == Some(&[json!("--model"), json!("x")][..])
            && launch_args
                .get(11)
                .and_then(Value::as_str)
                .is_some_and(|notify| notify.contains("--terminal-hook-codex-notify")),
        "codex overrides were not prepended to the unchanged argv",
    )?;
    let environment = registered
        .get("hookEnvironment")
        .cloned()
        .ok_or_else(|| io::Error::other("missing hook environment"))?;

    let hook = ["--terminal-hook-codex"];
    callback(
        &environment,
        &hook,
        br#"{"hook_event_name":"SessionStart","session_id":"thr","source":"startup"}"#,
    )?;
    callback(&environment, &hook, br#"{"hook_event_name":"UserPromptSubmit","session_id":"thr","turn_id":"t1","prompt":"must-not-cross"}"#)?;
    callback(&environment, &hook, br#"{"hook_event_name":"Stop","session_id":"thr","turn_id":"t1","last_assistant_message":"must-not-cross"}"#)?;
    let notify = r#"{"type":"agent-turn-complete","thread-id":"thr","turn-id":"t1","last-assistant-message":"must-not-cross"}"#;
    callback(&environment, &["--terminal-hook-codex-notify", notify], b"")?;

    let mut statuses = Vec::new();
    let mut completions = 0;
    for _ in 0..20 {
        let update = request(json!({"op":"poll"}))?;
        if update.is_null() {
            break;
        }
        require(
            !update.to_string().contains("must-not-cross"),
            "raw payload crossed",
        )?;
        if update
            .get("completedTurn")
            .is_some_and(|turn| !turn.is_null())
        {
            completions += 1;
        }
        statuses.push(
            update
                .pointer("/snapshot/status")
                .cloned()
                .unwrap_or_default(),
        );
    }
    require(
        statuses == [json!("idle"), json!("working"), json!("finished")] && completions == 1,
        "codex turn did not complete exactly once",
    )
}
