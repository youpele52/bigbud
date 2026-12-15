use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const MAX_OUTPUT: usize = 256 * 1024;
const TIMEOUT: Duration = Duration::from_secs(30);

pub(super) struct CommandResult {
    pub stdout: Vec<u8>,
}

pub(super) trait Runner {
    fn run(&self, manager: &Path, args: &[&str]) -> Result<CommandResult, &'static str>;
}

pub(super) struct SystemRunner;

impl Runner for SystemRunner {
    fn run(&self, manager: &Path, args: &[&str]) -> Result<CommandResult, &'static str> {
        run_bounded(manager, args)
    }
}

fn read_limited<R: Read>(mut stream: R) -> Result<Vec<u8>, &'static str> {
    let mut output = Vec::new();
    let mut chunk = [0_u8; 8192];
    loop {
        let count = stream
            .read(&mut chunk)
            .map_err(|_| "Homebrew output could not be read")?;
        if count == 0 {
            return Ok(output);
        }
        if output.len().saturating_add(count) > MAX_OUTPUT {
            return Err("Homebrew output exceeds the configured limit");
        }
        output.extend_from_slice(chunk.get(..count).ok_or("invalid Homebrew output length")?);
    }
}

fn run_bounded(manager: &Path, args: &[&str]) -> Result<CommandResult, &'static str> {
    let mut command = Command::new(manager);
    command
        .args(args)
        .env("HOMEBREW_NO_AUTO_UPDATE", "1")
        .env("HOMEBREW_NO_INSTALL_CLEANUP", "1")
        .env("HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK", "1")
        .env("HOMEBREW_NO_ANALYTICS", "1")
        .env("HOMEBREW_NO_ASK", "1")
        .env("HOMEBREW_NO_ENV_HINTS", "1");
    capture(command, false, TIMEOUT)
}

pub(super) fn version_output(path: &Path, poppler: bool) -> Result<Vec<u8>, &'static str> {
    let mut command = Command::new(path);
    command
        .env_clear()
        .env("LC_ALL", "C")
        .env("PATH", "/usr/bin:/bin")
        .arg(if poppler { "-v" } else { "--version" });
    Ok(capture(command, poppler, Duration::from_secs(4))?.stdout)
}

fn capture(
    mut command: Command,
    stderr: bool,
    timeout: Duration,
) -> Result<CommandResult, &'static str> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(if stderr {
            Stdio::null()
        } else {
            Stdio::piped()
        })
        .stderr(if stderr {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .spawn()
        .map_err(|_| "the original Homebrew manager could not be started")?;
    let output: Box<dyn Read + Send> = if stderr {
        Box::new(child.stderr.take().ok_or("missing stderr")?)
    } else {
        Box::new(child.stdout.take().ok_or("missing stdout")?)
    };
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    thread::spawn(move || {
        let _ = send.send(read_limited(output));
    });
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if start.elapsed() < timeout => thread::sleep(Duration::from_millis(20)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Homebrew command exceeded its execution deadline");
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Homebrew command status could not be determined");
            }
        }
    };
    let output = receive
        .recv_timeout(timeout.saturating_sub(start.elapsed()))
        .map_err(|_| "Homebrew output reader failed")??;
    if !status.success() {
        return Err("Homebrew command failed; no retry was attempted");
    }
    if output.len() > MAX_OUTPUT || output.contains(&0) {
        return Err("Homebrew output is malformed or oversized");
    }
    Ok(CommandResult { stdout: output })
}
