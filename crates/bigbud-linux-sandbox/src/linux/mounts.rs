//! Builds the new root: a small tmpfs holding only the read-only payload, the
//! writable state directory, a few device nodes, any explicit read-only binds and
//! a pid-only procfs, then pivots into it and detaches the host filesystem.

use std::fs;
use std::path::{Path, PathBuf};

use super::sys::{check_int, cstring};
use crate::error::SandboxError;
use crate::spec::{DEVICES, PAYLOAD_DIR, STATE_DIR, SandboxSpec};

const OLD_ROOT: &str = ".bigbud-old-root";
/// Not exported by libc for musl; the kernel value is stable.
const ST_RELATIME: libc::c_ulong = 4096;
const ROOT_TMPFS_OPTIONS: &str = "size=1m,nr_inodes=256,mode=0755";
/// Only the sandbox's own processes (its PID namespace) plus `self` and
/// `thread-self`; no global entries such as `/proc/sys`. Never mounted without it.
const PROC_OPTIONS: &str = "subset=pid";

fn io(stage: &'static str) -> impl Fn(std::io::Error) -> SandboxError {
    move |error| SandboxError::Setup {
        stage,
        errno: error.raw_os_error().unwrap_or(-1),
    }
}

fn mount(
    source: Option<&Path>,
    target: &Path,
    fstype: Option<&str>,
    flags: libc::c_ulong,
    data: Option<&str>,
    stage: &'static str,
) -> Result<(), SandboxError> {
    let source = source.map(|path| cstring(path, stage)).transpose()?;
    let target = cstring(target, stage)?;
    let fstype = fstype
        .map(|text| cstring(Path::new(text), stage))
        .transpose()?;
    let data = data
        .map(|text| cstring(Path::new(text), stage))
        .transpose()?;
    let ptr = |value: &Option<std::ffi::CString>| {
        value
            .as_ref()
            .map_or(std::ptr::null(), |text| text.as_ptr())
    };
    // SAFETY: every pointer is either NULL or a NUL-terminated string that lives
    // until the call returns.
    let result = unsafe {
        libc::mount(
            ptr(&source),
            target.as_ptr(),
            ptr(&fstype),
            flags,
            ptr(&data).cast(),
        )
    };
    check_int(result, stage).map(|_| ())
}

/// Flags the host mount already carries. In a user namespace they are locked:
/// a remount that drops one fails, so they are always carried over.
fn locked_flags(target: &Path, stage: &'static str) -> Result<libc::c_ulong, SandboxError> {
    let path = cstring(target, stage)?;
    // SAFETY: an all-zero statvfs is a valid out-parameter for the kernel to fill.
    let mut stats: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: `path` is NUL-terminated and `stats` is a valid, writable struct.
    check_int(
        unsafe { libc::statvfs(path.as_ptr(), &raw mut stats) },
        stage,
    )?;
    let pairs = [
        (libc::ST_RDONLY, libc::MS_RDONLY),
        (libc::ST_NOSUID, libc::MS_NOSUID),
        (libc::ST_NODEV, libc::MS_NODEV),
        (libc::ST_NOEXEC, libc::MS_NOEXEC),
        (libc::ST_NOATIME, libc::MS_NOATIME),
        (libc::ST_NODIRATIME, libc::MS_NODIRATIME),
        (ST_RELATIME, libc::MS_RELATIME),
    ];
    Ok(pairs
        .iter()
        .filter(|(st, _)| stats.f_flag & *st != 0)
        .fold(0, |flags, (_, ms)| flags | *ms))
}

/// Binds `host` at `target` and remounts it with `flags` plus the host mount's
/// locked flags (bind mounts ignore flags on the first call, so the remount is
/// what makes it read-only). Flags only ever add restrictions.
fn bind(
    host: &Path,
    target: &Path,
    flags: libc::c_ulong,
    stage: &'static str,
) -> Result<(), SandboxError> {
    mount(
        Some(host),
        target,
        None,
        libc::MS_BIND | libc::MS_REC,
        None,
        stage,
    )?;
    let locked = locked_flags(target, stage)?;
    mount(
        None,
        target,
        None,
        libc::MS_BIND | libc::MS_REMOUNT | flags | locked,
        None,
        stage,
    )
}

/// Creates the mount point inside the new root, matching the source's kind.
fn mount_point(
    root: &Path,
    inside: &Path,
    host: &Path,
    stage: &'static str,
) -> Result<PathBuf, SandboxError> {
    let relative = inside.strip_prefix("/").map_err(|_| SandboxError::Setup {
        stage,
        errno: libc::EINVAL,
    })?;
    let target = root.join(relative);
    if fs::metadata(host).map_err(io(stage))?.is_dir() {
        fs::create_dir_all(&target).map_err(io(stage))?;
    } else {
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(io(stage))?;
        }
        fs::File::create(&target).map_err(io(stage))?;
    }
    Ok(target)
}

/// The launcher-owned host layout under `--state`.
pub fn state_root(spec: &SandboxSpec) -> PathBuf {
    spec.state.join("root")
}

pub fn state_data(spec: &SandboxSpec) -> PathBuf {
    spec.state.join("data")
}

/// A fresh procfs for the agent's own PID namespace. It must be mounted while the
/// host's procfs is still visible (the kernel refuses a procfs in a user namespace
/// otherwise), so it happens before the pivot. Any failure, including a kernel
/// without `subset=pid`, refuses the launch; a full procfs is never a fallback.
fn mount_proc(root: &Path) -> Result<(), SandboxError> {
    let target = root.join("proc");
    fs::create_dir(&target).map_err(io("mount-proc"))?;
    mount(
        Some(Path::new("proc")),
        &target,
        Some("proc"),
        libc::MS_NOSUID | libc::MS_NODEV | libc::MS_NOEXEC,
        Some(PROC_OPTIONS),
        "mount-proc",
    )
    .map_err(|error| match error {
        SandboxError::Setup { errno, .. } => SandboxError::ProcUnavailable(errno),
        other => other,
    })
}

/// Runs in the sandboxed process after it has its own mount namespace.
pub fn enter_new_root(spec: &SandboxSpec) -> Result<(), SandboxError> {
    let root = state_root(spec);
    // Nothing below may propagate back to the host.
    mount(
        None,
        Path::new("/"),
        None,
        libc::MS_REC | libc::MS_PRIVATE,
        None,
        "mount-private",
    )?;
    mount(
        Some(Path::new("tmpfs")),
        &root,
        Some("tmpfs"),
        libc::MS_NOSUID | libc::MS_NODEV,
        Some(ROOT_TMPFS_OPTIONS),
        "mount-root",
    )?;

    let payload = mount_point(
        &root,
        Path::new(PAYLOAD_DIR),
        &spec.payload,
        "mount-payload",
    )?;
    bind(
        &spec.payload,
        &payload,
        libc::MS_RDONLY | libc::MS_NOSUID | libc::MS_NODEV,
        "mount-payload",
    )?;
    let data = state_data(spec);
    let state = mount_point(&root, Path::new(STATE_DIR), &data, "mount-state")?;
    bind(
        &data,
        &state,
        libc::MS_NOSUID | libc::MS_NODEV | libc::MS_NOEXEC,
        "mount-state",
    )?;
    for device in DEVICES {
        let target = mount_point(&root, Path::new(device), Path::new(device), "mount-device")?;
        bind(
            Path::new(device),
            &target,
            libc::MS_NOSUID | libc::MS_NOEXEC,
            "mount-device",
        )?;
    }
    for extra in &spec.read_only {
        let target = mount_point(&root, &extra.inside, &extra.host, "mount-read-only")?;
        bind(
            &extra.host,
            &target,
            libc::MS_RDONLY | libc::MS_NOSUID | libc::MS_NODEV,
            "mount-read-only",
        )?;
    }

    mount_proc(&root)?;

    fs::create_dir(root.join(OLD_ROOT)).map_err(io("pivot-root"))?;
    let root_c = cstring(&root, "pivot-root")?;
    let old_c = cstring(&root.join(OLD_ROOT), "pivot-root")?;
    // SAFETY: both arguments are NUL-terminated paths; `root` is a mount point
    // and `old` is a directory beneath it, as pivot_root requires.
    let pivoted = unsafe { libc::syscall(libc::SYS_pivot_root, root_c.as_ptr(), old_c.as_ptr()) };
    super::sys::check(pivoted, "pivot-root")?;
    std::env::set_current_dir("/").map_err(io("pivot-root"))?;
    let old = cstring(&Path::new("/").join(OLD_ROOT), "detach-host")?;
    // SAFETY: `old` is a NUL-terminated path to the old root's mount point.
    check_int(
        unsafe { libc::umount2(old.as_ptr(), libc::MNT_DETACH) },
        "detach-host",
    )?;
    fs::remove_dir(Path::new("/").join(OLD_ROOT)).map_err(io("detach-host"))?;
    // The skeleton itself becomes read-only once the mount points exist.
    mount(
        None,
        Path::new("/"),
        None,
        libc::MS_BIND | libc::MS_REMOUNT | libc::MS_RDONLY | libc::MS_NOSUID | libc::MS_NODEV,
        None,
        "seal-root",
    )
}
