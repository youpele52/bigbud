//! Process layout:
//!
//! launcher ──fork──▶ holder (new user, mount, net, ipc, uts namespaces; runs
//!                    the model forwarder threads) ──clone(NEWPID)──▶ agent (pid 1
//!                    of a new pid namespace; own mount namespace; new root,
//!                    limits, no_new_privs, Landlock, seccomp, then exec).
//!
//! The holder never unshares the pid namespace itself: a process whose children
//! go to another pid namespace cannot create threads, and the forwarder needs them.
//!
//! Killing the launcher kills the holder (parent-death signal), which kills the
//! agent, and the end of pid 1 ends every process in its namespace.

use std::fs::{self, DirBuilder};
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::fs::DirBuilderExt;
use std::path::Path;

use super::sys::{check_int, cstring, errno, exit_child, write_file};
use super::{landlock, lifecycle, mounts, network, privileges, seccomp};
use crate::error::SandboxError;
use crate::spec::{DEVICES, PAYLOAD_DIR, STATE_DIR, SandboxSpec};

const NAMESPACES: libc::c_int = libc::CLONE_NEWUSER
    | libc::CLONE_NEWNS
    | libc::CLONE_NEWNET
    | libc::CLONE_NEWIPC
    | libc::CLONE_NEWUTS;
const SETUP_FAILED: i32 = 125;

fn host_layout(spec: &SandboxSpec) -> Result<(), SandboxError> {
    let io = |stage| {
        move |error: std::io::Error| SandboxError::Setup {
            stage,
            errno: error.raw_os_error().unwrap_or(-1),
        }
    };
    if !fs::metadata(&spec.payload).map_err(io("payload"))?.is_dir() {
        return Err(SandboxError::Setup {
            stage: "payload",
            errno: libc::ENOTDIR,
        });
    }
    let relative = spec
        .program
        .strip_prefix(PAYLOAD_DIR)
        .map_err(|_| SandboxError::Setup {
            stage: "program",
            errno: libc::EINVAL,
        })?;
    if !fs::metadata(spec.payload.join(relative))
        .map_err(io("program"))?
        .is_file()
    {
        return Err(SandboxError::Setup {
            stage: "program",
            errno: libc::EINVAL,
        });
    }
    if let Some(socket) = &spec.model_socket {
        fs::metadata(socket).map_err(io("model-socket"))?;
    }
    let mut builder = DirBuilder::new();
    builder.recursive(true).mode(0o700);
    let data = mounts::state_data(spec);
    for dir in [
        mounts::state_root(spec),
        data.join("home"),
        data.join("tmp"),
    ] {
        builder.create(&dir).map_err(io("state"))?;
    }
    Ok(())
}

/// Runs the program in the sandbox and returns its exit code (128 + signal if
/// it was killed). `stdout` replaces the program's standard output when given.
pub fn run(spec: &SandboxSpec, stdout: Option<RawFd>) -> Result<i32, SandboxError> {
    // SAFETY: getuid has no failure mode.
    if unsafe { libc::getuid() } == 0 {
        // Root inside the namespace could keep inheritable capabilities.
        return Err(SandboxError::Setup {
            stage: "refuse-root",
            errno: libc::EPERM,
        });
    }
    host_layout(spec)?;
    let mut fds = [0 as RawFd; 2];
    // SAFETY: `fds` is a valid two-element array for pipe2 to fill.
    check_int(
        unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC) },
        "setup-pipe",
    )?;
    // SAFETY: pipe2 succeeded, so both descriptors are new and owned here.
    let (reader, writer) = unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) };
    lifecycle::install_cancel();
    // SAFETY: the launcher is single-threaded here; the child only calls
    // functions that are safe after fork in a single-threaded process.
    let launcher = unsafe { libc::getpid() };
    let holder = check_int(unsafe { libc::fork() }, "fork-holder")?;
    if holder == 0 {
        drop(reader);
        let failure = holder_main(spec, stdout, &writer, launcher);
        report(&writer, &failure);
        exit_child(SETUP_FAILED);
    }
    lifecycle::set_holder(holder);
    drop(writer);
    let mut message = String::new();
    let read = std::fs::File::from(reader).read_to_string(&mut message);
    let status = lifecycle::wait(holder)?;
    lifecycle::clear_holder();
    if read.is_err() || !message.is_empty() {
        let (reason, detail) = message
            .trim()
            .split_once(' ')
            .unwrap_or(("setup-failed", "unreadable setup report"));
        return Err(SandboxError::Reported {
            reason: SandboxError::known_reason(reason),
            detail: detail.to_owned(),
        });
    }
    Ok(status)
}

fn report(writer: &OwnedFd, error: &SandboxError) {
    let line = format!("{} {error}\n", error.reason());
    // SAFETY: `writer` is an open descriptor owned by this process; the File is
    // forgotten so the descriptor is not closed twice.
    let mut file =
        std::mem::ManuallyDrop::new(unsafe { std::fs::File::from_raw_fd(writer.as_raw_fd()) });
    // Nothing more can be done if the launcher already went away.
    let _ignored = file.write_all(line.as_bytes());
}

/// Returns only on failure; on success it exits with the agent's status.
fn holder_main(
    spec: &SandboxSpec,
    stdout: Option<RawFd>,
    writer: &OwnedFd,
    launcher: libc::pid_t,
) -> SandboxError {
    type Started = (libc::pid_t, Option<std::net::TcpListener>, OwnedFd);
    let result = (|| -> Result<Started, SandboxError> {
        lifecycle::die_with_parent(launcher)?;
        // SAFETY: getuid/getgid have no failure mode.
        let (uid, gid) = unsafe { (libc::getuid(), libc::getgid()) };
        // SAFETY: unshare takes flags only.
        if unsafe { libc::unshare(NAMESPACES) } == -1 {
            return Err(SandboxError::UsernsRestricted(errno()));
        }
        let restricted = |error: SandboxError| match error {
            SandboxError::Setup { errno, .. } => SandboxError::UsernsRestricted(errno),
            other => other,
        };
        write_file("/proc/self/setgroups", "deny", "setgroups").map_err(restricted)?;
        write_file("/proc/self/uid_map", &format!("{uid} {uid} 1"), "uid-map")
            .map_err(restricted)?;
        write_file("/proc/self/gid_map", &format!("{gid} {gid} 1"), "gid-map")
            .map_err(restricted)?;
        // Ubuntu's AppArmor restriction lets unshare succeed and removes the
        // capabilities afterwards; the first privileged step is where it shows.
        network::loopback_up().map_err(denied_means_restricted)?;
        let listener = spec
            .model_port
            .filter(|_| spec.model_socket.is_some())
            .map(network::listen)
            .transpose()?;
        // SAFETY: a fork-like clone (no shared memory, NULL stack means the child
        // continues on a copy of this stack) from the still single-threaded holder.
        // The child is pid 1 of a new pid namespace.
        let alive = lifecycle::alive_pipe()?;
        let flags = libc::c_long::from(libc::CLONE_NEWPID | libc::SIGCHLD);
        let agent = super::sys::check(
            unsafe { libc::syscall(libc::SYS_clone, flags, 0usize, 0usize, 0usize, 0usize) },
            "clone-agent",
        )?;
        let agent = libc::pid_t::try_from(agent).map_err(|_| SandboxError::Setup {
            stage: "clone-agent",
            errno: libc::EINVAL,
        })?;
        if agent == 0 {
            drop(listener);
            let failure = agent_main(spec, stdout, alive);
            report(writer, &failure);
            exit_child(SETUP_FAILED);
        }
        // The holder keeps only the write end, for as long as it lives.
        drop(alive.read);
        Ok((agent, listener, alive.write))
    })();
    let (agent, listener, _alive_until_exit) = match result {
        Ok(value) => value,
        Err(error) => return error,
    };
    // SAFETY: closes this process's copy of the setup pipe so the launcher sees
    // EOF once the agent has exec'd. The OwnedFd is never used again here.
    unsafe { libc::close(writer.as_raw_fd()) };
    if let (Some(listener), Some(socket)) = (listener, spec.model_socket.clone()) {
        // The thread ends with this process; the agent's exit ends the process.
        let spawned = std::thread::Builder::new()
            .name("model-accept".into())
            .spawn(move || network::forward(listener, socket));
        if spawned.is_err() {
            // SAFETY: integer-only kill of our own child.
            unsafe { libc::kill(agent, libc::SIGKILL) };
        }
    }
    // The setup pipe is closed, so a failure here can only be an exit status.
    match lifecycle::wait(agent) {
        Ok(code) => exit_child(code),
        Err(_) => exit_child(SETUP_FAILED),
    }
}

/// A permission error while setting up namespaces means the host withheld the
/// namespace's capabilities: a restricted host, not a launcher fault.
fn denied_means_restricted(error: SandboxError) -> SandboxError {
    match error {
        SandboxError::Setup { errno, .. } if errno == libc::EPERM || errno == libc::EACCES => {
            SandboxError::UsernsRestricted(errno)
        }
        other => other,
    }
}

fn rules(spec: &SandboxSpec) -> Vec<(std::path::PathBuf, u64)> {
    let mut rules = vec![
        (PAYLOAD_DIR.into(), landlock::READ_EXECUTE),
        (STATE_DIR.into(), landlock::STATE_ACCESS),
    ];
    rules.extend(
        DEVICES
            .iter()
            .map(|device| (Path::new(device).to_path_buf(), landlock::DEVICE_ACCESS)),
    );
    rules.extend(
        spec.read_only
            .iter()
            .map(|bind| (bind.inside.clone(), landlock::READ_EXECUTE)),
    );
    rules
}

fn agent_main(spec: &SandboxSpec, stdout: Option<RawFd>, alive: lifecycle::Alive) -> SandboxError {
    let result = (|| -> Result<std::convert::Infallible, SandboxError> {
        lifecycle::agent_die_with_holder(alive)?;
        // SAFETY: unshare takes flags only. A private mount namespace keeps the
        // holder's view of the host (and the model socket path) intact.
        check_int(
            unsafe { libc::unshare(libc::CLONE_NEWNS) },
            "agent-mount-namespace",
        )?;
        mounts::enter_new_root(spec).map_err(denied_means_restricted)?;
        if let Some(fd) = stdout {
            // SAFETY: duplicates an inherited descriptor onto standard output.
            check_int(unsafe { libc::dup2(fd, libc::STDOUT_FILENO) }, "stdout")?;
        }
        // SAFETY: marks every descriptor above stderr close-on-exec; takes integers only.
        let closed = unsafe {
            libc::syscall(
                libc::SYS_close_range,
                3u32,
                u32::MAX,
                libc::CLOSE_RANGE_CLOEXEC,
            )
        };
        super::sys::check(closed, "close-descriptors")?;
        privileges::apply_limits(&spec.limits)?;
        privileges::drop_privileges()?;
        let rules = rules(spec);
        let rules: Vec<_> = rules
            .iter()
            .map(|(path, access)| landlock::Rule {
                path,
                access: *access,
            })
            .collect();
        landlock::restrict(&rules, spec.model_port)?;
        seccomp::install()?;
        exec(spec)
    })();
    match result {
        Ok(never) => match never {},
        Err(error) => error,
    }
}

fn exec(spec: &SandboxSpec) -> Result<std::convert::Infallible, SandboxError> {
    use std::os::unix::ffi::OsStrExt;
    let program = cstring(&spec.program, "exec")?;
    let mut argv = vec![program.clone()];
    for arg in &spec.args {
        argv.push(
            std::ffi::CString::new(arg.as_bytes()).map_err(|_| SandboxError::Setup {
                stage: "exec",
                errno: libc::EINVAL,
            })?,
        );
    }
    let env = privileges::environment(spec)?;
    let mut argv_ptrs: Vec<*const libc::c_char> = argv.iter().map(|arg| arg.as_ptr()).collect();
    argv_ptrs.push(std::ptr::null());
    let mut env_ptrs: Vec<*const libc::c_char> = env.iter().map(|pair| pair.as_ptr()).collect();
    env_ptrs.push(std::ptr::null());
    std::env::set_current_dir(STATE_DIR).map_err(|error| SandboxError::Setup {
        stage: "exec",
        errno: error.raw_os_error().unwrap_or(-1),
    })?;
    // SAFETY: all strings are NUL-terminated and both arrays are NULL-terminated;
    // they outlive the call, which only returns on failure.
    unsafe { libc::execve(program.as_ptr(), argv_ptrs.as_ptr(), env_ptrs.as_ptr()) };
    Err(SandboxError::Setup {
        stage: "exec",
        errno: errno(),
    })
}
