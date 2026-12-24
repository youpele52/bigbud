//! seccomp: refuses the kernel interfaces a sandboxed agent never needs and that
//! could re-open the boundary (debugging other processes, mounts, namespaces,
//! BPF, keyrings, io_uring, module loading). Installed last, after NO_NEW_PRIVS.

use super::sys::check_int;
use crate::error::SandboxError;

const LD_W_ABS: u16 = 0x20;
const JEQ_K: u16 = 0x15;
const JSET_K: u16 = 0x45;
const JGE_K: u16 = 0x35;
const RET_K: u16 = 0x06;
const RET_KILL_PROCESS: u32 = 0x8000_0000;
const RET_ERRNO: u32 = 0x0005_0000;
const RET_ALLOW: u32 = 0x7fff_0000;
const OFFSET_NR: u32 = 0;
const OFFSET_ARCH: u32 = 4;
const OFFSET_ARG0_LOW: u32 = 16;

#[cfg(target_arch = "x86_64")]
const AUDIT_ARCH: u32 = 0xC000_003E;
#[cfg(target_arch = "aarch64")]
const AUDIT_ARCH: u32 = 0xC000_00B7;
/// x32 syscalls on x86_64 would bypass every number below.
#[cfg(target_arch = "x86_64")]
const X32_SYSCALL_BIT: u32 = 0x4000_0000;

/// Namespace flags a `clone` may not request. CLONE_NEWTIME shares bits with the
/// exit-signal byte in `clone`, so it is covered by refusing `unshare`/`clone3`.
const NAMESPACE_FLAGS: u32 =
    0x0002_0000 | 0x0200_0000 | 0x0400_0000 | 0x0800_0000 | 0x1000_0000 | 0x2000_0000 | 0x4000_0000;

/// Syscalls answered with EPERM.
pub fn denied() -> Vec<libc::c_long> {
    let list = vec![
        libc::SYS_ptrace,
        libc::SYS_process_vm_readv,
        libc::SYS_process_vm_writev,
        libc::SYS_mount,
        libc::SYS_umount2,
        libc::SYS_pivot_root,
        libc::SYS_chroot,
        libc::SYS_unshare,
        libc::SYS_setns,
        libc::SYS_bpf,
        libc::SYS_keyctl,
        libc::SYS_add_key,
        libc::SYS_request_key,
        libc::SYS_perf_event_open,
        libc::SYS_kexec_load,
        libc::SYS_init_module,
        libc::SYS_finit_module,
        libc::SYS_delete_module,
        libc::SYS_swapon,
        libc::SYS_swapoff,
        libc::SYS_reboot,
        libc::SYS_userfaultfd,
        libc::SYS_open_by_handle_at,
        libc::SYS_name_to_handle_at,
        libc::SYS_fsopen,
        libc::SYS_fsconfig,
        libc::SYS_fsmount,
        libc::SYS_fspick,
        libc::SYS_move_mount,
        libc::SYS_open_tree,
        libc::SYS_mount_setattr,
        libc::SYS_io_uring_setup,
        libc::SYS_io_uring_enter,
        libc::SYS_io_uring_register,
        libc::SYS_personality,
        libc::SYS_acct,
        libc::SYS_quotactl,
        libc::SYS_settimeofday,
        libc::SYS_clock_settime,
        libc::SYS_clock_adjtime,
        libc::SYS_adjtimex,
        libc::SYS_lookup_dcookie,
        libc::SYS_kcmp,
        libc::SYS_pidfd_getfd,
        // Executing a descriptor (for example a memfd the agent wrote) would bypass
        // the read-only payload and the no-exec state directory.
        libc::SYS_execveat,
    ];
    #[cfg(target_arch = "x86_64")]
    let list = {
        let mut list = list;
        list.extend([
            libc::SYS_iopl,
            libc::SYS_ioperm,
            libc::SYS_uselib,
            libc::SYS_sysfs,
        ]);
        list
    };
    list
}

fn statement(code: u16, k: u32) -> libc::sock_filter {
    libc::sock_filter {
        code,
        jt: 0,
        jf: 0,
        k,
    }
}

fn jump(code: u16, k: u32, jt: u8, jf: u8) -> libc::sock_filter {
    libc::sock_filter { code, jt, jf, k }
}

fn number(nr: libc::c_long) -> Result<u32, SandboxError> {
    u32::try_from(nr).map_err(|_| SandboxError::Setup {
        stage: "seccomp-build",
        errno: libc::EINVAL,
    })
}

/// The BPF program, in order: wrong architecture kills, denied numbers return
/// EPERM, `clone3` returns ENOSYS (so runtimes fall back to `clone`), and a
/// `clone` asking for a namespace returns EPERM. Everything else is allowed.
pub fn program() -> Result<Vec<libc::sock_filter>, SandboxError> {
    let eperm = RET_ERRNO | libc::EPERM as u32;
    let mut filter = vec![
        statement(LD_W_ABS, OFFSET_ARCH),
        jump(JEQ_K, AUDIT_ARCH, 1, 0),
        statement(RET_K, RET_KILL_PROCESS),
        statement(LD_W_ABS, OFFSET_NR),
    ];
    #[cfg(target_arch = "x86_64")]
    filter.extend([
        jump(JGE_K, X32_SYSCALL_BIT, 0, 1),
        statement(RET_K, RET_KILL_PROCESS),
    ]);
    #[cfg(not(target_arch = "x86_64"))]
    let _unused = JGE_K;
    for nr in denied() {
        filter.extend([jump(JEQ_K, number(nr)?, 0, 1), statement(RET_K, eperm)]);
    }
    filter.extend([
        jump(JEQ_K, number(libc::SYS_clone3)?, 0, 1),
        statement(RET_K, RET_ERRNO | libc::ENOSYS as u32),
        jump(JEQ_K, number(libc::SYS_clone)?, 0, 3),
        statement(LD_W_ABS, OFFSET_ARG0_LOW),
        jump(JSET_K, NAMESPACE_FLAGS, 0, 1),
        statement(RET_K, eperm),
        statement(RET_K, RET_ALLOW),
    ]);
    Ok(filter)
}

/// Installs the filter on the calling thread. Requires NO_NEW_PRIVS first.
pub fn install() -> Result<(), SandboxError> {
    let filter = program()?;
    let len = u16::try_from(filter.len()).map_err(|_| SandboxError::Setup {
        stage: "seccomp-build",
        errno: libc::E2BIG,
    })?;
    let prog = libc::sock_fprog {
        len,
        filter: filter.as_ptr().cast_mut(),
    };
    // SAFETY: `prog` points at `filter`, which outlives the call; the kernel copies it.
    let result = unsafe {
        libc::prctl(
            libc::PR_SET_SECCOMP,
            libc::SECCOMP_MODE_FILTER,
            &raw const prog,
        )
    };
    check_int(result, "seccomp-install").map(|_| ())
}
