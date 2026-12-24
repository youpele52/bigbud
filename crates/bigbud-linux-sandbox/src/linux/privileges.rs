//! Resource limits and privilege removal, applied just before exec.

use std::ffi::CString;

use super::sys::check_int;
use crate::error::SandboxError;
use crate::spec::{Limits, PAYLOAD_DIR, STATE_DIR, SandboxSpec};

/// Highest capability number the launcher drops; unknown higher numbers fail
/// with EINVAL, which is treated as "already absent".
const LAST_CAPABILITY: libc::c_ulong = 63;

#[cfg(target_env = "musl")]
type Resource = libc::c_int;
#[cfg(not(target_env = "musl"))]
type Resource = libc::__rlimit_resource_t;

fn set_limit(resource: Resource, value: u64, stage: &'static str) -> Result<(), SandboxError> {
    let limit = libc::rlimit {
        rlim_cur: value as libc::rlim_t,
        rlim_max: value as libc::rlim_t,
    };
    // SAFETY: `limit` is a valid rlimit for the duration of the call.
    check_int(
        unsafe { libc::setrlimit(resource, &raw const limit) },
        stage,
    )
    .map(|_| ())
}

pub fn apply_limits(limits: &Limits) -> Result<(), SandboxError> {
    set_limit(libc::RLIMIT_CORE, 0, "rlimit-core")?;
    set_limit(libc::RLIMIT_NOFILE, limits.max_open_files, "rlimit-nofile")?;
    set_limit(libc::RLIMIT_NPROC, limits.max_processes, "rlimit-nproc")?;
    if let Some(bytes) = limits.max_file_bytes {
        set_limit(libc::RLIMIT_FSIZE, bytes, "rlimit-fsize")?;
    }
    Ok(())
}

/// No setuid, file capabilities or other privilege gain after exec, and no
/// capability can come back through the bounding set.
pub fn drop_privileges() -> Result<(), SandboxError> {
    for capability in 0..=LAST_CAPABILITY {
        // SAFETY: PR_CAPBSET_DROP takes an integer capability number only.
        let result = unsafe { libc::prctl(libc::PR_CAPBSET_DROP, capability, 0, 0, 0) };
        if result == -1 && super::sys::errno() != libc::EINVAL {
            return Err(SandboxError::Setup {
                stage: "drop-bounding-set",
                errno: super::sys::errno(),
            });
        }
    }
    // SAFETY: PR_CAP_AMBIENT_CLEAR_ALL takes no pointers.
    let cleared = unsafe {
        libc::prctl(
            libc::PR_CAP_AMBIENT,
            libc::PR_CAP_AMBIENT_CLEAR_ALL,
            0,
            0,
            0,
        )
    };
    check_int(cleared, "clear-ambient")?;
    // SAFETY: PR_SET_NO_NEW_PRIVS takes integer arguments only.
    check_int(
        unsafe { libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) },
        "no-new-privs",
    )?;
    Ok(())
}

/// The child's entire environment: the caller's allowlist plus fixed locations.
/// Nothing is inherited from the launcher.
pub fn environment(spec: &SandboxSpec) -> Result<Vec<CString>, SandboxError> {
    let fixed = [
        ("HOME".to_owned(), format!("{STATE_DIR}/home")),
        ("TMPDIR".to_owned(), format!("{STATE_DIR}/tmp")),
        ("PATH".to_owned(), PAYLOAD_DIR.to_owned()),
    ];
    fixed
        .iter()
        .chain(spec.env.iter())
        .map(|(key, value)| {
            CString::new(format!("{key}={value}")).map_err(|_| SandboxError::Setup {
                stage: "environment",
                errno: libc::EINVAL,
            })
        })
        .collect()
}
