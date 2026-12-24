//! Fixed commands without a shell, and bounded read-only runs of them.

use crate::context::Context;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc::{Receiver, sync_channel};
use std::thread;
use std::time::{Duration, Instant};

const MAX_OUTPUT: usize = 256 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Invocation {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub env: Vec<(&'static str, String)>,
}

impl Invocation {
    pub fn new(program: impl Into<PathBuf>, args: &[&str]) -> Self {
        Self {
            program: program.into(),
            args: args.iter().map(|arg| (*arg).to_owned()).collect(),
            env: Vec::new(),
        }
    }

    pub fn env(mut self, values: &[(&'static str, &str)]) -> Self {
        self.env.extend(
            values
                .iter()
                .map(|(name, value)| (*name, (*value).to_owned())),
        );
        self
    }

    /// What the user sees. bigbud's own settings for the installer are left out.
    pub fn argv(&self) -> Vec<String> {
        std::iter::once(self.program.to_string_lossy().into_owned())
            .chain(self.args.iter().cloned())
            .collect()
    }

    /// Closed input, only allowlisted environment, and its own process group so that
    /// stopping bigbud's group never reaches it.
    pub fn command(&self, context: &Context, folder: &Path) -> Command {
        let mut command = Command::new(&self.program);
        command
            .args(&self.args)
            .env_clear()
            .envs(&context.env)
            .envs(self.env.iter().map(|(name, value)| (name, value)))
            .current_dir(folder)
            .stdin(Stdio::null());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        command
    }
}

#[derive(Debug)]
pub(crate) struct Captured {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

impl Captured {
    pub fn text(&self) -> Result<&str, ReadFailure> {
        std::str::from_utf8(&self.stdout).map_err(|_| ReadFailure::Malformed)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ReadFailure {
    NotStarted,
    TimedOut,
    Oversized,
    Malformed,
    Lost,
}

impl ReadFailure {
    pub fn code(self) -> &'static str {
        match self {
            Self::NotStarted => "installer_unavailable",
            Self::TimedOut => "timeout",
            Self::Oversized | Self::Malformed | Self::Lost => "output_unreadable",
        }
    }
}

/// Runs a command that changes nothing. Only these may be stopped when they take too long;
/// anything that writes goes through `operation::launch` instead.
pub(crate) fn read(
    invocation: &Invocation,
    context: &Context,
    limit: Duration,
) -> Result<Captured, ReadFailure> {
    let mut child = invocation
        .command(context, &std::env::temp_dir())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| ReadFailure::NotStarted)?;
    let stdout = child.stdout.take().map(collect);
    let stderr = child.stderr.take().map(collect);
    let deadline = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(15)),
            Ok(None) => return Err(stop(&mut child, ReadFailure::TimedOut)),
            Err(_) => return Err(stop(&mut child, ReadFailure::Lost)),
        }
    };
    let receive = |stream: Option<Receiver<Result<Vec<u8>, ReadFailure>>>| {
        stream
            .ok_or(ReadFailure::Lost)?
            .recv_timeout(Duration::from_secs(2))
            .map_err(|_| ReadFailure::Lost)?
    };
    Ok(Captured {
        status,
        stdout: receive(stdout)?,
        stderr: receive(stderr)?,
    })
}

fn collect(mut stream: impl Read + Send + 'static) -> Receiver<Result<Vec<u8>, ReadFailure>> {
    let (send, receive) = sync_channel(1);
    thread::spawn(move || {
        let mut output = Vec::new();
        let mut oversized = false;
        let mut chunk = [0_u8; 8192];
        // Keep draining past the limit so the child can still finish.
        let result = loop {
            match stream.read(&mut chunk) {
                Ok(0) if oversized => break Err(ReadFailure::Oversized),
                Ok(0) => break Ok(output),
                Ok(count) => {
                    oversized |= output.len().saturating_add(count) > MAX_OUTPUT;
                    if let (false, Some(part)) = (oversized, chunk.get(..count)) {
                        output.extend_from_slice(part);
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
                Err(_) => break Err(ReadFailure::Lost),
            }
        };
        // The reader may already have given up; there is nobody left to tell.
        let _ = send.send(result);
    });
    receive
}

fn stop(child: &mut Child, reason: ReadFailure) -> ReadFailure {
    #[cfg(unix)]
    if let Ok(group) = i32::try_from(child.id()) {
        // SAFETY: process_group(0) made this unreaped child's PID its own group ID, so the
        // negative PID reaches only the read-only command started here.
        unsafe {
            libc::kill(-group, libc::SIGKILL);
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    reason
}

#[cfg(test)]
#[cfg(unix)]
mod tests {
    use super::*;
    use crate::context::fixture::Sandbox;

    #[test]
    fn a_read_that_takes_too_long_is_stopped_with_its_children() {
        let sandbox = Sandbox::new();
        let late = sandbox.root.join("late");
        let script = sandbox.script(
            "slow",
            &format!("(sleep 0.6; printf x > '{}') & wait", late.display()),
        );
        let result = read(
            &Invocation::new(script, &[]),
            &sandbox.context,
            Duration::from_millis(100),
        );
        thread::sleep(Duration::from_millis(800));
        assert_eq!(result.err(), Some(ReadFailure::TimedOut));
        assert!(!late.exists());
    }

    #[test]
    fn output_over_the_limit_is_refused_after_the_command_ends() {
        let sandbox = Sandbox::new();
        let script = sandbox.script("loud", "head -c 400000 /dev/zero");
        let result = read(
            &Invocation::new(script, &[]),
            &sandbox.context,
            Duration::from_secs(10),
        );
        assert_eq!(result.err(), Some(ReadFailure::Oversized));
    }

    #[test]
    fn only_allowlisted_environment_reaches_a_command() {
        let sandbox = Sandbox::new();
        let script = sandbox.script("env", "env");
        let output = read(
            &Invocation::new(script, &[]).env(&[("MUSE_LOGIN", "0")]),
            &sandbox.context,
            Duration::from_secs(10),
        )
        .expect("env runs");
        let text = output.text().expect("text");
        assert!(text.contains("HOME=") && text.contains("MUSE_LOGIN=0"));
        // Cargo sets this for the test process, so inheriting anything would show it.
        assert!(!text.contains("CARGO"));
    }
}
