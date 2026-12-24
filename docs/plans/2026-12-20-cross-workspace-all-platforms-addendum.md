# Cross-workspace access: all-platform support and project-thread fallback

2026-12-20 · addendum to the [cross-workspace thread access plan](/Users/youpele/DevWorld/bigbud/docs/plans/2026-12-19-cross-workspace-thread-access-plan.md) · in progress: shared contract, fallback (first slice) and the L1 launcher and probe are implemented and verified locally; W1–W4 code is written and compile-checked only (no Windows run yet); see the status notes in each section

## Goal

Cross-workspace access must work on **macOS, Linux and Windows**, as the desktop host and as a remote destination. Two parts must be qualified on each platform:

1. **File owner.** Only the exact named file or folder is reachable; links and other redirects are refused; identity and version are checked; creation is exclusive; publication is durable.
2. **Provider sandbox.** The agent process (Codex, Claude, Copilot, Pi) cannot reach files, processes or the network except through the brokered destination tools and its single private model channel.

Today both are qualified only on Apple silicon macOS. The Linux file owner is qualified in local containers. Everything else is refused.

Separately, when the direct route is unavailable, bigbud will automatically create a thread in the target project as a **fallback**. The fallback is never a substitute for the platform work below and never counts as qualification.

## Current state, by platform

| Component                               | macOS arm64                                                                                                                                                                        | Linux (x64, arm64)                                                                                                                                                                                        | Windows (x64, arm64)                                                                                                                              |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scoped file owner (`workspace::scoped`) | Qualified natively                                                                                                                                                                 | Implemented ([`scoped.linux.rs`](/Users/youpele/DevWorld/bigbud/crates/bigbud-remote-agent/src/workspace/scoped.linux.rs)); qualified in network-free containers only                                     | Missing: `scoped` is compiled only on Unix ([`workspace/mod.rs`](/Users/youpele/DevWorld/bigbud/crates/bigbud-remote-agent/src/workspace/mod.rs)) |
| Provider sandbox                        | Seatbelt ([`WorkspaceNativeSandbox.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.ts)) for Codex, Claude, Copilot, Pi                 | Missing; only a controlled non-Codex fixture ([`WorkspaceIsolatedRuntime.container.test.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceIsolatedRuntime.container.test.ts)) | Missing                                                                                                                                           |
| Selection gating                        | [`WorkspaceIsolationSelection.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceIsolationSelection.ts) offers isolation only on `darwin`/`arm64`       | Refused                                                                                                                                                                                                   | Refused                                                                                                                                           |
| Verification parser                     | Node 24+ or pinned Electron Node mode on `darwin`/`arm64` ([`WorkspaceVerification.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceVerification.ts)) | Refused                                                                                                                                                                                                   | Refused                                                                                                                                           |
| Path handling                           | POSIX; about 36 non-test `posix` uses under [`workspace-access`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access)                                                  | POSIX                                                                                                                                                                                                     | Needs Windows-aware syntax end to end                                                                                                             |
| Real-host evidence                      | Loopback SSH only                                                                                                                                                                  | Containers only                                                                                                                                                                                           | None                                                                                                                                              |

macOS x64 (Intel) is also unqualified: the Seatbelt profiles and binary pins are arm64-specific. It is covered by phase M below.

## Shared design: one platform contract

Before adding platforms, split the macOS-specific code behind a single interface, following the repository's dot-notation layout:

- `WorkspaceNativeSandbox.ts` holds the contract and shared probe expectations. Platform files are `WorkspaceNativeSandbox.darwin.ts`, `.linux.ts` and `.windows.ts`. The contract: launch an approved executable from a staged, digest-pinned payload, with a disposable home, an empty inherited environment except an explicit allowlist, no ambient credentials, one private model channel, a process-tree kill on cancel, and resource limits.
- A **qualification probe** runs the exact production profile on the current host before a selection is offered. It must observe denial for: reading a sibling file, reading the project's `AGENTS.md`, listing the home folder, reading a system file, writing into the staged payload, spawning a shell, and connecting to any other port or host. It must observe success for: writing its own state directory and using the model channel. A failed or unavailable probe refuses the platform for that provider; it is never weakened.
- Selection gating calls the platform probe instead of checking `darwin`/`arm64`. The renderer shows only providers whose probe passed on this backend.
- Paths become a typed `{ platform, segments }` value from the owner. The server never joins host paths with `posix` for a Windows owner. Contracts accept Windows absolute forms (`C:\…`, `\\?\C:\…`) only from a Windows owner, and reject device names, alternate data streams and UNC paths until each is separately qualified.
- The verification parser moves behind the same contract. It uses Node's permission model where available, and is refused on platforms where the child cannot be confined.

Exit for the shared phase: macOS behaves exactly as today (all existing focused tests pass unchanged), and Linux and Windows still refuse.

## Phase L: Linux

### L1. Provider sandbox

- **Mechanism:** a small Rust launcher in the existing agent crate family, not a shell script. It uses:
  - unprivileged user and mount namespaces with a read-only bind of the staged payload and a private tmpfs home;
  - **Landlock** (require an ABI that covers file truncation and refer; refuse older kernels);
  - a **seccomp** allowlist that excludes `ptrace`, `mount`, `bpf`, `keyctl`, `perf_event_open` and namespace re-entry;
  - `PR_SET_NO_NEW_PRIVS`, a PID namespace and cgroup or `RLIMIT` limits.
- **Network:** a new network namespace with only loopback. The model endpoint on the host is not reachable from inside, so the launcher passes an inherited Unix socket and runs an in-namespace forwarder on the expected `127.0.0.1:<port>`. Nothing else routes out.
- **Hosts that restrict unprivileged user namespaces** (for example Ubuntu 23.10+ AppArmor defaults). _Decision (2026-12-20): document an opt-in, and use the fallback whenever it does not work._
  - bigbud detects the restriction, refuses the direct route with a clear reason code and uses the project-thread fallback.
  - Documented opt-in for the machine's administrator, added to [COMMANDS.md](/Users/youpele/DevWorld/bigbud/docs/COMMANDS.md) once implemented and verified. Preferred: an AppArmor profile that grants `userns` only to the exact installed sandbox launcher path. Not recommended: disabling the restriction system-wide with `kernel.apparmor_restrict_unprivileged_userns=0`, which affects every program. The docs state the trade-off and how to undo each option.
  - bigbud never installs the profile, changes sysctls, requests root or silently drops a layer. After the administrator opts in, the qualification probe reruns at backend start. If it still fails, for any reason, the fallback continues to apply.
- **Per provider:**
  - Codex, Claude and Copilot: native Linux binaries resolved and digest-pinned like macOS.
  - Pi: _Decision (2026-12-20): use the desktop app's own Node runtime_ (Electron in Node mode, `ELECTRON_RUN_AS_NODE=1`), pinned to the app's exact Electron version and executable digest, with the same staged and digest-pinned SDK bundle.
    - This applies on **all three platforms**, macOS included. It removes today's limitation that private Pi works only when the backend runs on Homebrew Node v25.2.1, which the packaged app refuses.
    - The Homebrew-pinned path stays only as the existing qualified development path until the Electron path passes the probe, then it is retired.
    - The sandbox grants read and execute on the app's Electron executable and the framework or libraries it needs, never the app's `resources` folder, `app.asar` or project modules. No addons, and no inherited Electron or Chromium flags.
    - A headless backend without the desktop app has no Electron, so Pi stays refused there, and the fallback applies.
- **Tests:** the probe suite plus the existing private-runtime operation tests (proposal, folder, create, copy) with synthetic loopback models, on x64 and arm64.

### L1 status (2026-12-20): launcher and probe implemented

- **Launcher:** [`bigbud-linux-sandbox`](/Users/youpele/DevWorld/bigbud/crates/bigbud-linux-sandbox) uses `libc` only, which is already a workspace dependency, so no new crate dependency was added.
  - Process layout: launcher → holder → agent. The holder has new user, mount, net, IPC and UTS namespaces and runs the model forwarder threads. The agent is PID 1 of a new PID namespace and has its own mount namespace.
  - The holder never unshares the PID namespace itself, because a process whose children go to another PID namespace cannot create threads. The agent is created with `clone(CLONE_NEWPID)`.
  - New root: a sealed read-only tmpfs holding `/payload` (read-only, `nosuid`, `nodev`), `/state` (writable, `noexec`), four device nodes and explicit `--ro-bind` entries. The host is detached after `pivot_root`, and locked host mount flags are carried over.
  - Landlock: ABI 3 or newer (refused below), with TCP connect only to the model port when ABI is 4 or newer, and signal and abstract-socket scoping when ABI is 6 or newer.
  - seccomp: an architecture check; x32 refused on x86_64; EPERM for tracing, mounts, namespaces, BPF, keyrings, `perf_event_open`, `io_uring`, module and clock calls, and `execveat` (closing the `memfd` exec path); `clone3` returns ENOSYS; `clone` with namespace flags returns EPERM.
  - Privileges and limits: `NO_NEW_PRIVS`, a dropped bounding set, cleared ambient capabilities, `RLIMIT_CORE=0`, a mandatory process limit (`RLIMIT_NPROC`, default 1024) and caller limits. Running as root is refused.
  - Environment and cancel: an empty environment plus an allowlist (`LD_*`, `HOME`, `TMPDIR` and `PATH` are refused as inputs). Cancel kills the whole process tree: a signal that arrives before the holder exists is remembered and applied as soon as it starts, the holder dies with the launcher, and the agent (PID 1) dies with the holder through a parent-death signal plus a liveness pipe. Kernel refusals while bringing up loopback or entering the new root are reported as `userns-restricted` (AppArmor's restriction shows up there, not at `unshare`).
- **Probe:** `probe` re-runs the staged launcher as the sandboxed program against real host targets and serves its own echo model channel. It is qualified only when all eleven expectations match exactly once. Two checks prove each layer on its own: creating a Unix socket in `/state` must fail with EACCES (Landlock), and creating a new namespace must fail with EPERM (seccomp). A denial with any other errno counts as a failure. A Rust/TypeScript test keeps the two expectation lists identical.
- **Server:** [`WorkspaceNativeSandbox.linux.probe.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.linux.probe.ts) probes the launcher's base profile once at start when `BIGBUD_LINUX_SANDBOX_BINARY` is set; any staging error counts as a failed probe. Per-provider read-only binds are probed once provider pins exist. [`WorkspaceNativeSandbox.linux.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.linux.ts) maps the state to a reason:
  - not installed: `platform-unsupported`;
  - pending or failed: `sandbox-probe-failed`, which starts the fallback;
  - qualified: `provider-unqualified`, because no provider binary is pinned for Linux yet.
- **Evidence (local, offline, arm64):** OrbStack kernel 7.2, Landlock ABI 10, `FROM scratch` containers with no network.
  - With unprivileged namespaces available, the probe qualified with 11/11 checks, including a real model-channel round trip.
  - Under Docker's default seccomp it refused with `userns-restricted`.
  - Rust: 12 tests pass on the macOS host and 17 inside Linux (Landlock and seccomp layers each tested on their own), single-threaded and in the parallel harness. Server: 14 Linux tests, including the Docker-backed pair; 34 workspace-access and fallback test files pass (237 tests).
  - Clippy is clean for macOS and `aarch64-unknown-linux-musl`; `x86_64-unknown-linux-gnu` builds.
- **CI (L3, not yet run):** [`linux-sandbox-qualification.yml`](/Users/youpele/DevWorld/bigbud/.github/workflows/linux-sandbox-qualification.yml) on `ubuntu-24.04` and `ubuntu-24.04-arm`, with these steps:
  1. Crate checks.
  2. Force the AppArmor restriction on and assert the typed refusal.
  3. Install the per-path opt-in profile (below) and assert 11/11.
  4. Assert that a copy outside that path stays refused.
  5. Run the Docker-backed server tests; skipped cases fail the job.
- **Opt-in profile under test:** to move into [COMMANDS.md](/Users/youpele/DevWorld/bigbud/docs/COMMANDS.md) after the first green run. Undo with `sudo apparmor_parser -R` and by deleting the file.

  ```text
  abi <abi/4.0>,
  include <tunables/global>

  profile bigbud-linux-sandbox /opt/bigbud/bigbud-linux-sandbox flags=(unconfined) {
    userns,
  }
  ```

- **Still open in L1:**
  - Per-provider Linux pins: Codex, Claude and Copilot Linux binaries, and the Electron-Node path for Pi. These need downloads, which are not allowed in this environment.
  - Running the private-runtime operation suites under the launcher.
  - Packaging the launcher with the desktop app and setting `BIGBUD_LINUX_SANDBOX_BINARY`.
  - Memory and CPU limits through cgroups (only process, core and caller rlimits today).
  - Security review nits accepted for now: submounts under read-only binds are not re-sealed read-only one by one; exit 125 covers both setup refusals and a sandboxed program that itself exits 125 (the stderr JSON tells them apart); forwarder connections have no idle timeout (capped at 32).
  - An x86_64 musl build locally (the target isn't installed here; CI builds it).

### L1 status (2026-12-20, later): provider launch on Linux

- **Platform launch contract:** [`WorkspaceNativeSandbox.launch.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.launch.ts). Providers ask it to "wrap this executable, arguments and environment for this platform" and to pin the executable; they no longer name `sandbox-exec`.
  - macOS uses `darwinPrivateLaunch` in [`WorkspaceNativeSandbox.darwin.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.darwin.ts). It builds the same `sandbox-exec` invocation as before, byte for byte; a unit test pins the exact arguments.
  - Linux uses [`WorkspaceNativeSandbox.linux.launch.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.linux.launch.ts).
  - Every other platform, Pi on Linux, a missing or relative `BIGBUD_LINUX_SANDBOX_BINARY`, an unqualified probe, a failed executable check, an invalid environment key and an invalid port all refuse. Windows is untouched and still refused.
- **Linux pin:** [`.linux.elf.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.linux.elf.ts) mirrors the macOS pin:
  - resolved outside the project, realpath, opened with `O_NOFOLLOW`;
  - owned by root or this user, not group or world writable;
  - ELF64 little-endian, `ET_EXEC` or `ET_DYN`, with `e_machine` matching `process.arch` (x64 or arm64).
- **Linux payload:** [`.linux.payload.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.linux.payload.ts) copies the executable from the descriptor that was checked into a private, read-only payload (`/payload/<name>`). It refuses if the source changed during the copy.
  - Payloads are cached by executable identity (at most 4), so later launches skip the copy. They are removed on eviction and at process exit.
  - Dynamically linked programs get only the files the host's own loader resolves (`ld.so --list`, empty environment, in [`.linux.libraries.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.linux.libraries.ts)): the interpreter, each shared object at its exact path, and `/etc/ld.so.cache` (or musl's `.path` file). These are file binds only; never a library folder, the project, the home folder, app resources or `app.asar`. An unknown loader line or `not found` refuses.
- **Model channel:** [`.linux.channel.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.linux.channel.ts) is a per-launch Unix socket in the launcher's private state folder (not the sandbox's `/state`). It relays to the trusted loopback endpoint on the same port, with at most 32 connections, never queued, and closes when the process ends.
- **Copilot:** the native Linux CLI unpacks its bundled package (JavaScript and native addons) into a cache, and `/state` is `noexec`, so addons there cannot load. This is correct and was not weakened.
  - [`Adapter.destination.linux.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/Copilot/Adapter.destination.linux.ts) lets the staged CLI unpack once, offline, into a fresh `/state`, with no model channel.
  - The completed package (folders and regular files only, bounded) is copied into the read-only payload. The CLI runs with `COPILOT_CACHE_HOME=/payload/copilot-cache` and auto-update off.
  - The CLI's native HTTP client refuses to start without trust roots, even for loopback HTTP. The host's root-owned public CA bundle is copied into the payload (`SSL_CERT_FILE`); without one, Copilot refuses.
  - Addon libraries (for example `libutil.so.1`) are added to the bind set.
  - Installs under `node_modules` stay refused, as on macOS; the standalone installer's binary qualifies.
- **Codex:** binary resolution knows the Linux static musl layout (`vendor/<arch>-unknown-linux-musl/bin/codex`).
  - Isolated Codex now starts through `startIsolatedCodex` ([`codexAppServerManager.isolation.spawn.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/codex/codexAppServerManager.isolation.spawn.ts)), which stages first where needed. macOS still starts synchronously.
  - The isolation probe accepts the platform's own denial (macOS: permission; Linux: the host file does not exist in the new root).
  - The worker reads the parent's binary from the recorded launch and requires the child to match it exactly, instead of checking `/usr/bin/sandbox-exec` and `spawnargs`.
- **Route on a qualified Linux probe** ([`WorkspaceNativeSandbox.linux.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.linux.ts)):
  - Copilot is offered on x64 and arm64.
  - Codex, Claude and Pi stay `provider-unqualified`, each with its reason (below).
  - Other architectures: `platform-unsupported`. Unqualified, pending and not installed are unchanged.
- **Why Codex, Claude and Pi stay refused:** the launcher mounts no `/proc`, by design (its probe requires `/proc/self/environ` to be unreadable). All three need it before doing any work. Verified offline:
  - Codex 0.177.4 finds its own executable only through Rust's `current_exe()` (`/proc/self/exe`). There is no override (`codex-rs/arg0`, `exec-server/src/runtime_options.rs`), and `app-server` exits with `Codex executable path is not configured`.
  - Claude Code 2.1.353 (Bun) resolves its working folder through `/proc`. With `/proc` hidden, it exits with `Can't access working directory … does not exist`. With `/proc` present, the same command runs. Its sandboxed `--version` qualification does pass.
  - Electron 40.6.0 in Node mode (`ELECTRON_RUN_AS_NODE=1`) aborts with `SIGTRAP` (exit 133) when `/proc/self/exe` is missing, both under the launcher and with `/proc` hidden by tmpfs. glibc's `$ORIGIN` also needs `/proc`. A headless backend has no Electron either, so Pi stays refused and the fallback applies.
  - _Decision needed:_ a minimal `/proc` for the launcher (for example a fresh procfs in the agent's own PID namespace, with no Landlock read rule, so `readlink` works but reads stay denied) would likely unblock all three. It changes the qualified profile and probe, so it needs explicit approval and new probe checks. It has not been attempted.
- **Evidence (local, offline, arm64):** OrbStack kernel 7.2, Landlock ABI 10.
  - Docker with `--network none` (`node:24-bookworm-slim`, seccomp and AppArmor unconfined, as for the probe), running the real server modules as uid 1000 with the npm Linux arm64 packages (`@openai/codex@0.177.4-linux-arm64`, `@anthropic-ai/claude-code-linux-arm64@2.1.353`, `@github/copilot-linux-arm64@1.0.69`, Electron v40.6.0) installed root-owned. No credentials; the models are a synthetic loopback fixture.
  - The server probe qualified, and the route offered only Copilot.
  - The real `openPrivateCopilot` passed its version (1.0.69) and protocol (3) checks, and one turn returned the fixture's `pong` through the sandbox's single model channel. The first open, including the one-time unpack, took about 1.8 s; a cached open, about 0.5 s.
  - The Copilot launch had 10 read-only file binds: loader, 8 libraries and `ld.so.cache`.
  - Server: focused Vitest passes, including new tests for the launch contract, the ELF pin and loader-list parsing, Linux launch, payload and channel, and the route.
  - The real macOS provider suites pass unchanged against the installed Codex 0.177.4, Claude 2.1.353 and Copilot 1.0.69 binaries (16 tests).
- **Not verified:** x64 (only arm64 ran), the musl Copilot and Claude variants, a real (non-container) Linux host and AppArmor opt-in host, and Copilot destination tool dispatch under the launcher (only a tool-less turn ran). Owner attestation on Linux is still refused (phase L2), so no direct local Linux turn is possible yet.

### L1 status (2026-12-20, latest): minimal `/proc`; Codex, Claude and Pi on Linux

Approved change of the qualified profile (the decision recorded above). Seccomp, `NO_NEW_PRIVS` and every earlier probe expectation are unchanged.

- **Launcher `/proc`** ([`linux/mounts.rs`](/Users/youpele/DevWorld/bigbud/crates/bigbud-linux-sandbox/src/linux/mounts.rs)): the agent (PID 1 of its own PID and mount namespaces) mounts a fresh procfs at `/proc` in the new root with `subset=pid` and `nosuid,nodev,noexec`.
  - It is mounted before the pivot, because the kernel only allows a procfs in a user namespace while a procfs is still visible there.
  - Any mount failure refuses with the new typed reason `proc-unavailable` ([`error.rs`](/Users/youpele/DevWorld/bigbud/crates/bigbud-linux-sandbox/src/error.rs)): `EINVAL` on kernels before 5.8, or `EPERM` where the host's procfs is masked. A full `/proc` is never a fallback.
  - `hidepid` is not set: in its own PID namespace the sandbox sees only its own processes, all with one uid, so it would hide nothing.
  - **No Landlock rule for `/proc`.** No provider needed one. Opening, listing or writing anything under `/proc` fails with `EACCES`. Lookups and `readlink` are not mediated by Landlock, so `/proc/self/exe` resolves; that link is what Codex, Claude Code (Bun) and Electron need.
- **Probe: 15 expectations** (was 11), each run exactly once with an exact errno, in [`probe/checks.rs`](/Users/youpele/DevWorld/bigbud/crates/bigbud-linux-sandbox/src/probe/checks.rs) and [`probe/report.rs`](/Users/youpele/DevWorld/bigbud/crates/bigbud-linux-sandbox/src/probe/report.rs):
  - `see-host-process`: denied, `ENOENT`. `stat` of `/proc/<pid>` for the probe's live echo server, a host process (its PID is passed as the probe child's new `--host-pid`, which must be above 1).
  - `find-proc-global-entry`: denied, `ENOENT` for every one of `/proc/sys`, `/proc/sysrq-trigger`, `/proc/kcore`, `/proc/meminfo` and `/proc/cpuinfo`. `stat` only, so Landlock cannot mask a full procfs.
  - `write-proc-entry`: denied, `EACCES` (Landlock) for `/proc/self/comm` and `/proc/self/oom_score_adj`.
  - `resolve-proc-self-exe`: allowed. It must resolve under `/payload`.
  - `read-system-file` still includes `/proc/self/environ`; it is now denied by Landlock (`EACCES`) instead of a missing `/proc`.
  - TypeScript mirror updated ([`WorkspaceNativeSandbox.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.ts)). The four checks are Linux-only, so the Windows list is unchanged. The workflow now expects 15 checks, and 15 passing server tests in its Docker step (was 14; the route suites now have 15).
- **Route** ([`WorkspaceNativeSandbox.linux.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.linux.ts)): on a qualified probe, x64 or arm64, Codex, Claude and Copilot are offered. Pi is offered only when the backend is Electron 40.6.0 (`PI_LINUX_ELECTRON`); a headless backend on plain Node stays `provider-unqualified`, and the fallback applies.
- **Pi on Linux** ([`Pi/Adapter.destination.linux.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/Pi/Adapter.destination.linux.ts)): the desktop app's own Electron (`process.execPath`, pinned like any provider executable) runs in Node mode (`ELECTRON_RUN_AS_NODE=1`) under the launcher.
  - The digest-pinned 1.10.0 SDK bundle and the fixed entry are staged into the payload at `/payload/sdk` by the same `stageSdk` as macOS (moved to [`Adapter.destination.sdk.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/provider/Layers/Pi/Adapter.destination.sdk.ts)).
  - Companions staged beside the executable: `icudtl.dat`, `snapshot_blob.bin`, `v8_context_snapshot.bin` and `libffmpeg.so` (found through `/proc/self/exe` and `$ORIGIN`). Each is a plain name in the executable's folder, copied from its checked descriptor, read-only, and part of the payload cache key. Never `resources/` or `app.asar`.
  - The process requires `ELECTRON_RUN_AS_NODE=1` and Electron 40.6.0. macOS Pi is unchanged.
- **Library closures over the bind limit** ([`.linux.libraries.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.linux.libraries.ts), [`.linux.copy.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.linux.copy.ts)): Electron's closure is about 100 objects, more than the launcher's 64 binds.
  - When the file binds would exceed 60, each library folder is staged as a pinned copy of exactly the resolved objects in that folder (under `payload/.libraries/<n>`) and bound read-only at that folder. The loader stays a file bind unless its folder is staged anyway.
  - This is still never a host library folder. Nested folders, more than 8 folders or 256 objects, and foreign or untrusted objects refuse.
  - Objects already inside the payload (such as `$ORIGIN/libffmpeg.so`) get no bind. Smaller closures (Claude, Copilot) are unchanged: one file bind each.
- **Evidence (local, offline, arm64):** OrbStack kernel 7.2, Landlock ABI 10, Docker `--network none`, seccomp and AppArmor unconfined as for the probe. Real server modules ran as uid 1000 against root-owned public artifacts with checked integrity: npm `@openai/codex@0.177.4-linux-arm64`, `@anthropic-ai/claude-code-linux-arm64@2.1.353`, `@github/copilot-linux-arm64@1.0.69`, and Electron v40.6.0 linux-arm64 (SHA-256 matched `SHASUMS256.txt`). No credentials; synthetic loopback models only.
  - The probe qualified 15/15 in a `FROM scratch` container. Docker's partly masked `/proc` did not block the `subset=pid` mount on this kernel.
  - Each provider completed one adapter-level turn (`startSession`, then `sendTurn` with a `WorkspaceTurn` admission) in which the fixture model called `destination_read`. The call reached the server's dispatcher exactly once, its result reached the model, and no model request contained the sibling file or project instructions.
    - Codex: the dynamic tool round trip took 2 Responses requests.
    - Claude: the SDK MCP tool was called. The fixture's earlier `Read` and `Bash` attempts were answered `No such tool available`, and only `mcp__workspace__destination_*` tools were offered.
    - Copilot: the first open (including the one-time unpack) took about 1.8 s.
    - Pi: run with Electron 40.6.0 itself as the server runtime. The start, including the Electron payload, took about 0.6 s.
  - Under plain Node the same route reported Pi refused.
  - Pi's exact launch, running a probe script in place of the SDK entry:
    - Denied: sibling, project, `/etc/passwd` and Electron `resources/` (`ENOENT`); `/payload` write (`EROFS`); listing `/proc` and reading `/proc/self/status` (`EACCES`); `/proc/sys` (`ENOENT`); `/bin/sh` (`ENOENT`); another loopback port (`EACCES`).
    - Allowed: `/state` write and the model port. `process.execPath` and `/proc/self/exe` resolve to `/payload/electron`.
    - Binds: the loader, 2 staged folders (98 + 1 objects) and `ld.so.cache`.
  - Crate tests (19) pass in the container, single-threaded and with 8 threads; host tests (14) pass.
  - macOS is unchanged. The real macOS Codex, Claude, Copilot and Pi suites pass against the installed binaries (Pi with Node 25.2.1 and `BIGBUD_TEST_PRIVATE_PI=1`).
- **x64:** the launcher builds for `x86_64-unknown-linux-musl` and `x86_64-unknown-linux-gnu`, its tests compile, and clippy passes. Under amd64 emulation on this arm64 Mac the probe refused (`setup-failed` at `close-descriptors`, `ENOSYS`, an emulator limit); that is a correct fail-closed result, but not x64 evidence. Everything above ran on arm64 only.
- **Not verified:** native x64; a real (non-container) Linux host; an Ubuntu host with the AppArmor userns opt-in and the procfs mount; kernels without `subset=pid` (the refusal path is unit-tested only); the musl Claude and Copilot variants; and a packaged desktop (AppImage) Electron as Pi's runtime. Owner attestation on Linux is still refused (phase L2), so no direct local Linux turn is possible end to end yet.

### L2. Desktop and remote owners

- Linux desktop: run the local scoped owner through the same paths as macOS (catalog, picker, pins, receipts) on a real filesystem. Cover ext4, btrfs and an overlay case, plus the identity-change refusal already seen on OverlayFS.
- Remote Linux: a real SSH host run. Install the managed agent through the normal consented flow, pin the host key, then: list, read, propose, create, copy in both directions, disconnect after dispatch, reconcile exactly once, refuse a move, revoke.

### L3. CI (hosted runners)

Add a workflow modelled on the existing jobs in [`.github/workflows`](/Users/youpele/DevWorld/bigbud/.github/workflows), on `ubuntu-24.04` and `ubuntu-24.04-arm`:

1. Build `bigbud-remote-agent` for the musl targets, reusing the matrix in [`release-remote-agent-build.yml`](/Users/youpele/DevWorld/bigbud/.github/workflows/release-remote-agent-build.yml).
2. Build the two fixture images from a **new committed recipe** (`FROM scratch`, static `/agent`, no shell) and export their IDs as `BIGBUD_TEST_SCOPED_LINUX_IMAGES`.
3. Run the container owner, sandbox probe and provider tests. Install provider CLIs pinned by version and digest; never use real credentials; models are loopback fixtures.
4. Run a disposable SSH target (a container running `sshd` and the real installer) for the L2 scenario.

Remove macOS-only `runIf` gates where a Linux path now exists, so skips cannot be mistaken for passes. Each job must fail if a required case is skipped.

## Phase W: Windows

### W1. Scoped file owner (Rust, new `scoped.windows.rs` and siblings)

- **Opening:** open every path component relative to an already-open directory handle (`NtCreateFile` with a root handle). Set `FILE_FLAG_OPEN_REPARSE_POINT` and refuse any reparse point: junctions, symlinks, mount points, and cloud-file placeholders such as OneDrive.
- **Names to refuse:** names with `:` (alternate data streams), reserved device names (`CON`, `NUL`, `COM1`…), trailing dots or spaces, and 8.3 short-name aliases. Compare names after the filesystem's own case normalization, so case-only aliases cannot address a sibling.
- **Identity and version:** identity is the volume serial number plus the 128-bit file ID (`FILE_ID_INFO`). Version adds size, last write time and change time. Refuse files with more than one hard link.
- **Creation and publication:**
  - Exclusive create uses `FILE_CREATE` relative to the pinned parent handle.
  - Staged publication uses a no-replace rename on the handle (`FileRenameInfoEx` without the replace flag), then `FlushFileBuffers` on the file and parent.
  - Receipts follow the same journal design (intent, terminal record, commit marker) in an owner-only directory with an explicit DACL.
- **Refused until separately qualified:** network shares, mapped drives, ReFS, removable volumes and FAT/exFAT (no stable file ID).
- **Tests:** native Rust tests on NTFS. Create junctions with `mklink /J`; create symlinks where the runner has developer mode or privilege, and skip that case with a recorded reason otherwise. Also test hard links, concurrent replacement between check and publish, ADS names, device names and case aliases.

### W1 status (2026-12-20): owner primitives written, compile-checked only

- **Code:** [`scoped.windows.rs`](/Users/youpele/DevWorld/bigbud/crates/bigbud-remote-agent/src/workspace/scoped.windows.rs) with sibling modules for handles, the root, names and publication. It keeps the Unix owner's contract and signatures (`ExactRead::bind_verified`, `read`, `StagedCreate::prepare`, `publish`, `file_identity`).
  - Opening: `NtCreateFile` relative to the previous handle with `OBJ_DONT_REPARSE` and `FILE_OPEN_REPARSE_POINT`. Reparse points, offline files and cloud placeholders (`RECALL_ON_OPEN` and `RECALL_ON_DATA_ACCESS`) are refused.
  - Name checks: each opened entry's stored name (`GetFinalPathNameByHandleW`, normalized) must equal the requested name exactly, which refuses case-only aliases and 8.3 short names. [`scoped.windows.names.rs`](/Users/youpele/DevWorld/bigbud/crates/bigbud-remote-agent/src/workspace/scoped.windows.names.rs) refuses alternate data streams, device names (`COM0`–`COM9`, `LPT0`–`LPT9`, superscript digits, `CONIN$` and `CONOUT$`), trailing dots or spaces, control characters and the 8.3 shape before anything is opened.
  - Roots: only `X:\…` drive-letter paths on a fixed NTFS volume. UNC, device and verbatim forms are refused, as are network, removable, ReFS and FAT volumes.
  - Identity and version: identity is volume serial, 128-bit file ID and creation time. The version adds size, last-write time and change time. Files with more than one hard link or a pending delete are refused. The root and parent are rewalked and compared before and after every read.
  - Creation: an exclusive, unshared `.bigbud-stage-*` file beside the target is marked delete-pending at once. Publication clears the mark, renames the same handle relative to the pinned parent with `ReplaceIfExists = FALSE`, then flushes the file and the parent. **Deviation:** Windows has no unnamed files, so the stage name is briefly visible in a listing. The reserved prefix keeps it out of every scoped and editable path, and the system deletes it if the owner exits.
- **Checks run here:**
  - `cargo clippy` for `x86_64-pc-windows-msvc` and `aarch64-pc-windows-msvc` adds no warnings to the crate's existing 81 Windows-only warnings.
  - The macOS host clippy is clean with `-D warnings`.
  - The 5 name-rule tests pass on the host.
  - Six native NTFS tests ([`scoped.windows.tests.rs`](/Users/youpele/DevWorld/bigbud/crates/bigbud-remote-agent/src/workspace/scoped.windows.tests.rs)) cover exact reads, replacement, case, stream and device aliases, hard links, junctions, symlinks (skipped with a reason without privilege), no-replace publication with a racing writer and stage cleanup, and a moved root. They run only on Windows (W4).
- **Agent side, reachable (2026-12-20, second pass, compile-checked only):**
  - [`scoped.windows.directory.rs`](/Users/youpele/DevWorld/bigbud/crates/bigbud-remote-agent/src/workspace/scoped.windows.directory.rs) lists direct children through `FileFullDirectoryInfo` and opens each child with attribute access only. It also handles metadata discovery (`inspect`) for `C:\…` paths.
  - [`scoped.windows.copy.rs`](/Users/youpele/DevWorld/bigbud/crates/bigbud-remote-agent/src/workspace/scoped.windows.copy.rs) is the copy stream. The stage must stay delete-pending and exactly as long as the verified prefix.
  - The dedicated `--scoped-workspace` stdio owner and the session's read, create, list, copy and metadata handlers now compile and run on Windows. Standard handles must be pipes, lease labels come from `ProcessPrng`, and the platform is reported as `win32`.
  - Identity: the machine is `machine-v1:` over `MachineGuid` and the account is `sid:<user SID>`. The unused `allow(dead_code)` markers are gone, and Windows clippy is back to the crate's existing 81 warnings.
- **Receipts and identity (2026-12-20, third pass, compile-checked only):**
  - The receipt format (slot layout, proofs, v2 ticket names) now lives in one shared module, [`scoped.receipt.proof.rs`](/Users/youpele/DevWorld/bigbud/crates/bigbud-remote-agent/src/workspace/scoped.receipt.proof.rs). The Unix journal uses it unchanged (its 37 receipt tests and the retirement test still pass).
  - [`scoped.windows.receipt.rs`](/Users/youpele/DevWorld/bigbud/crates/bigbud-remote-agent/src/workspace/scoped.windows.receipt.rs) and [`scoped.windows.receipt.v2.rs`](/Users/youpele/DevWorld/bigbud/crates/bigbud-remote-agent/src/workspace/scoped.windows.receipt.v2.rs) port the v1 journal and the v2 slot directory.
    - The configured folder may be owned and changed only by the user, `SYSTEM` and `Administrators`.
    - Every journal entry is created with a protected, owner-only DACL ([`scoped.windows.security.rs`](/Users/youpele/DevWorld/bigbud/crates/bigbud-remote-agent/src/workspace/scoped.windows.security.rs)) and is re-verified on every open.
    - Journal handles refuse delete sharing. Locks are byte-range locks beyond end of file on a fresh handle per transaction, and retired v2 slots are deleted through the verified handle.
    - A stage must still be delete-pending with the claimed size when its claim is checked.
  - The `--ephemeral` and `--scoped-workspace` owners now advertise `workspace.scoped-create` minor 4 on Windows when the journal qualifies. The desktop backend passes `<state>\scoped-publications` on Windows too ([`LocalWorkspaceAgent.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-runtime/Layers/LocalWorkspaceAgent.ts)).
  - Server identity is done (see the machine-ID migration): `machine-v1:` over `MachineGuid` and `sid:` accounts on Windows.
  - The Windows modules no longer carry `allow(dead_code)`. Windows clippy stays at the crate's existing 81 warnings, with none from the new code.
- **Still open in W1:**
  - Nine native NTFS receipt tests ([`scoped.windows.receipt.tests.rs`](/Users/youpele/DevWorld/bigbud/crates/bigbud-remote-agent/src/workspace/scoped.windows.receipt.tests.rs)) are written but have not run. They cover: publish once and remember; durable denial; a torn intent and a torn success never confirm or republish; lock exclusion between handles; a shared folder and an extra journal grant are refused; v2 confirm and retire; a torn v2 slot never confirms or retires; a corrupt v2 guard disables recycling. The W4 job now expects 20 owner tests.
  - Review follow-ups (2026-12-20), applied:
    - Receipt identities use volume and file ID only, because Windows lets anyone with `FILE_WRITE_ATTRIBUTES` rewrite a creation time. That right is also refused on the folder.
    - Folders above the configured one must be owned by the user, `SYSTEM`, `Administrators` or `TrustedInstaller`, and no one else may delete, rename or re-permission them. This is the counterpart of the Unix ancestor walk; adding entries, as on `C:\`, is allowed.
    - Retire deletes with POSIX semantics, so a scanner holding the file cannot leave the name behind. Status reads no longer ask for `DELETE`.
    - The v2 listing fails closed on undecodable names.
    - SID helpers compare owned bytes behind an `unsafe fn` with a stated contract.
    - A failed restore of a stage's delete mark now reports an unknown outcome instead of a denial.
  - Accepted gap: a fixed NTFS RAM disk is not told apart from a durable volume (Unix refuses tmpfs). Pending intents there would not survive a reboot.
  - `ownerAttestation` for Windows stays refused until W4 is green.
  - Subst drives are not distinguished from real volumes.

### W2 status (2026-12-20)

- Server path syntax was already owner-aware from the shared phase. The remaining POSIX joins in [`WorkspacePolicy.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspacePolicy.ts) (instruction-file paths) now use the owner's syntax. Worktree workers still refuse Windows owners outright.
- [`WorkspaceDestination.paths.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceDestination.paths.ts) now refuses 8.3 short-name shapes, `COM0` and `LPT0`, matching the Rust owner. Tests are in [`WorkspaceDestination.paths.windows.test.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceDestination.paths.windows.test.ts).
- Open: the picker and catalog UI for drive-letter paths, and extending the verification-parser gate to Electron Node on Windows after the W3 probe passes on real runners.

### W2. Server and UI

- Windows-aware path contracts, catalog, picker and pins. Display and accept drive-letter paths; never coerce them to POSIX.
- The desktop backend runs in Electron Node mode on Windows. Extend the verification parser gate to the pinned Electron version on Windows, after the W3 confinement probe passes.

### W3. Provider sandbox

- **Mechanism:** an **AppContainer** process with no capabilities (no `internetClient`), inside a **Job object** that kills the process tree on close, forbids breakaway and applies UI restrictions and memory and process limits.
  - Grant the AppContainer SID read and execute on the staged, digest-pinned payload, and full control on a disposable state directory only.
  - Fall back to a restricted token at low integrity only if AppContainer is unavailable, and only after the same probe passes.
- **Network:** AppContainer loopback is blocked by default, and the exemption needs administrator rights, so do not use it. Give the child an inherited named-pipe handle with an in-process forwarder for the model channel.
- **Per provider:** native Windows binaries for Codex, Claude and Copilot, pinned by digest. Pi uses the desktop app's Electron Node, as decided in L1.
- **Tests:** the same probe and operation suites on `windows-2022` (x64) and `windows-11-arm`.

### W3 status (2026-12-20): launcher written, compile-checked only

- **Code:** [`bigbud-windows-sandbox`](/Users/youpele/DevWorld/bigbud/crates/bigbud-windows-sandbox) has the same `run`, `probe` and `probe-child` shape, exit codes and JSON as the Linux launcher. Its only Windows dependency is `windows-sys` 0.61.2, already locked.
  - AppContainer with no capabilities: the profile is named from the state path, and its SID is derived if the profile already exists. The launcher never deletes a profile.
  - Access: the container is granted read and execute on the payload and full access on the state folder. A payload or state folder that is itself a link is refused.
  - Job object:
    - Started suspended and assigned before resume, with kill-on-close and no breakaway.
    - One active process, a 4 GiB default memory limit, die on unhandled exception, and full UI restrictions.
    - A console handler closes the job, and a cancel that arrives early is remembered.
  - Inherited handles: only the standard handles and the model pipe ends.
  - Environment: empty plus an allowlist. Caller values for profile and temp paths, `PATH`, `SystemRoot`/`windir`, `__COMPAT_LAYER`, `COR_*`/`CORECLR_*` and the model variables are refused.
  - Elevation: an elevated launcher is refused with `elevated`, which hosted CI asserts.
  - Model channel: two one-way inherited pipes (`BIGBUD_MODEL_PIPE_IN` and `BIGBUD_MODEL_PIPE_OUT`) relayed to a host named pipe. One duplex handle could deadlock with concurrent reads and writes. **Unmodified providers that expect TCP cannot use this yet.**
- **Probe:** the nine shared expectations; the two Linux-only layer checks do not apply. A denial counts only with the documented code:
  - `ERROR_ACCESS_DENIED` (5) for file checks;
  - `ERROR_NOT_ENOUGH_QUOTA` (1816) when the one-process job limit blocks a shell;
  - `WSAEACCES` (10013) for both the probe's own loopback listener and `1.1.1.1:443`.

  **Deviation:** app packages can read most of `C:\Windows`, so `read-system-file` targets a machine-wide file under `%ProgramData%` instead. A host with no network fails qualification safely.

- **Server:** [`WorkspaceNativeSandbox.probe.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.probe.ts) now holds the probe state, verdict decoding, run and route mapping that Linux and Windows share. [`WorkspaceNativeSandbox.windows.probe.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.windows.probe.ts) probes once at start when `BIGBUD_WINDOWS_SANDBOX_BINARY` is set. The route still refuses every provider (`provider-unqualified`) after a qualified probe until Windows pins exist. A test keeps the Rust and TypeScript expectation lists identical.
- **Checks run here:** launcher fmt; clippy with `-D warnings` on macOS, `x86_64-pc-windows-msvc` and `aarch64-pc-windows-msvc`; 18 host tests. Server: typecheck, 46 workspace-access and fallback test files (325 tests), and the Linux Docker pair again after the shared-probe refactor.
- **Untested risks** (only Windows CI can settle these):
  - the three denial codes;
  - whether a console host started for the child counts against the one-process limit;
  - `Start-Process -Credential` on hosted runners.
- **Still open in W3:**
  - Per-provider Windows pins. The one-process limit also blocks providers that run tools as subprocesses.
- **Restricted-token fallback: not implemented, by decision (2026-12-20).**
  - AppContainer exists on every Windows version the desktop supports (Electron requires Windows 10 or newer).
  - A low-integrity restricted token does not block reads. Restricting SIDs that still load system DLLs must include `Users`, which also grants the probe's `%ProgramData%` target.
  - Such a fallback could therefore never pass the probe honestly. Hosts without AppContainer stay refused and use the project-thread fallback.
- **Packaging (done, Linux and Windows):** desktop artifacts stage the launcher at `<resources>/server/provider-sandbox/bin/` with a size and SHA-256 manifest ([`sandboxLauncher.ts`](/Users/youpele/DevWorld/bigbud/scripts/lib/desktop-artifact/sandboxLauncher.ts) and the shared [`nativeBinaryStaging.ts`](/Users/youpele/DevWorld/bigbud/scripts/lib/desktop-artifact/nativeBinaryStaging.ts)). Linux artifact verification checks it.
  - The packaged desktop clears any inherited `BIGBUD_LINUX_SANDBOX_BINARY` and `BIGBUD_WINDOWS_SANDBOX_BINARY`, then sets only the current platform's variable ([`backendEnv.providerSandbox.ts`](/Users/youpele/DevWorld/bigbud/apps/desktop/src/backend/backendEnv.providerSandbox.ts)).
  - Release and CI workflows and Windows signing coverage of the new `.exe` are not yet checked.

### W4 status (2026-12-20): workflow written, not run

[`windows-workspace-qualification.yml`](/Users/youpele/DevWorld/bigbud/.github/workflows/windows-workspace-qualification.yml) runs on `windows-2022` and `windows-11-arm`:

1. Launcher format, lint and tests.
2. The 20 W1 owner tests (11 owner and name tests plus 9 receipt tests). Developer mode is enabled so the symlink case runs, and any `skipped:` line fails the job.
3. The elevated refusal from the runner's admin account.
4. A disposable standard account that must qualify 9/9.
5. The 7 Windows server tests through a JSON report with no skips.

It has not been dispatched.

### W4. CI

Add jobs next to the existing Windows workflows. They build the agent, run W1 Rust tests, W3 probes and focused server Vitest with a Windows owner and synthetic models. As on Linux, skipped required cases fail the job.

## Phase M: remaining macOS gaps

- Intel macOS: pin x64 binaries and Seatbelt profiles, then run the same probe. A hosted `macos-15` runner is arm64; Intel needs `macos-13` or a self-hosted machine.
- Hosted macOS CI for the provider tests: Seatbelt is expected to work on hosted macOS VMs, but this must be verified. Docker is not available there. _Decision (2026-12-20): a self-hosted Apple silicon runner is acceptable_ for mixed provider + Linux-owner cases. Its jobs need disposable state per run, no stored provider credentials, loopback-only model fixtures, and cleanup of images and containers. They run only by explicit workflow dispatch or on trusted branches, never on pull requests from forks.
- The signed release app: one manual restart and reconnect pass.

### Phase M status (2026-12-20): Intel pinned, awaiting its qualification run

- **Pin:** [`WorkspaceNativeSandbox.darwin.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceNativeSandbox.darwin.ts) accepts a thin Mach-O executable for the backend's own architecture only (`arm64` or `x64`). An arm64 backend never pins an x64 binary to run under Rosetta, and the reverse. The Seatbelt profile is architecture-neutral and unchanged.
  - Codex resolves `codex-darwin-x64` (`vendor/x86_64-apple-darwin/codex/codex`) on Intel ([`codexAppServerManager.isolation.binary.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/codex/codexAppServerManager.isolation.binary.ts)).
- **Gate:** only `qualifiedDarwinArches` (`arm64` today) is offered. Intel reports `platform-unsupported`, saying it awaits its qualification run, and the verification parser stays refused there. Adding `"x64"` is the one-line change once the Intel job below is green.
- **CI:** [`macos-workspace-qualification.yml`](/Users/youpele/DevWorld/bigbud/.github/workflows/macos-workspace-qualification.yml) runs on hosted `macos-15` (arm64) and `macos-15-intel`.
  - It builds the agent, installs pinned Codex 0.177.4, Claude 2.1.353 and Copilot 1.0.69 into a disposable folder, and runs the six Seatbelt suites against the real binaries with synthetic loopback models.
  - It requires exactly 20 passed and no skips. It runs only on `main` or by dispatch, and has not run yet.
  - Hosted runners replace the self-hosted machine for the provider-only cases. A self-hosted Apple silicon runner is still the plan for mixed provider and Linux-owner cases, which need Docker.
- **Evidence here (Apple silicon only):** the same 20 tests pass against the installed binaries with nothing skipped. This Mac has no Rosetta, so x64 could not be run locally; an x64 header test covers the pin.
- **Open:** the Intel run, then `"x64"` in `qualifiedDarwinArches`. Also the signed release app's manual restart and reconnect pass.

## Fallback: create a thread in the target project

This changes the product contract line “Never delegate because it is convenient or the direct route failed”. The exception applies **only** in the narrow case defined here. Explicit-only delegation still holds for every other assignment.

### When it applies

All of the following must be true:

1. The user made a clear request for work in another **registered** project, on this computer or a saved trusted host.
2. Authorization succeeded: the target, the operations and the user's intent are unambiguous, and no restriction forbids the work.
3. The direct route is **unavailable for a capability reason**. That means the platform, provider sandbox or owner capability is not qualified on this host, or the probe failed. The reason is recorded as a typed code.

### When it never applies

- Ambiguity: ask the question instead.
- Authorization refusal, revocation, changed identity, a stale version or a conflict.
- An offline owner: suspend and reconnect, as today.
- The user said to do it here, or not to create a thread.
- An unregistered folder or file: explain, and offer to add it as a project. Never register it automatically.
- Transfers between two projects (both endpoints are needed), moves and deletions.
- Requests made from inside a fallback thread: no recursion.

### What it does

- **Exactly one ordinary thread per task and target project.** It reuses the assignment-slot reservation and durable outbox ([`ThreadAssignmentSlots.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/orchestration-tools/ThreadAssignmentSlots.ts)). A retry, restart or duplicate invocation returns the same thread, and a mismatched payload is refused.
- **The child works in its own home,** so it needs no cross-workspace boundary.
  - It uses the target project's own provider, model, checkout and instructions, through the existing child-creation path ([`ThreadOrchestrationTools.createThread.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/orchestration-tools/ThreadOrchestrationTools.createThread.ts)).
  - Its runtime mode is never more permissive than the parent's.
  - It receives the user's verbatim clause for that project and any attachments that belong to that project. It receives no other history, no credentials, and no authority over other projects.
- **Visible notice:** the parent shows an inline notice naming the project, the host, the reason code and a link to the new thread, for example “Direct access isn't available on Windows yet, so this was started in a new thread in Wordsmith.” This needs no second confirmation, because the clear request was the authorization. Existing project approvals still apply inside the child.
- **Result:** the parent watches the child and receives an inert report through the existing report path. Cancelling or revoking the parent task cancels the child's pending start. Work already done is never undone.
- **Limits:** at most 4 fallback threads per user turn. Requests with more targets get one question listing them.
- **Setting:** `workspaceFallbackThreads` (Settings → AI → Delegated threads, “Start threads in projects this thread cannot reach”), on by default, server-side. Disabling it restores the strict behaviour (explain and stop). `BIGBUD_DISABLE_WORKSPACE_ACCESS=1` disables the fallback too.

### Implemented (2026-12-20, first slice)

The fallback runs in [`ProviderCommandReactorSessionOps.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/orchestration/Layers/ProviderCommandReactorSessionOps.ts) for a turn that did not get an isolated session, before any provider session starts. It uses [`WorkspaceFallback.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceFallback.ts), [`WorkspaceFallback.logic.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceFallback.logic.ts) and [`WorkspaceFallback.authority.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceFallback.authority.ts).

- **Trigger:**
  - The single verified user segment of the turn is parsed by the existing deterministic parser.
  - Every clause must name exactly one project, and each name must match exactly one available registered project on this computer by title (case-insensitive), from a search that wasn't truncated. That project can't be the thread's own.
  - Every name is resolved before the limit of 4 is applied, so the “too many” question only lists real projects.
  - Anything else keeps today's behaviour.
- **Never on:**
  - paths, hosts other than this computer, worktrees;
  - copy and move clauses, recipients;
  - attachments or path references;
  - delegated child threads, archived or deleted threads;
  - opt-out phrasing (“here”, “directly”, “in this thread”, “don't create a thread”, “without a thread”).
- **Same-host full access:** a full-access session whose runtime host is the target's host keeps today's behaviour, because it already reaches that project.
- **Only a fallback:** where `workspaceIsolationSupport` in [`WorkspaceRouteSupport.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceRouteSupport.ts) reports the direct route as qualified for the thread's provider (today: Apple silicon macOS with Codex, Claude, Copilot or Pi), nothing changes; the user selects isolation for the thread instead.
- **Reason code:** the support query's typed reason (`platform-unsupported` on Intel macOS, Linux and Windows today), or `provider-unqualified` for providers without an isolated route. `sandbox-probe-failed` and `owner-capability-missing` are defined but not produced until the probes and owner checks run; `session-not-isolated` never triggers the fallback.
- **Creation:**
  - One `create_thread` call per project through the existing path, watched for completion. The invocation key is `workspace-fallback:<turn-start event>:<project>`, so a replay returns the same thread.
  - The cross-project confirmation is skipped only by a server-minted authority value bound to the calling thread and the target project, which tool arguments cannot carry.
  - Each start appends a `workspace.fallback.started` activity with the project, child and reason; it is the hook for the CI zero-activation assertion.
- **Parent turn:** never sent to the provider. It is answered with a server-authored notice naming each started thread and each project whose thread could not start. If the turn changed before the notice could be published, a warning is logged and the started threads still report back through their watches.

Deviations from the design above, to revisit:

- Idempotency uses the existing delegation records, not assignment slots.
- The child inherits the parent's model and runtime mode, as `create_thread` does, rather than a target-project default.
- Creation is synchronous, so there is no pending start to cancel.
- Projects on saved trusted hosts, attachments and the “offer to add as a project” step are not covered yet; those cases keep today's behaviour.
- Capability failures inside an already isolated session do not trigger the fallback yet.

Verification: focused tests [`WorkspaceFallback.test.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceFallback.test.ts), [`WorkspaceFallback.logic.test.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceFallback.logic.test.ts), [`WorkspaceFallback.authority.test.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/workspace-access/WorkspaceFallback.authority.test.ts) and [`ProviderCommandReactorSessionOps.workspaceFallback.test.ts`](/Users/youpele/DevWorld/bigbud/apps/server/src/orchestration/Layers/ProviderCommandReactorSessionOps.workspaceFallback.test.ts).

### Keeping the fallback honest

- Every fallback records its reason code. The qualification matrix lists fallback-served cells separately and never as supported.
- Each platform phase ends only when its cells serve the direct route without the fallback. CI asserts **zero** fallback activations in the qualified suites.
- A regression that silently starts using the fallback on an already-qualified platform fails CI.

### Fallback tests

- Each reason code creates exactly one child in the right project with the parent's runtime mode cap.
- Excluded cases create zero children: ambiguity, refusal, revocation, offline, unregistered folders, transfers, recursion and an explicit “do it here”.
- Restart between reservation and start, duplicate invocations, cancellation and revocation, the per-turn limit, the disabled setting, and report delivery.
- From both Chats and a project, on each platform where the direct route is still unavailable.

## Order and gates

1. **Shared contract and fallback** (server-only; macOS unchanged). Gate: existing focused suites pass unchanged, plus the fallback tests.
2. **L1–L3 Linux.** Gate: green Linux CI with zero required skips and zero fallback activations for qualified cells, plus one real SSH host run.
3. **W1–W2 Windows owner.** Gate: native Windows CI for the owner and server paths.
4. **W3–W4 Windows provider sandbox.** Gate: probe and operation suites green on x64 and arm64.
5. **Phase M and release.** Run the plan's manual end-to-end pass on macOS, Windows and Linux (CachyOS and Ubuntu), from Chats and a project: duplicate-name question, remote edit, disconnect, reconcile once, related correction, revoke, unrelated home unchanged. Repeat for workers, transfers and one fallback case per remaining reason code.

Each phase keeps the existing rules: focused checks only, 400-line code files, crate-scoped Rust checks, and no workflow dispatch, commit or push without fresh approval.

## Decisions (2026-12-20)

1. **Pi runtime:** the desktop app's Electron Node, on all platforms (see L1).
2. **Restricted user namespaces on Linux:** a documented administrator opt-in, with the fallback whenever the probe fails (see L1).
3. **CI:** a self-hosted Apple silicon runner is acceptable for mixed provider + Linux-owner cases (see phase M).
