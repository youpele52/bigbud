//! Windows provider sandbox launcher and its qualification probe.
//!
//! The launcher runs one approved program from a staged payload directory with a
//! disposable writable state directory. It mirrors `bigbud-linux-sandbox`: the
//! same `run`, `probe` and `probe-child` modes, exit 125 with a typed JSON reason
//! on stderr for any setup refusal, and a probe verdict that is qualified only
//! when every expectation matched. Any layer that cannot be set up is a refusal,
//! never a weaker launch.
//!
//! Layers, all applied before the program's first instruction runs:
//!
//! - **AppContainer** with no capabilities (no `internetClient`, no
//!   `privateNetworkClientServer`). The profile name is `bigbud.sandbox.<digest
//!   of the state path>` unless the caller passes `--profile`, so separate state
//!   directories get separate container SIDs. Profiles are created when missing
//!   and never deleted: a concurrent launch may be using the same profile.
//! - **ACLs**: the container SID gets read and execute on the payload and full
//!   control on the state directory, as inheritable ACEs. Nothing else is
//!   granted; every other location is reachable only where Windows already
//!   grants `ALL APPLICATION PACKAGES` (most of `%SystemRoot%`).
//! - **Job object** assigned while the process is still suspended: kill on job
//!   close, no breakaway, one active process (so the program cannot spawn
//!   anything, a shell included), a per-process memory limit, die on unhandled
//!   exception, and UI restrictions (desktop, display settings, exit Windows,
//!   global atoms, USER handles, clipboard read and write, system parameters).
//!   Cancel (Ctrl-C, Ctrl-Break, console close, logoff, shutdown) terminates and
//!   closes the job; if the launcher dies, the kernel closes the job handle and
//!   the whole tree dies with it.
//! - **Handles**: only the standard handles and the two model-channel pipe ends
//!   are inheritable (`PROC_THREAD_ATTRIBUTE_HANDLE_LIST`).
//! - **Environment**: empty plus an allowlist. `PATH` is the payload; `HOME`,
//!   `USERPROFILE`, `TEMP`, `TMP`, `APPDATA` and `LOCALAPPDATA` are inside the
//!   state directory; `SystemRoot` and `windir` come from the real Windows
//!   directory because the loader needs them. Callers cannot override any of
//!   those, the model-channel variables, `__COMPAT_LAYER`, or `COR_*` and
//!   `CORECLR_*` profiler hooks (the Windows analogue of `LD_PRELOAD`).
//! - **Elevation**: an elevated launcher is refused, as the Linux one refuses root.
//!
//! **Model channel.** AppContainer loopback is blocked and the exemption needs an
//! administrator, so it is not used. The launcher connects to the caller's host
//! named pipe (`--model-pipe \\.\pipe\<name>`) and gives the child two inherited
//! anonymous pipe ends, numbered in `BIGBUD_MODEL_PIPE_IN` (child reads) and
//! `BIGBUD_MODEL_PIPE_OUT` (child writes). Two one-way pipes avoid the
//! serialisation of concurrent reads and writes on one synchronous handle. There
//! is exactly one stream per launch, so forwarding concurrency is capped at one
//! host connection (two copy threads).
//!
//! **Known gaps** (also listed in the plan):
//!
//! - Unmodified providers that expect a TCP model endpoint cannot use this
//!   channel yet; per-provider pins and adapters are an open item.
//! - One active process means providers that run tools as subprocesses cannot
//!   work under this profile; widening it needs a separate qualified profile.
//! - The restricted-token, low-integrity fallback named in the plan is not
//!   implemented; hosts without AppContainer support are refused.
//! - Never run on Windows from this repository's development host: the code is
//!   compile-checked for `x86_64-pc-windows-msvc` and `aarch64-pc-windows-msvc`
//!   only. The probe on `windows-2022` and `windows-11-arm` is the evidence.

pub mod error;
pub mod plan;
pub mod probe;
pub mod spec;

#[cfg(windows)]
pub mod windows;

#[cfg(test)]
#[path = "spec.tests.rs"]
mod spec_tests;

#[cfg(test)]
#[path = "plan.tests.rs"]
mod plan_tests;
