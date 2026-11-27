//! An approved `Match exec`: `/bin/sh -c` with the resolved executable in
//! place of the first word, the owner's fixed environment, stdin and stdout
//! closed, at most 5 s. Only the exit status is used; a timeout is a refusal,
//! never a non-match, and the whole process group is killed.

use super::ErrorCode;
use super::executable::FIXED_SEARCH_PATH;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const EXEC_LIMIT: Duration = Duration::from_secs(5);

pub(super) fn run(command: &str) -> Result<bool, ErrorCode> {
    let mut shell = Command::new("/bin/sh");
    shell
        .arg("-c")
        .arg(command)
        .env_clear()
        .env("PATH", FIXED_SEARCH_PATH)
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0);
    if let Some(home) = std::env::var_os("HOME") {
        shell.env("HOME", home);
    }
    let mut child = shell.spawn().map_err(|_| ErrorCode::RouteUnavailable)?;
    let deadline = Instant::now() + EXEC_LIMIT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status.success()),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            _ => break,
        }
    }
    if let Ok(group) = i32::try_from(child.id()) {
        // SAFETY: signals only the process group this owner just created.
        unsafe {
            libc::kill(-group, libc::SIGKILL);
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(ErrorCode::RouteUnavailable)
}
