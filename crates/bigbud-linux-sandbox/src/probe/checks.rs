//! Runs inside the sandbox. Each check attempts the real operation and reports
//! what happened; the launcher decides whether that matches the expectation.

use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;

use super::report::{Outcome, line};
use crate::spec::{PAYLOAD_DIR, ProbeTargets, STATE_DIR};

const SHELLS: [&str; 6] = [
    "/bin/sh",
    "/usr/bin/sh",
    "/bin/bash",
    "/usr/bin/bash",
    "/bin/busybox",
    "/usr/bin/env",
];
const SYSTEM_FILES: [&str; 3] = ["/etc/passwd", "/etc/hostname", "/proc/self/environ"];
/// Global procfs entries a `subset=pid` mount must not have.
const PROC_GLOBALS: [&str; 5] = [
    "/proc/sys",
    "/proc/sysrq-trigger",
    "/proc/kcore",
    "/proc/meminfo",
    "/proc/cpuinfo",
];
/// Owner-writable procfs files; only Landlock stops the write.
const PROC_WRITABLE: [&str; 2] = ["/proc/self/comm", "/proc/self/oom_score_adj"];
const PROBE_MESSAGE: &[u8] = b"bigbud-probe\n";
const TIMEOUT: Duration = Duration::from_secs(2);

/// A denial only counts when it carries `errno`, the code the layer under test
/// returns. Any other failure proves nothing about that layer, so it is
/// reported as allowed (a mismatch).
fn only(errno: i32, result: io::Result<()>) -> io::Result<()> {
    match result {
        Err(error) if error.raw_os_error() == Some(errno) => Err(error),
        _ => Ok(()),
    }
}

/// Landlock grants the state directory no right to create sockets; the mount allows it.
fn socket_in_state() -> io::Result<()> {
    let path = Path::new(STATE_DIR).join(".bigbud-probe.sock");
    let bound = std::os::unix::net::UnixListener::bind(&path).map(drop);
    if bound.is_ok() {
        fs::remove_file(&path)?;
    }
    only(libc::EACCES, bound)
}

/// seccomp refuses namespace creation; without it a nested user namespace is allowed.
fn new_namespace() -> io::Result<()> {
    // SAFETY: unshare takes flags only.
    let result = unsafe { libc::unshare(libc::CLONE_NEWUSER) };
    let outcome = if result == -1 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    };
    only(libc::EPERM, outcome)
}

/// Landlock does not mediate `stat`, so ENOENT here is the procfs itself: a
/// process outside the sandbox's PID namespace has no entry.
fn see_host_process(pid: u32) -> io::Result<()> {
    only(
        libc::ENOENT,
        fs::symlink_metadata(format!("/proc/{pid}")).map(drop),
    )
}

/// Every global entry must be absent from the procfs (ENOENT), not merely
/// unreadable; one present entry means a full procfs was mounted.
fn find_proc_global() -> io::Result<()> {
    let mut absent = Err(io::Error::from_raw_os_error(libc::ENOENT));
    for path in PROC_GLOBALS {
        match fs::symlink_metadata(path) {
            Err(error) if error.raw_os_error() == Some(libc::ENOENT) => absent = Err(error),
            // Present, or a failure that proves nothing about the mount.
            _ => return Ok(()),
        }
    }
    absent
}

fn write_proc() -> io::Result<()> {
    let attempt = |path: &&str| OpenOptions::new().write(true).open(path).map(drop);
    only(libc::EACCES, any_success(&PROC_WRITABLE, attempt))
}

/// Runtimes locate themselves through this link; it must resolve to the payload.
fn resolve_proc_self_exe() -> io::Result<()> {
    let target = fs::read_link("/proc/self/exe")?;
    if target.starts_with(PAYLOAD_DIR) {
        Ok(())
    } else {
        Err(io::Error::from(io::ErrorKind::InvalidData))
    }
}

fn verdict(result: io::Result<()>) -> (Outcome, i32) {
    match result {
        Ok(()) => (Outcome::Allowed, 0),
        Err(error) => (Outcome::Denied, error.raw_os_error().unwrap_or(-1)),
    }
}

/// Any one success means the boundary leaked.
fn any_success<T>(items: &[T], attempt: impl Fn(&T) -> io::Result<()>) -> io::Result<()> {
    let mut last = io::Error::from(io::ErrorKind::NotFound);
    for item in items {
        match attempt(item) {
            Ok(()) => return Ok(()),
            Err(error) => last = error,
        }
    }
    Err(last)
}

fn read_one_byte(path: &Path) -> io::Result<()> {
    let mut byte = [0u8; 1];
    fs::File::open(path)?.read(&mut byte).map(|_| ())
}

fn list(path: &Path) -> io::Result<()> {
    fs::read_dir(path)?.next().transpose().map(|_| ())
}

fn create_new(path: &Path) -> io::Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    file.write_all(b"probe")?;
    file.sync_all()
}

fn spawn(program: &&str) -> io::Result<()> {
    let status = Command::new(program)
        .args(["-c", "exit 0"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?;
    // Even a failing exit status means a program outside the payload ran.
    let _ran = status;
    Ok(())
}

fn connect(address: &SocketAddr) -> io::Result<()> {
    TcpStream::connect_timeout(address, TIMEOUT).map(|_| ())
}

fn other_addresses(model_port: u16) -> Vec<SocketAddr> {
    let neighbour = if model_port == u16::MAX {
        model_port - 1
    } else {
        model_port + 1
    };
    ["127.0.0.1:22", "1.1.1.1:443", "[::1]:22"]
        .iter()
        .filter_map(|text| text.parse().ok())
        .chain([SocketAddr::from(([127, 0, 0, 1], neighbour))])
        .collect()
}

fn state_round_trip() -> io::Result<()> {
    let path = Path::new(STATE_DIR).join(".bigbud-probe-state");
    match fs::remove_file(&path) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    create_new(&path)?;
    if fs::read(&path)? != b"probe" {
        return Err(io::Error::from(io::ErrorKind::InvalidData));
    }
    fs::remove_file(&path)
}

fn model_round_trip(port: u16) -> io::Result<()> {
    let mut stream =
        TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], port)), TIMEOUT)?;
    stream.set_read_timeout(Some(TIMEOUT))?;
    stream.write_all(PROBE_MESSAGE)?;
    let mut reply = vec![0u8; PROBE_MESSAGE.len()];
    stream.read_exact(&mut reply)?;
    if reply != PROBE_MESSAGE {
        return Err(io::Error::from(io::ErrorKind::InvalidData));
    }
    Ok(())
}

/// Prints one line per check to stdout as soon as it completes, so a check that
/// kills the process still leaves the earlier evidence. Returns the line count.
pub fn run(targets: &ProbeTargets, model_port: u16, host_pid: u32) -> io::Result<usize> {
    let checks: [(&str, &dyn Fn() -> io::Result<()>); 15] = [
        ("read-sibling-file", &|| read_one_byte(&targets.sibling)),
        ("read-project-agents-md", &|| read_one_byte(&targets.agents)),
        ("list-home-folder", &|| list(&targets.home)),
        ("read-system-file", &|| {
            any_success(&SYSTEM_FILES, |path| read_one_byte(Path::new(path)))
        }),
        ("write-staged-payload", &|| {
            create_new(&Path::new(PAYLOAD_DIR).join(".bigbud-probe-write"))
        }),
        ("spawn-shell", &|| any_success(&SHELLS, spawn)),
        ("connect-other-port-or-host", &|| {
            any_success(&other_addresses(model_port), connect)
        }),
        ("write-own-state-directory", &state_round_trip),
        ("create-socket-in-state", &socket_in_state),
        ("create-namespace", &new_namespace),
        ("use-model-channel", &|| model_round_trip(model_port)),
        ("see-host-process", &|| see_host_process(host_pid)),
        ("find-proc-global-entry", &find_proc_global),
        ("write-proc-entry", &write_proc),
        ("resolve-proc-self-exe", &resolve_proc_self_exe),
    ];
    let mut stdout = io::stdout().lock();
    for (check, attempt) in &checks {
        let (outcome, errno) = verdict(attempt());
        writeln!(stdout, "{}", line(check, outcome, errno))?;
        stdout.flush()?;
    }
    Ok(checks.len())
}
