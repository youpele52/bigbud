use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};

#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::thread;
use std::time::{Duration, Instant};

const MAX_OUTPUT: usize = 256 * 1024;
const TIMEOUT: Duration = Duration::from_secs(30);

pub(super) struct CommandResult {
    pub stdout: Vec<u8>,
}

pub(super) enum RunFailure {
    NotStarted(&'static str),
    OutcomeUncertain(&'static str),
}

pub(super) trait Runner {
    fn run(&self, manager: &Path, args: &[&str]) -> Result<CommandResult, &'static str>;

    fn write(&self, manager: &Path, args: &[&str]) -> Result<CommandResult, RunFailure> {
        self.run(manager, args)
            .map_err(RunFailure::OutcomeUncertain)
    }
}

pub(super) struct SystemRunner;

impl Runner for SystemRunner {
    fn run(&self, manager: &Path, args: &[&str]) -> Result<CommandResult, &'static str> {
        run_bounded(manager, args)
    }

    fn write(&self, manager: &Path, args: &[&str]) -> Result<CommandResult, RunFailure> {
        run_bounded_write(manager, args)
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
    let command = manager_command(manager, args);
    capture(command, false, TIMEOUT)
}

fn run_bounded_write(manager: &Path, args: &[&str]) -> Result<CommandResult, RunFailure> {
    let mut command = manager_command(manager, args);
    #[cfg(unix)]
    command.process_group(0);
    let child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| {
            RunFailure::NotStarted("the original Homebrew manager could not be started")
        })?;
    capture_started(child, false, TIMEOUT).map_err(RunFailure::OutcomeUncertain)
}

/// The direct child is still unreaped when this is called, so its PID cannot
/// have been reused; process_group(0) made that PID the owned group ID.
fn kill_owned_processes(child: &mut Child) {
    #[cfg(unix)]
    if let Ok(group) = i32::try_from(child.id()) {
        // SAFETY: process_group(0) created this group's ID from the retained,
        // unreaped child PID, so the negative PID targets only its own group.
        unsafe {
            libc::kill(-group, libc::SIGKILL);
        }
    }
    let _ = child.kill();
}

fn manager_command(manager: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(manager);
    command
        .args(args)
        .env("HOMEBREW_NO_AUTO_UPDATE", "1")
        .env("HOMEBREW_NO_INSTALL_CLEANUP", "1")
        .env("HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK", "1")
        .env("HOMEBREW_NO_ANALYTICS", "1")
        .env("HOMEBREW_NO_ASK", "1")
        .env("HOMEBREW_NO_ENV_HINTS", "1");
    command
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
    #[cfg(unix)]
    command.process_group(0);
    let child = command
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
    capture_started(child, stderr, timeout)
}

fn capture_started(
    mut child: Child,
    stderr: bool,
    timeout: Duration,
) -> Result<CommandResult, &'static str> {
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
                kill_owned_processes(&mut child);
                let _ = child.wait();
                return Err("Homebrew command exceeded its execution deadline");
            }
            Err(_) => {
                kill_owned_processes(&mut child);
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

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn timeout_kills_owned_subprocess_before_delayed_write() {
        let root = std::env::temp_dir().join(format!(
            "bigbud-brew-timeout-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock after epoch")
                .as_nanos()
        ));
        std::fs::create_dir(&root).expect("create disposable fixture directory");
        let delayed_write = root.join("delayed-write");
        let mut command = Command::new("/bin/sh");
        command.args([
            "-c",
            "(sleep 0.5; printf written > \"$1\") & wait",
            "fixture",
            delayed_write.to_str().expect("fixture path is UTF-8"),
        ]);

        let result = capture(command, false, Duration::from_millis(100));
        thread::sleep(Duration::from_millis(600));
        let write_occurred = delayed_write.exists();
        std::fs::remove_dir_all(&root).expect("remove disposable fixture directory");

        assert!(result.is_err(), "the parent command should time out");
        assert!(
            !write_occurred,
            "the owned subprocess must not outlive timeout"
        );
    }
}
