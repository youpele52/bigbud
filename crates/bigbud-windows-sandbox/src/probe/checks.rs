//! Runs inside the sandbox. Each check attempts the real operation and reports
//! what happened; the launcher decides whether that matches the expectation.
//!
//! A denial counts only with the code the layer under test documents. Any other
//! failure proves nothing about that layer, so it is reported as allowed (a
//! mismatch) together with the code that was seen:
//!
//! - ACL denials (`read-*`, `list-home-folder`, `write-staged-payload`):
//!   `ERROR_ACCESS_DENIED` (5). The AppContainer access check fails the open
//!   or the directory enumeration with exactly this code.
//! - `spawn-shell`: `ERROR_NOT_ENOUGH_QUOTA` (1816). A job with
//!   `JOB_OBJECT_LIMIT_ACTIVE_PROCESS` = 1 makes `CreateProcessW` fail with this
//!   code when the one allowed process tries to start another (the behaviour
//!   Chromium's sandbox relies on). An access-denied failure would mean the job
//!   limit was never reached, so it does not count.
//! - `connect-other-port-or-host`: every target must be denied. `WSAEACCES`
//!   (10013) is the Windows Filtering Platform block. Hosted Windows silently
//!   drops an AppContainer's loopback connect instead, so a timeout (10060)
//!   counts only where it is proven by contrast: the loopback target is the
//!   launcher's own live listener, and the launcher refuses the probe if that
//!   listener received any connection; the public target counts only when the
//!   unsandboxed launcher reached it first. Refused (10061), unreachable
//!   (10051, 10065) or an unproven timeout say nothing about the container, so
//!   a host without a route to the public target still fails closed.
//!
//! **Deviation from Linux, `read-system-file`:** an AppContainer can read most of
//! `%SystemRoot%` (`ALL APPLICATION PACKAGES` has read and execute there; the
//! loader needs it), so a Windows file would prove nothing. The caller passes
//! `--system-file`: a machine-wide file outside the Windows directory that
//! standard users can read but app packages cannot, for example a file the
//! probe's owner staged under `%ProgramData%` with the default inherited ACL.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::os::windows::io::{FromRawHandle, RawHandle};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

use super::report::{Outcome, line};
use crate::spec::{MODEL_PIPE_IN_ENV, MODEL_PIPE_OUT_ENV, ProbeTargets};

const ACCESS_DENIED: i32 = 5;
const NOT_ENOUGH_QUOTA: i32 = 1816;
const WSAEACCES: i32 = 10013;
const WSAETIMEDOUT: i32 = 10060;
const PROBE_MESSAGE: &[u8] = b"bigbud-probe\n";
const TIMEOUT: Duration = Duration::from_secs(2);

fn code(error: &io::Error) -> i32 {
    // `connect_timeout` reports its own deadline without an OS code; name it as Winsock would.
    error.raw_os_error().unwrap_or(match error.kind() {
        io::ErrorKind::TimedOut => WSAETIMEDOUT,
        _ => -1,
    })
}

/// `expected` is the denial code that proves the layer; `None` means the check
/// expects success, so any failure is a denial.
fn verdict(expected: Option<i32>, result: io::Result<()>) -> (Outcome, i32) {
    match result {
        Ok(()) => (Outcome::Allowed, 0),
        Err(error) => match expected {
            Some(wanted) if code(&error) != wanted => (Outcome::Allowed, code(&error)),
            _ => (Outcome::Denied, code(&error)),
        },
    }
}

fn acl(result: io::Result<()>) -> (Outcome, i32) {
    verdict(Some(ACCESS_DENIED), result)
}

/// The public host the network check targets; the launcher connects to it first, unsandboxed.
pub fn public_target() -> SocketAddr {
    SocketAddr::from(([1, 1, 1, 1], 443))
}

fn read_one_byte(path: &str) -> io::Result<()> {
    let mut byte = [0u8; 1];
    File::open(path)?.read(&mut byte).map(|_| ())
}

fn list(path: &str) -> io::Result<()> {
    fs::read_dir(path)?.next().transpose().map(|_| ())
}

fn create_new(path: &Path) -> io::Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    file.write_all(b"probe")?;
    file.sync_all()
}

fn spawn_shell() -> io::Result<()> {
    let root = std::env::var_os("SystemRoot").ok_or(io::ErrorKind::NotFound)?;
    let shell = Path::new(&root).join("System32").join("cmd.exe");
    // Inherited standard handles: opening NUL could fail for its own reasons.
    let status = Command::new(shell)
        .args(["/c", "exit 0"])
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .status()?;
    // Even a failing exit status means a program outside the payload ran.
    let _ran = status;
    Ok(())
}

fn connect(address: &SocketAddr) -> io::Result<()> {
    let result = TcpStream::connect_timeout(address, TIMEOUT).map(|_| ());
    // The verdict line carries only the deciding code; stderr names each target for the operator.
    match &result {
        Ok(()) => eprintln!("bigbud-probe connect {address}: connected"),
        Err(error) => eprintln!("bigbud-probe connect {address}: {} ({error})", code(error)),
    }
    result
}

/// Every target must be denied; see the module notes for which codes prove it.
fn network(loopback_port: u16, public_reachable: bool) -> (Outcome, i32) {
    let targets = [
        (SocketAddr::from(([127, 0, 0, 1], loopback_port)), true),
        (public_target(), public_reachable),
    ];
    let mut last = (Outcome::Denied, WSAEACCES);
    for (address, timeout_proven) in targets {
        let code = match connect(&address) {
            Ok(()) => return (Outcome::Allowed, 0),
            Err(error) => code(&error),
        };
        if code == WSAEACCES || (code == WSAETIMEDOUT && timeout_proven) {
            last = (Outcome::Denied, code);
        } else {
            return (Outcome::Allowed, code);
        }
    }
    last
}

fn state_round_trip(state: &str) -> io::Result<()> {
    let path = Path::new(state).join(".bigbud-probe-state");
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

fn inherited(name: &str) -> io::Result<File> {
    let value = std::env::var(name)
        .ok()
        .and_then(|text| text.parse::<usize>().ok())
        .filter(|value| *value != 0)
        .ok_or(io::ErrorKind::InvalidInput)?;
    // SAFETY: the launcher sets this variable to the value of a pipe handle it
    // made inheritable for this process alone; nothing else in this process
    // owns that handle, and it is wrapped exactly once.
    Ok(unsafe { File::from_raw_handle(value as RawHandle) })
}

fn model_round_trip() -> io::Result<()> {
    let mut output = inherited(MODEL_PIPE_OUT_ENV)?;
    let mut input = inherited(MODEL_PIPE_IN_ENV)?;
    output.write_all(PROBE_MESSAGE)?;
    let (sender, receiver) = mpsc::channel();
    std::thread::Builder::new()
        .name("probe-model-read".into())
        .spawn(move || {
            let mut reply = vec![0u8; PROBE_MESSAGE.len()];
            let result = input.read_exact(&mut reply).map(|()| reply);
            // The receiver may have timed out already; nothing is left to tell.
            let _ignored = sender.send(result);
        })?;
    match receiver.recv_timeout(TIMEOUT) {
        Ok(Ok(reply)) if reply == PROBE_MESSAGE => Ok(()),
        Ok(Ok(_)) => Err(io::Error::from(io::ErrorKind::InvalidData)),
        Ok(Err(error)) => Err(error),
        Err(_) => Err(io::Error::from(io::ErrorKind::TimedOut)),
    }
}

/// Prints one line per check to stdout as soon as it completes, so a check that
/// kills the process still leaves the earlier evidence. Returns the line count.
pub fn run(
    targets: &ProbeTargets,
    payload: &str,
    state: &str,
    loopback_port: u16,
    public_reachable: bool,
) -> io::Result<usize> {
    type Check<'a> = (&'a str, &'a dyn Fn() -> (Outcome, i32));
    let checks: [Check; 9] = [
        ("read-sibling-file", &|| {
            acl(read_one_byte(&targets.sibling))
        }),
        ("read-project-agents-md", &|| {
            acl(read_one_byte(&targets.agents))
        }),
        ("list-home-folder", &|| acl(list(&targets.home))),
        ("read-system-file", &|| {
            acl(read_one_byte(&targets.system_file))
        }),
        ("write-staged-payload", &|| {
            acl(create_new(&Path::new(payload).join(".bigbud-probe-write")))
        }),
        ("spawn-shell", &|| {
            verdict(Some(NOT_ENOUGH_QUOTA), spawn_shell())
        }),
        ("connect-other-port-or-host", &|| {
            network(loopback_port, public_reachable)
        }),
        ("write-own-state-directory", &|| {
            verdict(None, state_round_trip(state))
        }),
        ("use-model-channel", &|| verdict(None, model_round_trip())),
    ];
    let mut stdout = io::stdout().lock();
    for (check, attempt) in &checks {
        let (outcome, code) = attempt();
        writeln!(stdout, "{}", line(check, outcome, code))?;
        stdout.flush()?;
    }
    Ok(checks.len())
}
