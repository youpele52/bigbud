//! Standalone, test-only Linux arm64 binary. No agent, provider SDK, shell, or
//! filesystem broker. The fixed protocol becomes available only after lockdown.
#[cfg(not(all(target_os = "linux", target_arch = "aarch64", target_env = "musl")))]
compile_error!("This fixture uses Linux arm64 syscall numbers and a static musl binary");

use std::ffi::{c_char, c_int, c_ulong};
use std::io::{self, Read, Write};
use std::os::unix::fs::MetadataExt;

#[repr(C)]
struct Instruction {
    code: u16,
    yes: u8,
    no: u8,
    value: u32,
}
#[repr(C)]
struct Program {
    count: u16,
    instructions: *const Instruction,
}

unsafe extern "C" {
    fn prctl(option: c_int, ...) -> c_int;
    fn getuid() -> u32;
    fn getgid() -> u32;
    fn socket(domain: c_int, kind: c_int, protocol: c_int) -> c_int;
    fn fork() -> c_int;
    fn execve(file: *const c_char, args: *const *const c_char, env: *const *const c_char) -> c_int;
    fn _exit(status: c_int) -> !;
}

// Classic BPF over struct seccomp_data. No open, re-exec, fork, mmap, ioctl,
// socket or additional FD channel. The outer container policy is independent.
fn lockdown() -> bool {
    const ARCH_AARCH64: u32 = 0xc00000b7;
    const KILL: u32 = 0x80000000;
    const DENY: u32 = 0x00050001; // SECCOMP_RET_ERRNO | EPERM
    const ALLOW: u32 = 0x7fff0000;
    let load = |value| Instruction {
        code: 0x20,
        yes: 0,
        no: 0,
        value,
    };
    let eq = |value, yes, no| Instruction {
        code: 0x15,
        yes,
        no,
        value,
    };
    let ret = |value| Instruction {
        code: 0x06,
        yes: 0,
        no: 0,
        value,
    };
    let filter = [
        load(4),
        eq(ARCH_AARCH64, 1, 0),
        ret(KILL),
        load(0),
        // read(0, ...); args[0] starts at offset 16 on little-endian arm64.
        eq(63, 0, 4),
        load(16),
        eq(0, 0, 1),
        ret(ALLOW),
        ret(DENY),
        // write(1, ...)
        eq(64, 0, 4),
        load(16),
        eq(1, 0, 1),
        ret(ALLOW),
        ret(DENY),
        // exit and exit_group only
        eq(93, 0, 1),
        ret(ALLOW),
        eq(94, 0, 1),
        ret(ALLOW),
        ret(DENY),
    ];
    let program = Program {
        count: filter.len() as u16,
        instructions: filter.as_ptr(),
    };
    const PR_GET_NO_NEW_PRIVS: c_int = 39;
    const PR_GET_SECCOMP: c_int = 21;
    const PR_SET_SECCOMP: c_int = 22;
    const FILTER: c_ulong = 2;
    let zero: c_ulong = 0;
    // SAFETY: GET operations use no pointers. The filter and its header outlive
    // PR_SET_SECCOMP, which copies the program into the calling thread's kernel state.
    unsafe {
        getuid() == 65534
            && getgid() == 65534
            && prctl(PR_GET_NO_NEW_PRIVS, zero, zero, zero, zero) == 1
            && prctl(PR_GET_SECCOMP, zero, zero, zero, zero) == FILTER as c_int
            && prctl(
                PR_SET_SECCOMP,
                FILTER,
                std::ptr::from_ref(&program),
                zero,
                zero,
            ) == 0
    }
}

fn denied(result: c_int) -> bool {
    result == -1 && io::Error::last_os_error().raw_os_error() == Some(1)
}

fn confinement_probes() -> bool {
    // The sentinel is deliberately readable by this UID in the image. ENOENT
    // or an ordinary read-only mount failure is not proof of syscall denial.
    if !std::fs::File::open("/sentinel").is_err_and(|e| e.raw_os_error() == Some(1))
        || !std::fs::File::create("/state/output").is_err_and(|e| e.raw_os_error() == Some(1))
    {
        return false;
    }
    let args = [c"/provider".as_ptr(), c"refuse".as_ptr(), std::ptr::null()];
    let env = [std::ptr::null()];
    // SAFETY: socket creation has no pointer arguments and never connects. A
    // child, if unexpectedly created, can only exit. execve points to constant,
    // terminated strings and pointer arrays and can only re-enter the refusal path.
    unsafe {
        if !denied(socket(2, 1, 0)) || !denied(socket(1, 1, 0)) {
            return false;
        }
        let pid = fork();
        if pid == 0 {
            _exit(99);
        }
        denied(pid) && denied(execve(c"/provider".as_ptr(), args.as_ptr(), env.as_ptr()))
    }
}

fn private_env() -> bool {
    let expected = [
        ("HOME", "/state"),
        ("TMPDIR", "/state"),
        ("PATH", "/absent"),
        ("HOSTNAME", "private-fixture"),
        ("LANG", "C"),
    ];
    std::env::args_os().count() == 1
        && std::env::vars_os().count() == expected.len()
        && expected
            .iter()
            .all(|(name, value)| std::env::var(name).as_deref() == Ok(*value))
        && std::env::current_dir().is_ok_and(|dir| dir == std::path::Path::new("/state"))
        && std::fs::symlink_metadata("/state").is_ok_and(|meta| {
            meta.is_dir()
                && meta.uid() == 65534
                && meta.gid() == 65534
                && meta.mode() & 0o7777 == 0o700
        })
}

// Private protocol v1: version, type, 16-byte challenge, one byte of data.
// One fixed synthetic inference: ask for the successor of a single byte.
fn run() -> io::Result<()> {
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    if !private_env() || !lockdown() || !confinement_probes() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let mut frame = [0u8; 19];
    frame[0] = 1;
    frame[1] = 1; // ready
    output.write_all(&frame)?;
    output.flush()?;
    input.read_exact(&mut frame)?;
    if frame[0] != 1 || frame[1] != 2 || frame[2..18] == [0; 16] {
        return Err(io::ErrorKind::InvalidData.into());
    }
    frame[1] = 3; // model request
    output.write_all(&frame)?;
    output.flush()?;
    let mut reply = [0u8; 19];
    input.read_exact(&mut reply)?;
    if reply[0] != 1
        || reply[1] != 4
        || reply[2..18] != frame[2..18]
        || input.read(&mut [0u8; 1])? != 0
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    reply[1] = 5; // final result, not a second model or tool request
    output.write_all(&reply)?;
    output.flush()
}

fn main() {
    let code = if run().is_ok() { 0 } else { 77 };
    // SAFETY: no pending asynchronous work or retained state. Do not run any
    // global teardown hooks after applying the minimal syscall allowlist.
    unsafe { _exit(code) }
}
