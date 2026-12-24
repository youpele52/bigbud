export const label = "bigbud-private-runtime-fixture";

// This outer filter is active before the first instruction. The static guest
// stacks a second filter removing exec and all bootstrap operations before IPC.
export const policy = JSON.stringify({
  defaultAction: "SCMP_ACT_ERRNO",
  defaultErrnoRet: 1,
  architectures: ["SCMP_ARCH_AARCH64"],
  syscalls: [
    {
      names: [
        "execve",
        "read",
        "write",
        "readv",
        "writev",
        "exit",
        "exit_group",
        "close",
        "close_range",
        "ppoll",
        "rt_sigaction",
        "rt_sigprocmask",
        "rt_sigreturn",
        "sigaltstack",
        "clock_gettime",
        "futex",
        "getrandom",
        "sched_getaffinity",
        "set_tid_address",
        "set_robust_list",
        "rseq",
        "munmap",
        "brk",
        "mremap",
        "madvise",
        "fcntl",
        "fstat",
        "newfstatat",
        "fstatfs",
        "statfs",
        "getdents64",
        "lseek",
        "faccessat",
        "faccessat2",
        "readlinkat",
        "statx",
        "getgid",
        "getuid",
        "getcwd",
        "getpid",
        "gettid",
        "sched_yield",
        "prlimit64",
        "restart_syscall",
      ],
      action: "SCMP_ACT_ALLOW",
    },
    {
      names: ["mmap", "mprotect"],
      action: "SCMP_ACT_ALLOW",
      args: [{ index: 2, value: 4, valueTwo: 0, op: "SCMP_CMP_MASKED_EQ" }],
    },
    // Bootstrap metadata only: O_PATH or a read-only directory, not readable files.
    ...[0x200000, 0x4000].map((flag) => ({
      names: ["openat"],
      action: "SCMP_ACT_ALLOW",
      args: [
        { index: 2, value: flag | 3 | 64 | 512 | 1024, valueTwo: flag, op: "SCMP_CMP_MASKED_EQ" },
      ],
    })),
    // runc reopens its pre-existing exec FIFO via a procfs directory FD before
    // execve. Only this arm64 flag combination, never create/truncate or AT_FDCWD.
    {
      names: ["openat"],
      action: "SCMP_ACT_ALLOW",
      args: [
        { index: 0, op: "SCMP_CMP_LE", value: 31 },
        // O_WRONLY | O_CLOEXEC | O_NOCTTY, optionally O_NOFOLLOW and O_LARGEFILE.
        {
          index: 2,
          op: "SCMP_CMP_MASKED_EQ",
          value: 0xffff_ffff - 0x8000 - 0x20000,
          valueTwo: 1 | 0x80000 | 0x100,
        },
      ],
    },
    ...[21, 22, 39].map((value) => ({
      names: ["prctl"],
      action: "SCMP_ACT_ALLOW",
      args: [{ index: 0, value, op: "SCMP_CMP_EQ" }],
    })),
  ],
});
export const environment = ["HOME=/state", "TMPDIR=/state", "PATH=/absent", "LANG=C"];

interface Inspection {
  Image: string;
  Path: string;
  Args: string[];
  Mounts: unknown[];
  State: { Status: string };
  Config: {
    User: string;
    WorkingDir: string;
    Hostname: string;
    Env: string[];
    Tty: boolean;
    OpenStdin: boolean;
    Labels: Record<string, string>;
  };
  HostConfig: {
    NetworkMode: string;
    IpcMode: string;
    PidMode: string;
    Privileged: boolean;
    ReadonlyRootfs: boolean;
    SecurityOpt: string[];
    CapDrop: string[];
    CapAdd: string[] | null;
    PidsLimit: number;
    Memory: number;
    MemorySwap: number;
    NanoCpus: number;
    RestartPolicy: { Name: string };
    Devices: unknown[] | null;
    DeviceRequests: unknown[] | null;
    Ulimits: { Name: string; Soft: number; Hard: number }[];
    Binds: unknown[] | null;
    PortBindings: Record<string, unknown> | null;
    PublishAllPorts: boolean;
    LogConfig: { Type: string };
  };
}
export function verify(inspect: Inspection, image: string, token: string) {
  const { Config: c, HostConfig: h } = inspect;
  const filter = h.SecurityOpt.find((s) => s.startsWith("seccomp="));
  if (
    inspect.State.Status !== "created" ||
    inspect.Image !== image ||
    inspect.Path !== "/provider" ||
    inspect.Args.length ||
    inspect.Mounts.length ||
    c.Labels[label] !== token ||
    c.WorkingDir !== "/state" ||
    c.Hostname !== "private-fixture" ||
    c.User !== "65534:65534" ||
    c.Tty ||
    !c.OpenStdin ||
    c.Env.length !== environment.length ||
    !environment.every((e) => c.Env.includes(e)) ||
    h.NetworkMode !== "none" ||
    h.IpcMode !== "none" ||
    h.PidMode ||
    h.Privileged ||
    !h.ReadonlyRootfs ||
    h.CapAdd?.length ||
    !h.CapDrop.includes("ALL") ||
    h.PidsLimit !== 1 ||
    h.Memory !== 64 * 1024 * 1024 ||
    h.MemorySwap !== h.Memory ||
    h.NanoCpus !== 500_000_000 ||
    h.RestartPolicy.Name !== "no" ||
    h.Devices?.length ||
    h.DeviceRequests?.length ||
    !h.Ulimits.some(({ Name, Hard, Soft }) => Name === "nofile" && Hard === 32 && Soft === 32) ||
    !h.Ulimits.some(({ Name, Hard, Soft }) => Name === "core" && Hard === 0 && Soft === 0) ||
    h.SecurityOpt.length !== 2 ||
    h.Binds?.length ||
    h.PublishAllPorts ||
    Object.keys(h.PortBindings ?? {}).length ||
    h.LogConfig.Type !== "none" ||
    !h.SecurityOpt.some((s) => s === "no-new-privileges" || s === "no-new-privileges:true") ||
    filter !== `seccomp=${policy}`
  )
    throw new Error("Unqualified private container");
}
