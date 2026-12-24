#![cfg(unix)]

use bigbud_terminal::hooks::{Fact, frame::Frame};
use serde_json::{Value, json};
use std::fs::{self, DirBuilder};
use std::io::{self, BufRead, BufReader, Write};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};

struct Fixture {
    child: Child,
    directory: PathBuf,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fs::remove_dir_all(&self.directory);
    }
}

#[test]
fn private_controller_delivers_a_live_fact_once_and_restores_only_snapshot() {
    let result = exercise();
    assert!(result.is_ok(), "{result:?}");
}

fn exercise() -> io::Result<()> {
    let directory = std::env::temp_dir().join(format!("bb-control-{}", std::process::id()));
    DirBuilder::new().mode(0o700).create(&directory)?;
    let socket = directory.join("hook.sock");
    let child = match Command::new(env!("CARGO_BIN_EXE_bigbud-remote-agent"))
        .arg("--terminal-hook-control")
        .arg(&socket)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
    {
        Ok(child) => child,
        Err(error) => {
            let _ = fs::remove_dir(&directory);
            return Err(error);
        }
    };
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
    require(
        read_reply(&mut output)? == json!({"version":1}),
        "bad handshake",
    )?;
    let mut request = |command: Value| {
        writeln!(input, "{command}")?;
        input.flush()?;
        read_reply(&mut output)
    };
    let binding = request(json!({"op":"register","pane":"3","launch":"5","completionOnly":true}))?;
    require(
        request(json!({"op":"register","pane":"3","launch":"5","completionOnly":true}))?
            == json!({"refused":true}),
        "duplicate registration did not return a local refusal",
    )?;
    let token = binding
        .get("capability")
        .and_then(Value::as_str)
        .ok_or_else(|| io::Error::other("missing capability"))?;
    submit(&socket, token)?;
    require(
        request(json!({"op":"poll"}))?
            == json!({"pane":"3","launch":"5","completedTurn":"1","snapshot":{"revision":"1","status":"finished"}}),
        "missing live completion",
    )?;
    require(
        request(json!({"op":"poll"}))?.is_null(),
        "live completion repeated",
    )?;
    require(
        request(json!({"op":"snapshot","pane":"3"}))?
            == json!({"launch":"5","snapshot":{"revision":"1","status":"finished"}}),
        "snapshot contains wrong state",
    )?;
    require(
        request(json!({"op":"revoke","pane":"3","launch":"4"}))? == json!({"revoked":false}),
        "stale revoke was acknowledged",
    )?;
    require(
        request(json!({"op":"revoke","pane":"3","launch":"5"}))? == json!({"revoked":true}),
        "current launch was not revoked",
    )?;
    require(
        request(json!({"op":"snapshot","pane":"3"}))?.is_null(),
        "revoked pane retained",
    )?;
    Ok(())
}

fn read_reply(input: &mut impl BufRead) -> io::Result<Value> {
    let mut line = String::new();
    input.read_line(&mut line)?;
    serde_json::from_str(&line).map_err(io::Error::other)
}

fn submit(socket: &Path, token: &str) -> io::Result<()> {
    let frame = Frame {
        launch: 5,
        fact: Fact::Completed { turn: 1 },
    };
    require(
        bigbud_terminal::hooks::ingress::send(socket, token, frame)?,
        "fixture event rejected",
    )
}

fn require(condition: bool, message: &'static str) -> io::Result<()> {
    if condition {
        Ok(())
    } else {
        Err(io::Error::other(message))
    }
}

#[test]
fn claude_callbacks_cross_processes_with_owner_correlation_and_no_raw_payload() {
    let result = exercise_claude_callbacks();
    assert!(result.is_ok(), "{result:?}");
}

fn exercise_claude_callbacks() -> io::Result<()> {
    let directory = std::env::temp_dir().join(format!("bb-claude-hooks-{}", std::process::id()));
    DirBuilder::new().mode(0o700).create(&directory)?;
    let socket = directory.join("owner.sock");
    let child = Command::new(env!("CARGO_BIN_EXE_bigbud-remote-agent"))
        .arg("--terminal-hook-control")
        .arg(&socket)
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
    require(
        read_reply(&mut output)? == json!({"version":1}),
        "bad callback owner handshake",
    )?;
    let mut request = |command: Value| {
        writeln!(input, "{command}")?;
        input.flush()?;
        read_reply(&mut output)
    };
    let registered = request(
        json!({"op":"register","pane":"11","launch":"23","completionOnly":false,"provider":"claude","providerArgs":["--resume","x"]}),
    )?;
    let hook_environment = registered
        .get("hookEnvironment")
        .ok_or_else(|| io::Error::other("missing hook environment"))?;
    require(
        hook_environment
            .get("BIGBUD_TERMINAL_HOOK_PANE")
            .and_then(Value::as_str)
            == Some("11"),
        "missing pane environment",
    )?;
    require(
        hook_environment
            .get("BIGBUD_TERMINAL_HOOK_LAUNCH")
            .and_then(Value::as_str)
            == Some("23"),
        "missing launch environment",
    )?;
    let launch_args = registered
        .get("launchArgs")
        .and_then(Value::as_array)
        .ok_or_else(|| io::Error::other("missing launch args"))?;
    let settings: Value = serde_json::from_str(
        launch_args
            .get(1)
            .and_then(Value::as_str)
            .unwrap_or_default(),
    )
    .map_err(io::Error::other)?;
    require(
        launch_args.first() == Some(&json!("--settings"))
            && launch_args.get(2..) == Some(&[json!("--resume"), json!("x")][..])
            && settings
                .pointer("/hooks/Stop/0/hooks/0/command")
                .and_then(Value::as_str)
                .is_some(),
        "safe Claude settings overlay was not returned",
    )?;

    invoke_claude_hook(
        hook_environment,
        br#"{"hook_event_name":"SessionStart","session_id":"root-1","cwd":"must-not-cross"}"#,
    )?;
    require(
        request(json!({"op":"poll"}))?
            == json!({"pane":"11","launch":"23","snapshot":{"revision":"1","status":"idle"},"completedTurn":null}),
        "session start was not observed",
    )?;
    invoke_claude_hook(hook_environment, br#"{"hook_event_name":"UserPromptSubmit","session_id":"root-1","prompt_id":"p-1","prompt":"must-not-cross"}"#)?;
    require(
        request(json!({"op":"poll"}))?
            == json!({"pane":"11","launch":"23","snapshot":{"revision":"2","status":"working"},"completedTurn":null}),
        "prompt start was not observed",
    )?;
    let stop = br#"{"hook_event_name":"Stop","session_id":"root-1","prompt_id":"p-1","last_assistant_message":"private answer must-not-cross","transcript_path":"/private/path"}"#;
    invoke_claude_hook(hook_environment, stop)?;
    require(
        request(json!({"op":"poll"}))?
            == json!({"pane":"11","launch":"23","snapshot":{"revision":"3","status":"finished"},"completedTurn":"1","claudeSessionId":"root-1"}),
        "completion was not delivered",
    )?;
    invoke_claude_hook(hook_environment, stop)?;
    require(
        request(json!({"op":"poll"}))?.is_null(),
        "duplicate callback replayed",
    )?;
    require(
        request(json!({"op":"snapshot","pane":"11"}))?
            == json!({"launch":"23","snapshot":{"revision":"3","status":"finished"}}),
        "snapshot did not recover latest state",
    )?;
    Ok(())
}

fn invoke_claude_hook(environment: &Value, payload: &[u8]) -> io::Result<()> {
    let mut command = Command::new(env!("CARGO_BIN_EXE_bigbud-remote-agent"));
    command.arg("--terminal-hook-claude");
    for key in [
        "BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET",
        "BIGBUD_TERMINAL_HOOK_TOKEN",
        "BIGBUD_TERMINAL_HOOK_PANE",
        "BIGBUD_TERMINAL_HOOK_LAUNCH",
    ] {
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
        .write_all(payload)?;
    let output = child.wait_with_output()?;
    require(
        output.status.success(),
        "hook callback changed provider exit status",
    )?;
    require(
        output.stdout.is_empty(),
        "hook callback wrote provider stdout",
    )?;
    require(
        output.stderr.is_empty(),
        "hook callback wrote provider stderr",
    )
}

#[test]
fn native_launcher_preserves_argv_and_scrubs_credentials_without_broker() {
    let output = Command::new(env!("CARGO_BIN_EXE_bigbud-remote-agent"))
        .args([
            "--terminal-launch-claude",
            "/bin/sh",
            "-c",
            "test -z \"${BIGBUD_TERMINAL_LAUNCH_TOKEN+x}${BIGBUD_TERMINAL_LAUNCH_SOCKET+x}${BIGBUD_TERMINAL_HOOK_TOKEN+x}\" && printf '%s' \"$1\"",
            "fixture",
            "a b",
        ])
        .env_remove("BIGBUD_TERMINAL_LAUNCH_SOCKET")
        .env("BIGBUD_TERMINAL_LAUNCH_TOKEN", "registration-fixture")
        .env("BIGBUD_TERMINAL_HOOK_TOKEN", "event-fixture")
        .output();
    assert!(output.is_ok());
    if let Ok(output) = output {
        assert!(output.status.success());
        assert_eq!(output.stdout, b"a b");
    }
}
