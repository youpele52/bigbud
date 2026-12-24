use super::*;
use bigbud_terminal::hooks::{Fact, frame::Frame};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::sync::mpsc;

fn hooks() -> v1::TerminalAgentHooks {
    v1::TerminalAgentHooks {
        files: vec![v1::TerminalAgentHookFile {
            relative_path: "bash/bigbud.bash".to_owned(),
            content: b"# @BIGBUD_HOOK_DIR@".to_vec(),
            executable: false,
        }],
    }
}

fn exchange(socket: &str, request: &Value) -> std::io::Result<Value> {
    let mut stream = UnixStream::connect(socket)?;
    writeln!(stream, "{request}")?;
    let mut line = String::new();
    BufReader::new(stream).read_line(&mut line)?;
    serde_json::from_str(&line).map_err(std::io::Error::other)
}

#[test]
fn remote_pane_launch_reports_status_for_its_pty_only() {
    let result = exercise("claude")
        .and_then(|()| exercise("ohMyPi"))
        .and_then(|()| exercise("pi"));
    assert!(result.is_ok(), "{result:?}");
}

fn exercise(provider: &str) -> std::io::Result<()> {
    let _serial = SINK_TEST_LOCK
        .lock()
        .unwrap_or_else(|poison| poison.into_inner());
    let (sender, receiver) = mpsc::channel();
    let sender = Mutex::new(sender);
    set_status_sink(Box::new(move |pty_id, frame| {
        if let Ok(sender) = sender.lock() {
            let _ = sender.send((pty_id.to_owned(), frame));
        }
    }));
    let env: HashMap<_, _> = prepare_pane("pty-remote-1", &hooks(), &HashMap::new())
        .ok_or_else(|| std::io::Error::other("pane not prepared"))?
        .into_iter()
        .collect();
    if !active() {
        return Err(std::io::Error::other(
            "registered pane did not inhibit upgrade",
        ));
    }
    let socket = env
        .get("BIGBUD_TERMINAL_LAUNCH_SOCKET")
        .ok_or_else(|| std::io::Error::other("missing launch socket"))?;
    let refused = exchange(
        socket,
        &json!({"token":"0".repeat(64),"provider":"claude","executable":"/bin/claude","args":[]}),
    );
    if refused.is_ok() {
        return Err(std::io::Error::other("a wrong token was served"));
    }
    let reply = exchange(
        socket,
        &json!({
            "token": env.get("BIGBUD_TERMINAL_LAUNCH_TOKEN"),
            "provider": provider,
            "executable": match provider { "ohMyPi" => "/bin/omp", "pi" => "/bin/pi", _ => "/bin/claude" },
            "args": ["--resume", "x"],
        }),
    )?;
    if reply.pointer("/args/0")
        != Some(&json!(if provider != "claude" {
            "--extension"
        } else {
            "--settings"
        }))
        || reply.pointer("/args/3") != Some(&json!("x"))
    {
        return Err(std::io::Error::other("unexpected launch args"));
    }
    let token = reply
        .pointer("/env/BIGBUD_TERMINAL_HOOK_TOKEN")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let launch: u64 = reply
        .pointer("/env/BIGBUD_TERMINAL_HOOK_LAUNCH")
        .and_then(Value::as_str)
        .and_then(|launch| launch.parse().ok())
        .unwrap_or_default();
    let ingress = std::path::Path::new(socket).with_file_name("c");
    for fact in [
        Fact::Observed,
        Fact::Started { turn: 1 },
        Fact::ApprovalRequested {
            turn: 1,
            request: 1,
        },
        Fact::ApprovalResolved {
            turn: 1,
            request: 1,
        },
        Fact::QuestionRequested {
            turn: 1,
            request: 2,
        },
        Fact::QuestionResolved {
            turn: 1,
            request: 2,
        },
        Fact::Completed { turn: 1 },
    ] {
        bigbud_terminal::hooks::ingress::send(&ingress, token, Frame { launch, fact })?;
    }
    let mut seen = Vec::new();
    while seen.len() < 7 {
        let (pty_id, frame) = receiver
            .recv_timeout(Duration::from_secs(5))
            .map_err(std::io::Error::other)?;
        let Some(v1::frame::Payload::TerminalAgentStatus(status)) = frame.payload else {
            return Err(std::io::Error::other("unexpected frame"));
        };
        if pty_id != "pty-remote-1" || status.provider != provider || status.launch != launch {
            return Err(std::io::Error::other("status not bound to its PTY launch"));
        }
        seen.push((status.state, status.completed_turn));
    }
    let expected = [
        ("idle", 0),
        ("working", 0),
        ("needs-approval", 0),
        ("working", 0),
        ("needs-input", 0),
        ("working", 0),
        ("finished", 1),
    ]
    .map(|(state, turn)| (state.to_owned(), turn));
    if seen != expected {
        return Err(std::io::Error::other(format!(
            "unexpected statuses {seen:?}"
        )));
    }
    let snapshot = attach_snapshot("pty-remote-1").and_then(|frame| frame.payload);
    if !matches!(snapshot, Some(v1::frame::Payload::TerminalAgentStatus(s))
        if s.launch == launch && s.revision == 7 && s.state == "finished" && s.completed_turn == 0)
        || attach_snapshot("not-this-pane").is_some()
    {
        return Err(std::io::Error::other(
            "reattach did not get a pane-scoped status-only snapshot",
        ));
    }
    release_pane("pty-remote-1");
    if active() {
        return Err(std::io::Error::other(
            "released pane still inhibits upgrade",
        ));
    }
    if attach_snapshot("pty-remote-1").is_some() {
        return Err(std::io::Error::other(
            "released pane retained an attach snapshot",
        ));
    }
    if bigbud_terminal::hooks::ingress::send(
        &ingress,
        token,
        Frame {
            launch,
            fact: Fact::Started { turn: 2 },
        },
    )
    .unwrap_or(false)
    {
        return Err(std::io::Error::other(
            "released launch still admitted facts",
        ));
    }
    Ok(())
}

#[test]
fn same_pid_upgrade_gets_a_fresh_socket_directory() -> std::io::Result<()> {
    let old = runtime_dir()?;
    let listener = std::os::unix::net::UnixListener::bind(old.join("c"))?;
    let new = runtime_dir()?;
    if old == new {
        return Err(std::io::Error::other("reused a stale runtime directory"));
    }
    let replacement = std::os::unix::net::UnixListener::bind(new.join("c"))?;
    drop((listener, replacement));
    for dir in [old, new] {
        std::fs::remove_file(dir.join("c"))?;
        std::fs::remove_dir(dir)?;
    }
    Ok(())
}

#[test]
fn a_marker_only_pane_never_starts_or_registers_with_the_hook_runtime() -> std::io::Result<()> {
    let _serial = SINK_TEST_LOCK
        .lock()
        .unwrap_or_else(|poison| poison.into_inner());
    let panes = |runtime: Option<&Option<Arc<Mutex<Runtime>>>>| {
        runtime
            .cloned()
            .flatten()
            .and_then(|runtime| runtime.lock().ok().map(|r| (r.panes.len(), r.by_pty.len())))
    };
    let before = panes(RUNTIME.get());
    let integration = v1::TerminalShellIntegration {
        files: hooks().files,
    };
    let env: HashMap<_, _> = prepare_markers(&integration, &HashMap::new())
        .ok_or_else(|| std::io::Error::other("markers not prepared"))?
        .into_iter()
        .collect();
    let dir = env
        .get("BIGBUD_SHELL_INTEGRATION_DIR")
        .map(PathBuf::from)
        .ok_or_else(|| std::io::Error::other("missing integration directory"))?;
    if std::fs::read_to_string(dir.join("bash/bigbud.bash"))? != format!("# {}", dir.display()) {
        return Err(std::io::Error::other(
            "files not installed with the directory",
        ));
    }
    if dir.parent() != private_dir().map(PathBuf::as_path) {
        return Err(std::io::Error::other(
            "installed outside the private directory",
        ));
    }
    if env.keys().any(|name| name.starts_with("BIGBUD_TERMINAL_")) {
        return Err(std::io::Error::other(
            "marker pane got hook or launch variables",
        ));
    }
    if panes(RUNTIME.get()) != before {
        return Err(std::io::Error::other(
            "marker pane touched the hook runtime",
        ));
    }
    Ok(())
}
