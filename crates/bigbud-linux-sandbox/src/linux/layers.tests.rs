//! Each layer on its own, in a forked child so the restriction never reaches
//! the test harness. Run single-threaded: `-- --test-threads=1`.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::indexing_slicing)]

use std::fs;
use std::net::TcpListener;
use std::path::PathBuf;

use super::{landlock, seccomp};

/// Runs `body` in a forked child and returns its exit code; the body returns a
/// bitmask of failed expectations (0 = all held).
fn in_child(body: impl FnOnce() -> i32) -> i32 {
    // SAFETY: tests run single-threaded; the child only runs `body` and exits.
    let pid = unsafe { libc::fork() };
    assert!(pid >= 0, "fork failed");
    if pid == 0 {
        let code = body();
        super::sys::exit_child(code);
    }
    let mut status = 0;
    // SAFETY: waiting for our own child with a valid out-parameter.
    unsafe { libc::waitpid(pid, &raw mut status, 0) };
    assert!(libc::WIFEXITED(status), "child was killed: {status}");
    libc::WEXITSTATUS(status)
}

fn no_new_privs() {
    // SAFETY: integer-only prctl.
    assert_eq!(
        unsafe { libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) },
        0
    );
}

fn errno_of(result: libc::c_long) -> i32 {
    if result == -1 { super::sys::errno() } else { 0 }
}

#[test]
fn seccomp_refuses_namespaces_mounts_tracing_and_clone3() {
    let failed = in_child(|| {
        no_new_privs();
        if seccomp::install().is_err() {
            return 64;
        }
        let mut failed = 0;
        // SAFETY: each call passes only integers or NULL pointers.
        unsafe {
            if errno_of(libc::c_long::from(libc::unshare(libc::CLONE_NEWUSER))) != libc::EPERM {
                failed |= 1;
            }
            let none = std::ptr::null::<libc::c_char>();
            if errno_of(libc::c_long::from(libc::mount(
                none,
                c"/".as_ptr(),
                none,
                libc::MS_REMOUNT,
                std::ptr::null(),
            ))) != libc::EPERM
            {
                failed |= 2;
            }
            if errno_of(libc::syscall(libc::SYS_ptrace, 0, 1, 0, 0)) != libc::EPERM {
                failed |= 4;
            }
            if errno_of(libc::syscall(libc::SYS_clone3, 0usize, 0usize)) != libc::ENOSYS {
                failed |= 8;
            }
            let flags = libc::c_long::from(libc::CLONE_NEWNET | libc::SIGCHLD);
            if errno_of(libc::syscall(
                libc::SYS_clone,
                flags,
                0usize,
                0usize,
                0usize,
                0usize,
            )) != libc::EPERM
            {
                failed |= 16;
            }
            if libc::getpid() <= 0 {
                failed |= 32;
            }
        }
        failed
    });
    assert_eq!(failed, 0, "failed expectation bits: {failed:#b}");
}

#[test]
fn seccomp_still_allows_an_ordinary_child_process() {
    let failed = in_child(|| {
        no_new_privs();
        if seccomp::install().is_err() {
            return 64;
        }
        // SAFETY: plain fork from a single-threaded child; the grandchild exits at once.
        let pid = unsafe { libc::fork() };
        if pid == 0 {
            super::sys::exit_child(7);
        }
        let mut status = 0;
        // SAFETY: valid out-parameter for our own child.
        unsafe { libc::waitpid(pid, &raw mut status, 0) };
        i32::from(!(libc::WIFEXITED(status) && libc::WEXITSTATUS(status) == 7))
    });
    assert_eq!(failed, 0);
}

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("bigbud-sandbox-{name}-{}", std::process::id()));
    let _stale = fs::remove_dir_all(&dir);
    fs::create_dir_all(dir.join("allowed")).unwrap();
    fs::create_dir_all(dir.join("denied")).unwrap();
    fs::write(dir.join("allowed/file"), b"ok").unwrap();
    fs::write(dir.join("denied/file"), b"secret").unwrap();
    dir
}

#[test]
fn landlock_abi_meets_the_minimum() {
    assert!(
        landlock::abi() >= landlock::MINIMUM_ABI,
        "ABI {}",
        landlock::abi()
    );
}

#[test]
fn landlock_confines_reads_and_writes_to_granted_paths() {
    let dir = scratch("fs");
    let allowed = dir.join("allowed");
    let failed = in_child(|| {
        no_new_privs();
        let rules = [landlock::Rule {
            path: &allowed,
            access: landlock::READ_FILE | landlock::READ_DIR,
        }];
        if landlock::restrict(&rules, None).is_err() {
            return 64;
        }
        let mut failed = 0;
        if fs::read(dir.join("allowed/file")).ok().as_deref() != Some(b"ok".as_slice()) {
            failed |= 1;
        }
        if fs::read(dir.join("denied/file"))
            .map_err(|e| e.raw_os_error())
            .err()
            != Some(Some(libc::EACCES))
        {
            failed |= 2;
        }
        if fs::write(dir.join("allowed/new"), b"x")
            .map_err(|e| e.raw_os_error())
            .err()
            != Some(Some(libc::EACCES))
        {
            failed |= 4;
        }
        if fs::read("/etc/passwd").map_err(|e| e.raw_os_error()).err() != Some(Some(libc::EACCES)) {
            failed |= 8;
        }
        failed
    });
    fs::remove_dir_all(&dir).unwrap();
    assert_eq!(failed, 0, "failed expectation bits: {failed:#b}");
}

#[test]
fn landlock_allows_tcp_connect_only_to_the_model_port() {
    let model = TcpListener::bind("127.0.0.1:0").unwrap();
    let other = TcpListener::bind("127.0.0.1:0").unwrap();
    let (model_port, other_port) = (
        model.local_addr().unwrap().port(),
        other.local_addr().unwrap().port(),
    );
    let failed = in_child(|| {
        no_new_privs();
        if landlock::restrict(&[], Some(model_port)).is_err() {
            return 64;
        }
        let mut failed = 0;
        if std::net::TcpStream::connect(("127.0.0.1", model_port)).is_err() {
            failed |= 1;
        }
        let refused = std::net::TcpStream::connect(("127.0.0.1", other_port))
            .map_err(|e| e.raw_os_error())
            .err();
        if refused != Some(Some(libc::EACCES)) {
            failed |= 2;
        }
        failed
    });
    assert_eq!(failed, 0, "failed expectation bits: {failed:#b}");
}
