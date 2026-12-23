//! Private launch broker on the remote host: the shell wrapper's native launcher exchanges a
//! pane registration token for one provider child's launch arguments and hook environment.
//! Same one-line JSON protocol as the local server broker.
use super::{Pane, Runtime};
use serde_json::{Value, json};
use std::ffi::OsString;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const MAX_LINE: u64 = 4096;
const DEADLINE: Duration = Duration::from_millis(750);
const PROVIDERS: [&str; 6] = ["claude", "codex", "copilot", "opencode", "ohMyPi", "pi"];

pub(super) fn new_token() -> Option<String> {
    let mut bytes = [0u8; 32];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut random| random.read_exact(&mut bytes))
        .ok()?;
    Some(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

pub(super) fn start(path: &Path, runtime: Arc<Mutex<Runtime>>) -> io::Result<()> {
    let listener = UnixListener::bind(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    std::thread::Builder::new()
        .name("terminal-hook-launch-broker".to_owned())
        .spawn(move || {
            for stream in listener.incoming().flatten() {
                let _ = handle(stream, &runtime);
            }
        })?;
    Ok(())
}

fn handle(stream: UnixStream, runtime: &Mutex<Runtime>) -> io::Result<()> {
    stream.set_read_timeout(Some(DEADLINE))?;
    stream.set_write_timeout(Some(DEADLINE))?;
    let mut line = Vec::new();
    BufReader::new(stream.try_clone()?)
        .take(MAX_LINE)
        .read_until(b'\n', &mut line)?;
    let request: Value = serde_json::from_slice(&line).map_err(io::Error::other)?;
    // Silence is the refusal: the launcher then runs the provider uninstrumented.
    let Some(reply) = prepare(&request, runtime) else {
        return Ok(());
    };
    let mut encoded = serde_json::to_vec(&reply).map_err(io::Error::other)?;
    encoded.push(b'\n');
    if encoded.len() as u64 > MAX_LINE {
        return Ok(());
    }
    (&stream).write_all(&encoded)
}

fn prepare(request: &Value, runtime: &Mutex<Runtime>) -> Option<Value> {
    let token = request.get("token")?.as_str()?;
    let provider = request
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("claude");
    if !PROVIDERS.contains(&provider) {
        return None;
    }
    let executable = request.get("executable")?.as_str()?;
    if !Path::new(executable).is_absolute() {
        return None;
    }
    let args = request
        .get("args")?
        .as_array()?
        .iter()
        .map(|value| value.as_str().map(OsString::from))
        .collect::<Option<Vec<_>>>()?;
    let path = |key: &str| {
        request
            .get(key)
            .and_then(Value::as_str)
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
    };
    let helper = std::env::current_exe().ok()?;
    // Keep provider config reads outside the pane lock.
    let launch_args = if matches!(provider, "ohMyPi" | "pi") {
        None
    } else {
        Some(crate::terminal_hook_owner::provider_launch_args(
            provider,
            &helper,
            &args,
            path("codexHome").as_deref(),
            path("cwd").as_deref(),
        )?)
    };
    let mut runtime = runtime.lock().ok()?;
    let pane = *runtime
        .panes
        .iter()
        .find(|(_, pane)| constant_time_eq(pane.token.as_bytes(), token.as_bytes()))?
        .0;
    let launch_args = match launch_args {
        Some(args) => args,
        None => runtime.owner.extension_launch_args(provider, &args)?,
    };
    let launch = runtime.next;
    runtime.next = runtime.next.checked_add(1)?;
    if let Some(Pane {
        launch: Some((previous, _)),
        ..
    }) = runtime.panes.get(&pane)
    {
        let previous = *previous;
        runtime.owner.revoke(pane, previous);
    }
    let credential = runtime.owner.register(pane, launch, false).ok()?;
    let callback = runtime.owner.callback_socket().to_str()?.to_owned();
    runtime.panes.get_mut(&pane)?.launch = Some((launch, provider.to_owned()));
    Some(json!({
        "args": launch_args,
        "env": {
            "BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET": callback,
            "BIGBUD_TERMINAL_HOOK_TOKEN": credential.capability_hex(),
            "BIGBUD_TERMINAL_HOOK_PANE": pane.to_string(),
            "BIGBUD_TERMINAL_HOOK_LAUNCH": launch.to_string(),
        },
    }))
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    left.len() == right.len()
        && left
            .iter()
            .zip(right)
            .fold(0u8, |difference, (a, b)| difference | (a ^ b))
            == 0
}
