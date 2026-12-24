//! Landlock: the filesystem, TCP and scope allowlist applied after the new root
//! is in place. Requires ABI 3 (truncate and refer); older kernels are refused.

use std::os::fd::{AsRawFd, OwnedFd};
use std::path::Path;

use super::sys::{check, cstring};
use crate::error::SandboxError;

const CREATE_RULESET_VERSION: u32 = 1;
const RULE_PATH_BENEATH: libc::c_int = 1;
const RULE_NET_PORT: libc::c_int = 2;
pub const MINIMUM_ABI: i64 = 3;

pub const EXECUTE: u64 = 1 << 0;
pub const WRITE_FILE: u64 = 1 << 1;
pub const READ_FILE: u64 = 1 << 2;
pub const READ_DIR: u64 = 1 << 3;
const REMOVE_DIR: u64 = 1 << 4;
const REMOVE_FILE: u64 = 1 << 5;
const MAKE_CHAR: u64 = 1 << 6;
const MAKE_DIR: u64 = 1 << 7;
const MAKE_REG: u64 = 1 << 8;
const MAKE_SOCK: u64 = 1 << 9;
const MAKE_FIFO: u64 = 1 << 10;
const MAKE_BLOCK: u64 = 1 << 11;
const MAKE_SYM: u64 = 1 << 12;
const REFER: u64 = 1 << 13;
const TRUNCATE: u64 = 1 << 14;
const IOCTL_DEV: u64 = 1 << 15;
const NET_BIND_TCP: u64 = 1 << 0;
const NET_CONNECT_TCP: u64 = 1 << 1;
const SCOPE_ABSTRACT_UNIX: u64 = 1 << 0;
const SCOPE_SIGNAL: u64 = 1 << 1;

/// Everything a process may do inside its own state directory. No execution,
/// no device nodes, no sockets in the filesystem.
pub const STATE_ACCESS: u64 = WRITE_FILE
    | READ_FILE
    | READ_DIR
    | REMOVE_DIR
    | REMOVE_FILE
    | MAKE_DIR
    | MAKE_REG
    | MAKE_FIFO
    | MAKE_SYM
    | REFER
    | TRUNCATE;
pub const READ_EXECUTE: u64 = EXECUTE | READ_FILE | READ_DIR;
pub const DEVICE_ACCESS: u64 = READ_FILE | WRITE_FILE;
const FILE_ONLY: u64 = EXECUTE | WRITE_FILE | READ_FILE | TRUNCATE | IOCTL_DEV;

#[repr(C)]
struct RulesetAttr {
    handled_access_fs: u64,
    handled_access_net: u64,
    scoped: u64,
}

#[repr(C, packed)]
struct PathBeneathAttr {
    allowed_access: u64,
    parent_fd: i32,
}

#[repr(C)]
struct NetPortAttr {
    allowed_access: u64,
    port: u64,
}

/// The running kernel's Landlock ABI, or a negative errno-style value.
pub fn abi() -> i64 {
    // SAFETY: a NULL attribute with size 0 and the VERSION flag is the documented
    // ABI query; the kernel reads no memory.
    unsafe {
        libc::syscall(
            libc::SYS_landlock_create_ruleset,
            std::ptr::null::<RulesetAttr>(),
            0usize,
            CREATE_RULESET_VERSION,
        )
    }
}

fn handled_fs(abi: i64) -> u64 {
    let base = EXECUTE
        | WRITE_FILE
        | READ_FILE
        | READ_DIR
        | REMOVE_DIR
        | REMOVE_FILE
        | MAKE_CHAR
        | MAKE_DIR
        | MAKE_REG
        | MAKE_SOCK
        | MAKE_FIFO
        | MAKE_BLOCK
        | MAKE_SYM
        | REFER
        | TRUNCATE;
    if abi >= 5 { base | IOCTL_DEV } else { base }
}

pub struct Rule<'a> {
    pub path: &'a Path,
    pub access: u64,
}

/// Applies the ruleset to this thread and its future children. Irreversible.
pub fn restrict(rules: &[Rule<'_>], model_port: Option<u16>) -> Result<i64, SandboxError> {
    let abi = abi();
    if abi < MINIMUM_ABI {
        return Err(SandboxError::LandlockUnsupported(abi));
    }
    let handled = handled_fs(abi);
    let attr = RulesetAttr {
        handled_access_fs: handled,
        handled_access_net: if abi >= 4 {
            NET_BIND_TCP | NET_CONNECT_TCP
        } else {
            0
        },
        scoped: if abi >= 6 {
            SCOPE_ABSTRACT_UNIX | SCOPE_SIGNAL
        } else {
            0
        },
    };
    // SAFETY: `attr` is a valid, initialized ruleset attribute and the size passed
    // is its exact size; fields the kernel does not know are zero.
    let fd = unsafe {
        libc::syscall(
            libc::SYS_landlock_create_ruleset,
            &raw const attr,
            size_of::<RulesetAttr>(),
            0u32,
        )
    };
    let fd = check(fd, "landlock-create")?;
    // SAFETY: on success the syscall returned a new file descriptor we now own.
    let ruleset = unsafe { <OwnedFd as std::os::fd::FromRawFd>::from_raw_fd(fd as i32) };
    for rule in rules {
        add_path_rule(&ruleset, rule, handled)?;
    }
    if let (Some(port), true) = (model_port, abi >= 4) {
        let net = NetPortAttr {
            allowed_access: NET_CONNECT_TCP,
            port: u64::from(port),
        };
        // SAFETY: `net` is a valid net-port attribute for RULE_NET_PORT.
        let added = unsafe {
            libc::syscall(
                libc::SYS_landlock_add_rule,
                ruleset.as_raw_fd(),
                RULE_NET_PORT,
                &raw const net,
                0u32,
            )
        };
        check(added, "landlock-net-rule")?;
    }
    // SAFETY: restricts only the calling thread; the ruleset fd is valid.
    let restricted =
        unsafe { libc::syscall(libc::SYS_landlock_restrict_self, ruleset.as_raw_fd(), 0u32) };
    check(restricted, "landlock-restrict")?;
    Ok(abi)
}

fn add_path_rule(ruleset: &OwnedFd, rule: &Rule<'_>, handled: u64) -> Result<(), SandboxError> {
    let path = cstring(rule.path, "landlock-path")?;
    // SAFETY: `path` is NUL-terminated; O_PATH opens without reading contents.
    let fd = unsafe { libc::open(path.as_ptr(), libc::O_PATH | libc::O_CLOEXEC) };
    let fd = check(libc::c_long::from(fd), "landlock-open")?;
    // SAFETY: `open` returned a new descriptor we now own.
    let parent = unsafe { <OwnedFd as std::os::fd::FromRawFd>::from_raw_fd(fd as i32) };
    let is_dir = std::fs::metadata(rule.path)
        .map_err(|error| SandboxError::Setup {
            stage: "landlock-stat",
            errno: error.raw_os_error().unwrap_or(-1),
        })?
        .is_dir();
    // Rights for non-directories must be file rights only, or the kernel refuses the rule.
    let allowed = rule.access & handled & if is_dir { u64::MAX } else { FILE_ONLY };
    let attr = PathBeneathAttr {
        allowed_access: allowed,
        parent_fd: parent.as_raw_fd(),
    };
    // SAFETY: `attr` is a valid packed path-beneath attribute and `parent` stays
    // open for the duration of the call.
    let added = unsafe {
        libc::syscall(
            libc::SYS_landlock_add_rule,
            ruleset.as_raw_fd(),
            RULE_PATH_BENEATH,
            &raw const attr,
            0u32,
        )
    };
    check(added, "landlock-path-rule").map(|_| ())
}
