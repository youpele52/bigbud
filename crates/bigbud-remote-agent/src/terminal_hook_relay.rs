//! `--terminal-hook-relay`: the Direct SSH hook helper. It runs on the remote host over a
//! no-PTY SSH channel and drives the same runtime as remote-agent terminals. The pane's shell
//! receives its hook environment only through an owner-only file, never through argv.
//!
//! JSON lines on stdin: `{"op":"hello","version":1}`, `{"op":"pane","id","files":[...]}`,
//! `{"op":"release","id"}`. On stdout: one reply per request, plus unsolicited
//! `{"event":"status",...}` lines. Exits when stdin closes, releasing every pane.
use crate::terminal_hook_remote;
use bigbud_protocol::v1;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::{self, BufRead, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub const VERSION: u64 = 1;
const MAX_LINE: usize = 256 * 1024;
const MAX_PANES: usize = 64;

type Output = Arc<Mutex<Box<dyn Write + Send>>>;

fn emit(output: &Output, value: &Value) -> io::Result<()> {
    let mut output = output
        .lock()
        .map_err(|_| io::Error::other("relay output poisoned"))?;
    serde_json::to_writer(&mut *output, value).map_err(io::Error::other)?;
    output.write_all(b"\n")?;
    output.flush()
}

fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\"'\"'"))
}

/// `export KEY='value'` lines, readable only by the owner.
fn write_env_file(path: &Path, env: &[(String, String)]) -> io::Result<()> {
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    for (key, value) in env {
        if key.is_empty() || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
            return Err(io::ErrorKind::InvalidData.into());
        }
        writeln!(file, "export {key}={}", quote(value))?;
    }
    file.sync_all()
}

fn parse_files(value: &Value) -> Option<v1::TerminalAgentHooks> {
    let files = value
        .as_array()?
        .iter()
        .map(|file| {
            Some(v1::TerminalAgentHookFile {
                relative_path: file.get("path")?.as_str()?.to_owned(),
                content: file.get("content")?.as_str()?.as_bytes().to_vec(),
                executable: file
                    .get("executable")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            })
        })
        .collect::<Option<Vec<_>>>()?;
    Some(v1::TerminalAgentHooks { files })
}

struct Relay {
    output: Output,
    panes: HashSet<String>,
    env_files: HashMap<String, PathBuf>,
}

impl Relay {
    fn reply(&mut self, request: &Value) -> Value {
        let id = request
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default();
        match request.get("op").and_then(Value::as_str) {
            Some("hello") => json!({"op":"hello","version":VERSION}),
            Some("pane") => self
                .pane(id, request)
                .unwrap_or_else(|| json!({"op":"pane","id":id,"refused":true})),
            Some("release") => {
                self.release(id);
                json!({"op":"release","id":id})
            }
            _ => json!({"op":"error"}),
        }
    }

    fn pane(&mut self, id: &str, request: &Value) -> Option<Value> {
        let valid = !id.is_empty()
            && id.len() <= 128
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        if !valid || self.panes.contains(id) || self.panes.len() >= MAX_PANES {
            return None;
        }
        let hooks = parse_files(request.get("files")?)?;
        let pty_id = format!("relay-{id}");
        let base: HashMap<String, String> = std::env::vars().collect();
        let env = terminal_hook_remote::prepare_pane(&pty_id, &hooks, &base)?;
        let socket = env
            .iter()
            .find(|(key, _)| key == "BIGBUD_TERMINAL_LAUNCH_SOCKET")
            .map(|(_, value)| PathBuf::from(value))?;
        let path = socket.with_file_name(format!("env-{id}.sh"));
        if write_env_file(&path, &env).is_err() {
            terminal_hook_remote::release_pane(&pty_id);
            return None;
        }
        self.panes.insert(id.to_owned());
        self.env_files.insert(id.to_owned(), path.clone());
        Some(json!({"op":"pane","id":id,"envFile":path}))
    }

    fn release(&mut self, id: &str) {
        if self.panes.remove(id) {
            terminal_hook_remote::release_pane(&format!("relay-{id}"));
        }
        if let Some(path) = self.env_files.remove(id) {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// One newline-terminated request; `None` at end of input or for an oversized line.
fn read_line(input: &mut impl BufRead) -> io::Result<Option<Vec<u8>>> {
    let mut line = Vec::new();
    loop {
        let bytes = input.fill_buf()?;
        if bytes.is_empty() {
            return Ok(None);
        }
        let newline = bytes.iter().position(|byte| *byte == b'\n');
        let take = newline.map_or(bytes.len(), |position| position + 1);
        if line.len() + take > MAX_LINE {
            return Ok(None);
        }
        line.extend_from_slice(bytes.get(..take).unwrap_or_default());
        input.consume(take);
        if newline.is_some() {
            return Ok(Some(line));
        }
    }
}

/// Serve one relay session; returns when `input` closes.
pub fn serve(input: impl BufRead, output: Box<dyn Write + Send>) -> io::Result<()> {
    let output: Output = Arc::new(Mutex::new(output));
    let sink = Arc::clone(&output);
    terminal_hook_remote::set_status_sink(Box::new(move |pty_id, frame| {
        let (Some(id), Some(v1::frame::Payload::TerminalAgentStatus(status))) =
            (pty_id.strip_prefix("relay-"), frame.payload)
        else {
            return;
        };
        let _ = emit(
            &sink,
            &json!({
                "event": "status",
                "id": id,
                "launch": status.launch,
                "revision": status.revision,
                "state": status.state,
                "completedTurn": status.completed_turn,
                "provider": status.provider,
            }),
        );
    }));
    let mut relay = Relay {
        output: Arc::clone(&output),
        panes: HashSet::new(),
        env_files: HashMap::new(),
    };
    let mut input = input;
    while let Some(line) = read_line(&mut input)? {
        let reply = serde_json::from_slice::<Value>(&line)
            .map(|request| relay.reply(&request))
            .unwrap_or_else(|_| json!({"op":"error"}));
        emit(&relay.output, &reply)?;
    }
    for id in relay.panes.clone() {
        relay.release(&id);
    }
    Ok(())
}

#[cfg(test)]
#[path = "terminal_hook_relay.tests.rs"]
mod tests;
