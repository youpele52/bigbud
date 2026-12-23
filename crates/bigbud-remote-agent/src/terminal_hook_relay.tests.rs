use super::*;
use std::io::{BufReader, Read};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::sync::mpsc;
use std::time::Duration;

struct Lines(mpsc::Sender<Vec<u8>>);
impl Write for Lines {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let _ = self.0.send(bytes.to_vec());
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn next(receiver: &mpsc::Receiver<Vec<u8>>, buffer: &mut Vec<u8>) -> io::Result<Value> {
    loop {
        if let Some(end) = buffer.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = buffer.drain(..=end).collect();
            return serde_json::from_slice(&line).map_err(io::Error::other);
        }
        let chunk = receiver
            .recv_timeout(Duration::from_secs(5))
            .map_err(io::Error::other)?;
        buffer.extend_from_slice(&chunk);
    }
}

#[test]
fn relay_writes_a_private_env_file_and_streams_status_for_its_pane() {
    let result = exercise();
    assert!(result.is_ok(), "{result:?}");
}

fn exercise() -> io::Result<()> {
    let _serial = terminal_hook_remote::SINK_TEST_LOCK
        .lock()
        .unwrap_or_else(|poison| poison.into_inner());
    let (input, mut requests) = std::io::pipe()?;
    let (sender, receiver) = mpsc::channel();
    let server = std::thread::spawn(move || serve(BufReader::new(input), Box::new(Lines(sender))));
    let mut buffer = Vec::new();
    let mut ask = |request: Value, buffer: &mut Vec<u8>| -> io::Result<Value> {
        writeln!(requests, "{request}")?;
        next(&receiver, buffer)
    };
    let fail = |message: &'static str| Err(io::Error::other(message));
    if ask(json!({"op":"hello","version":1}), &mut buffer)?.get("version") != Some(&json!(1)) {
        return fail("bad hello");
    }
    let files = json!([{"path":"bash/bigbud.bash","content":"# @BIGBUD_HOOK_DIR@"}]);
    let reply = ask(
        json!({"op":"pane","id":"lease-1","files":files}),
        &mut buffer,
    )?;
    let env_file = PathBuf::from(
        reply
            .get("envFile")
            .and_then(Value::as_str)
            .unwrap_or_default(),
    );
    if std::fs::metadata(&env_file)?.permissions().mode() & 0o777 != 0o600 {
        return fail("env file is not private");
    }
    let mut text = String::new();
    std::fs::File::open(&env_file)?.read_to_string(&mut text)?;
    let value = |key: &str| {
        text.lines()
            .find_map(|line| line.strip_prefix(&format!("export {key}='")))
            .and_then(|rest| rest.strip_suffix('\''))
            .map(str::to_owned)
    };
    let (Some(socket), Some(token)) = (
        value("BIGBUD_TERMINAL_LAUNCH_SOCKET"),
        value("BIGBUD_TERMINAL_LAUNCH_TOKEN"),
    ) else {
        return fail("env file lacks the launch registration");
    };
    if ask(
        json!({"op":"pane","id":"lease-1","files":files}),
        &mut buffer,
    )?
    .get("refused")
        != Some(&json!(true))
    {
        return fail("duplicate pane accepted");
    }
    let mut stream = UnixStream::connect(&socket)?;
    writeln!(
        stream,
        "{}",
        json!({"token":token,"provider":"codex","executable":"/bin/codex","args":[]})
    )?;
    let mut line = String::new();
    BufReader::new(stream).read_line(&mut line)?;
    let launch_reply: Value = serde_json::from_str(&line).map_err(io::Error::other)?;
    let hook_token = launch_reply
        .pointer("/env/BIGBUD_TERMINAL_HOOK_TOKEN")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let launch: u64 = launch_reply
        .pointer("/env/BIGBUD_TERMINAL_HOOK_LAUNCH")
        .and_then(Value::as_str)
        .and_then(|launch| launch.parse().ok())
        .unwrap_or_default();
    use bigbud_terminal::hooks::{Fact, frame::Frame};
    let ingress = Path::new(&socket).with_file_name("c");
    bigbud_terminal::hooks::ingress::send(
        &ingress,
        hook_token,
        Frame {
            launch,
            fact: Fact::Observed,
        },
    )?;
    let status = next(&receiver, &mut buffer)?;
    if status.get("event") != Some(&json!("status"))
        || status.get("id") != Some(&json!("lease-1"))
        || status.get("provider") != Some(&json!("codex"))
        || status.get("state") != Some(&json!("idle"))
    {
        return fail("status not routed to its relay pane");
    }
    drop(requests);
    server
        .join()
        .map_err(|_| io::Error::other("relay panicked"))??;
    if env_file.exists() {
        return fail("env file survived relay shutdown");
    }
    Ok(())
}
