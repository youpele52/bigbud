//! Explicit launcher. The shell's registration token never reaches the provider.
use bigbud_terminal::hooks::local_socket::LocalStream;
use serde_json::{Value, json};
use std::ffi::OsString;
use std::io;
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

const SOCKET: &str = "BIGBUD_TERMINAL_LAUNCH_SOCKET";
const TOKEN: &str = "BIGBUD_TERMINAL_LAUNCH_TOKEN";
const HOOK_KEYS: [&str; 4] = [
    "BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET",
    "BIGBUD_TERMINAL_HOOK_TOKEN",
    "BIGBUD_TERMINAL_HOOK_PANE",
    "BIGBUD_TERMINAL_HOOK_LAUNCH",
];
const OMP_HELPER: &str = "BIGBUD_TERMINAL_HOOK_OMP_HELPER";
const OPENCODE_ROOT: &str = "BIGBUD_TERMINAL_HOOK_OPENCODE_SESSION";
const MAX_LINE: u64 = 4096;

fn private_opencode_root<'a>(argv: &[&'a str]) -> Option<&'a str> {
    let [
        "run",
        "--standalone",
        "--session" | "-s",
        session,
        message @ ..,
    ] = argv
    else {
        return None;
    };
    let suffix = session.strip_prefix("ses_")?;
    (!suffix.is_empty()
        && session.len() <= 128
        && suffix
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        && message.iter().all(|arg| !arg.starts_with('-')))
    .then_some(*session)
}

/// `provider` is fixed by the launcher subcommand, never taken from the shell or provider argv.
pub(crate) fn run(provider: &'static str) -> io::Result<()> {
    let mut argv = std::env::args_os().skip(2);
    let executable = argv
        .next()
        .filter(|path| Path::new(path).is_absolute())
        .ok_or(io::ErrorKind::InvalidInput)?;
    let args: Vec<OsString> = argv.collect();
    let mut child = Command::new(&executable);
    for key in HOOK_KEYS
        .into_iter()
        .chain([SOCKET, TOKEN, OPENCODE_ROOT, OMP_HELPER])
    {
        child.env_remove(key);
    }
    if let Some((launch_args, env)) = prepare(provider, &executable, &args) {
        child.args(launch_args).envs(env);
    } else {
        child.args(args);
    }
    launch(child)
}

/// Unix replaces this process, so signals and the exit status are the provider's own.
#[cfg(unix)]
fn launch(mut child: Command) -> io::Result<()> {
    Err(child.exec())
}

/// Windows cannot replace a process: run the provider in this console and mirror its exit code.
/// Ctrl+C reaches both through the shared console; this process only waits.
#[cfg(not(unix))]
fn launch(mut child: Command) -> io::Result<()> {
    let status = child.status()?;
    // Mirror the provider's full exit code; an ExitCode return would truncate it to u8.
    #[allow(clippy::exit)]
    std::process::exit(status.code().unwrap_or(1));
}

type LaunchReply = (Vec<String>, Vec<(&'static str, String)>);
fn prepare(provider: &str, executable: &OsString, args: &[OsString]) -> Option<LaunchReply> {
    // Never send non-interactive OMP commands or their arguments to a launch broker.
    if matches!(provider, "ohMyPi" | "pi")
        && !bigbud_remote_agent::terminal_hook_owner::interactive_omp(args)
    {
        return None;
    }
    let path = std::env::var_os(SOCKET)?;
    let token = std::env::var(TOKEN).ok()?;
    let argv = args
        .iter()
        .map(|arg| arg.to_str())
        .collect::<Option<Vec<_>>>()?;
    if provider == "claude"
        && argv
            .iter()
            .any(|arg| *arg == "--settings" || arg.starts_with("--settings="))
    {
        return None;
    }
    let root = if provider == "opencode" {
        let root = private_opencode_root(&argv)?;
        if !bigbud_remote_agent::terminal_hook_install_opencode::current_for_launch(
            &std::env::current_exe().ok()?,
        ) {
            return None;
        }
        Some(root)
    } else {
        None
    };
    let cwd = std::env::current_dir().ok();
    let codex_home = std::env::var_os("CODEX_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| Path::new(&home).join(".codex")));
    let mut request = serde_json::to_vec(&json!({
        "token": token,
        "provider": provider,
        "executable": executable.to_str()?,
        "args": argv,
        "cwd": cwd.as_deref().and_then(Path::to_str),
        "codexHome": codex_home.as_deref().and_then(Path::to_str),
    }))
    .ok()?;
    request.push(b'\n');
    let reply = exchange(Path::new(&path), &request).ok()?;
    let (args, mut env) = parse_reply(provider, &reply, &argv)?;
    if matches!(provider, "ohMyPi" | "pi") {
        if Path::new(args.get(1)?)
            != Path::new(&path).with_file_name(if provider == "pi" {
                "pi.mjs"
            } else {
                "omp.mjs"
            })
        {
            return None;
        }
        env.push((
            OMP_HELPER,
            std::env::current_exe().ok()?.to_str()?.to_owned(),
        ));
    }
    if let Some(root) = root {
        env.push((OPENCODE_ROOT, root.to_owned()));
    }
    Some((args, env))
}

/// The broker may only prepend bigbud's own launch-scoped options to the user's argv.
fn valid_prefix(provider: &str, prefix: &[String]) -> bool {
    match (provider, prefix) {
        ("claude", [flag, settings]) => {
            flag == "--settings"
                && serde_json::from_str::<Value>(settings).is_ok_and(|value| value.is_object())
        }
        ("ohMyPi" | "pi", [flag, file]) => flag == "--extension" && Path::new(file).is_absolute(),
        ("copilot" | "opencode", []) => true,
        ("codex", pairs) if !pairs.is_empty() && pairs.len() % 2 == 0 => {
            pairs.chunks_exact(2).all(|pair| {
                matches!(pair, [flag, value] if flag == "-c"
                    && (value.starts_with("hooks.") || value.starts_with("notify=")))
            })
        }
        _ => false,
    }
}

fn parse_reply(provider: &str, reply: &Value, argv: &[&str]) -> Option<LaunchReply> {
    let args = reply
        .get("args")?
        .as_array()?
        .iter()
        .map(|value| value.as_str().map(str::to_owned))
        .collect::<Option<Vec<_>>>()?;
    let split = args.len().checked_sub(argv.len())?;
    let (prefix, rest) = args.split_at(split);
    if !rest.iter().map(String::as_str).eq(argv.iter().copied()) || !valid_prefix(provider, prefix)
    {
        return None;
    }
    let env = reply.get("env")?.as_object()?;
    let env = HOOK_KEYS
        .into_iter()
        .map(|key| Some((key, env.get(key)?.as_str()?.to_owned())))
        .collect::<Option<Vec<_>>>()?;
    Some((args, env))
}

fn exchange(path: &Path, request: &[u8]) -> io::Result<Value> {
    if request.len() as u64 > MAX_LINE {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let deadline = Instant::now() + Duration::from_millis(750);
    let mut stream = LocalStream::connect(path, deadline)
        .map_err(|e| io::Error::other(format!("connect: {e}")))?;
    stream.write_all_before(request, deadline)?;
    let reply = stream.read_line_before(MAX_LINE as usize, deadline)?;
    serde_json::from_slice(&reply).map_err(io::Error::other)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn observes_only_the_pinned_root_of_an_isolated_opencode_run() {
        let prefix = ["run", "--standalone", "--session", "ses_abc"];
        assert_eq!(private_opencode_root(&prefix), Some("ses_abc"));
        for extra in [
            "--continue",
            "--session",
            "--fork",
            "--server",
            "--worktree",
        ] {
            let mut args = prefix.to_vec();
            args.push(extra);
            assert_eq!(private_opencode_root(&args), None);
        }
        assert_eq!(
            private_opencode_root(&["--standalone", "--session", "ses_abc"]),
            None
        );
        assert_eq!(
            private_opencode_root(&["run", "--session", "ses_abc"]),
            None
        );
        assert_eq!(
            private_opencode_root(&["run", "--standalone", "-s", "ses_a/b"]),
            None
        );
    }

    #[test]
    fn refuses_changed_argv_or_partial_credentials() {
        let env: serde_json::Map<String, Value> = HOOK_KEYS
            .into_iter()
            .map(|key| (key.into(), json!("fixture")))
            .collect();
        let ok = |provider, args: Value, argv: &[&str]| {
            parse_reply(provider, &json!({"args":args,"env":env}), argv).is_some()
        };
        assert!(ok("claude", json!(["--settings", "{}", "a b"]), &["a b"]));
        assert!(!ok(
            "claude",
            json!(["--settings", "{}", "other"]),
            &["a b"]
        ));
        assert!(!ok("claude", json!(["--settings", "[]", "a b"]), &["a b"]));
        assert!(
            parse_reply(
                "claude",
                &json!({"args":["--settings","{}","a b"],"env":{}}),
                &["a b"]
            )
            .is_none()
        );
        assert!(ok(
            "codex",
            json!(["-c", "hooks.Stop=[]", "-c", "notify=[]", "x"]),
            &["x"]
        ));
        assert!(!ok("codex", json!(["-c", "model=\"o3\"", "x"]), &["x"]));
        assert!(!ok("codex", json!(["--settings", "{}", "x"]), &["x"]));
        assert!(!ok("codex", json!(["x"]), &["x"]));
        assert!(!ok("opencode", json!(["-c", "hooks.Stop=[]", "x"]), &["x"]));
        assert!(ok("copilot", json!(["x"]), &["x"]));
        assert!(!ok("copilot", json!(["--extra", "x"]), &["x"]));
    }
}

#[cfg(all(test, unix))]
mod transport_tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::UnixListener;

    #[test]
    fn exchanges_one_request_with_a_private_fixture() {
        let result = exercise();
        assert!(result.is_ok(), "{result:?}");
    }

    fn exercise() -> io::Result<()> {
        let path = std::env::temp_dir().join(format!("bl-{}", std::process::id()));
        let listener = UnixListener::bind(&path).map_err(|e| {
            io::Error::other(format!("bind ({} bytes): {e}", path.as_os_str().len()))
        })?;
        struct Cleanup<'a>(&'a Path);
        impl Drop for Cleanup<'_> {
            fn drop(&mut self) {
                let _ = std::fs::remove_file(self.0);
            }
        }
        let _cleanup = Cleanup(&path);
        let broker = std::thread::spawn(move || -> io::Result<()> {
            let (mut stream, _) = listener.accept()?;
            stream.set_read_timeout(Some(Duration::from_secs(1)))?;
            stream.set_write_timeout(Some(Duration::from_secs(1)))?;
            let mut input = String::new();
            BufReader::new(&stream).read_line(&mut input)?;
            if input != "{\"fixture\":true}\n" {
                return Err(io::Error::other("unexpected launch request"));
            }
            stream.write_all(b"{\"fixture\":true}\n")
        });
        let reply = exchange(&path, b"{\"fixture\":true}\n")
            .map_err(|e| io::Error::other(format!("exchange: {e}")))?;
        broker
            .join()
            .map_err(|_| io::Error::other("broker thread failed"))??;
        if reply != json!({"fixture": true}) {
            return Err(io::Error::other("unexpected launch reply"));
        }
        Ok(())
    }
}
