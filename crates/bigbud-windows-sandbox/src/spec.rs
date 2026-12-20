//! Command-line contract for the launcher. Every value is untrusted until it is
//! validated here; nothing below this module re-parses arguments. Paths are kept
//! as canonical strings so the contract is identical (and tested) on every host.

use std::ffi::OsString;

use crate::error::SpecError;

#[path = "spec.paths.rs"]
pub mod paths;

/// The launcher executable name inside a probe payload.
pub const LAUNCHER_NAME: &str = "bigbud-windows-sandbox.exe";
/// The child's model channel: inherited pipe handle values, in decimal.
pub const MODEL_PIPE_IN_ENV: &str = "BIGBUD_MODEL_PIPE_IN";
pub const MODEL_PIPE_OUT_ENV: &str = "BIGBUD_MODEL_PIPE_OUT";

const MAX_LIST: usize = 64;
const MIN_MEMORY_BYTES: u64 = 16 * 1024 * 1024;
/// Names the launcher owns or that steer loading (compared upper-case).
const RESERVED_ENV: [&str; 12] = [
    "PATH",
    "USERPROFILE",
    "HOME",
    "TEMP",
    "TMP",
    "APPDATA",
    "LOCALAPPDATA",
    "SYSTEMROOT",
    "WINDIR",
    "__COMPAT_LAYER",
    MODEL_PIPE_IN_ENV,
    MODEL_PIPE_OUT_ENV,
];
/// .NET profiler hooks load arbitrary DLLs, like `LD_PRELOAD`.
const RESERVED_ENV_PREFIXES: [&str; 2] = ["COR_", "CORECLR_"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Limits {
    /// Per-process committed memory limit enforced by the job.
    pub max_memory_bytes: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_memory_bytes: 4 * 1024 * 1024 * 1024,
        }
    }
}

/// One sandboxed launch. Paths are canonical drive-absolute strings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxSpec {
    /// Read and execute for the container; the program lives here.
    pub payload: String,
    /// Full control for the container; home, temp and app data live here.
    pub state: String,
    /// AppContainer profile name (given or derived from `state`).
    pub profile: String,
    /// Host named pipe the model channel is forwarded to, if any.
    pub model_pipe: Option<String>,
    pub env: Vec<(String, String)>,
    pub limits: Limits,
    /// Relative to `payload`, always ending in `.exe`.
    pub program: String,
    pub args: Vec<String>,
}

/// Host paths a qualification probe must prove unreachable. Each must exist on
/// the host, so a denial cannot be explained by a missing file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbeTargets {
    pub sibling: String,
    pub agents: String,
    pub home: String,
    /// A machine-wide file outside `%SystemRoot%` that standard users can read
    /// and app packages cannot; see `probe::checks`.
    pub system_file: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Run(SandboxSpec),
    Probe {
        spec: SandboxSpec,
        targets: ProbeTargets,
    },
    ProbeChild {
        targets: ProbeTargets,
        payload: String,
        state: String,
        loopback_port: u16,
        /// Whether the unsandboxed launcher reached the public target first; only then may a
        /// timeout to it inside the container count as a denial.
        public_reachable: bool,
    },
}

pub fn parse(args: Vec<OsString>) -> Result<Command, SpecError> {
    let mut args = args.into_iter();
    let mode = args.next().ok_or(SpecError::Usage("missing mode"))?;
    let (options, rest) = split_options(args)?;
    match mode.to_str() {
        Some("run") => Ok(Command::Run(sandbox(&options, rest)?)),
        Some("probe") => {
            if !rest.is_empty() {
                return Err(SpecError::Usage("probe takes no program"));
            }
            // The probe serves its own model channel; a caller-supplied one is refused.
            if one(&options, "--model-pipe")?.is_some() {
                return Err(SpecError::Usage("probe serves its own model channel"));
            }
            let targets = targets(&options)?;
            // Arguments are completed by the probe once its loopback port is known.
            let spec = sandbox(&options, vec![LAUNCHER_NAME.to_owned()])?;
            Ok(Command::Probe { spec, targets })
        }
        Some("probe-child") => Ok(Command::ProbeChild {
            targets: targets(&options)?,
            payload: required_path(&options, "--payload")?,
            state: required_path(&options, "--state")?,
            loopback_port: port(&options)?,
            public_reachable: match one(&options, "--public-reachable")?.map(String::as_str) {
                Some("yes") => true,
                Some("no") => false,
                Some(_) => return Err(SpecError::Invalid("--public-reachable")),
                None => return Err(SpecError::Missing("--public-reachable")),
            },
        }),
        _ => Err(SpecError::Usage("mode must be run, probe or probe-child")),
    }
}

/// The program arguments the probe passes to its staged copy.
pub fn probe_child_args(
    spec: &SandboxSpec,
    targets: &ProbeTargets,
    port: u16,
    public_reachable: bool,
) -> Vec<String> {
    let mut args = vec!["probe-child".to_owned()];
    for (flag, value) in [
        ("--payload", &spec.payload),
        ("--state", &spec.state),
        ("--sibling", &targets.sibling),
        ("--agents", &targets.agents),
        ("--home", &targets.home),
        ("--system-file", &targets.system_file),
    ] {
        args.push(flag.to_owned());
        args.push(value.clone());
    }
    args.push("--loopback-port".to_owned());
    args.push(port.to_string());
    args.push("--public-reachable".to_owned());
    args.push(if public_reachable { "yes" } else { "no" }.to_owned());
    args
}

type Options = Vec<(String, String)>;

fn utf8(value: OsString, what: &'static str) -> Result<String, SpecError> {
    value.into_string().map_err(|_| SpecError::Invalid(what))
}

fn split_options(
    mut args: impl Iterator<Item = OsString>,
) -> Result<(Options, Vec<String>), SpecError> {
    let mut options = Vec::new();
    while let Some(arg) = args.next() {
        let flag = utf8(arg, "flag")?;
        if flag == "--" {
            let rest = args
                .map(|arg| utf8(arg, "argument"))
                .collect::<Result<Vec<_>, _>>()?;
            if rest.iter().any(|arg| arg.contains('\0')) || rest.len() > MAX_LIST * 4 {
                return Err(SpecError::Invalid("argument"));
            }
            return Ok((options, rest));
        }
        if !flag.starts_with("--") {
            return Err(SpecError::Usage("unexpected positional argument"));
        }
        let value = args.next().ok_or(SpecError::Usage("flag without value"))?;
        if options.len() >= MAX_LIST * 3 {
            return Err(SpecError::Usage("too many flags"));
        }
        options.push((flag, utf8(value, "flag value")?));
    }
    Ok((options, Vec::new()))
}

fn all<'a>(options: &'a Options, flag: &'a str) -> impl Iterator<Item = &'a String> + 'a {
    options
        .iter()
        .filter(move |(name, _)| name == flag)
        .map(|(_, value)| value)
}

fn one<'a>(options: &'a Options, flag: &'static str) -> Result<Option<&'a String>, SpecError> {
    let mut values = all(options, flag);
    let first = values.next();
    if values.next().is_some() {
        return Err(SpecError::Duplicate(flag));
    }
    Ok(first)
}

fn required_path(options: &Options, flag: &'static str) -> Result<String, SpecError> {
    paths::absolute(one(options, flag)?.ok_or(SpecError::Missing(flag))?, flag)
}

fn port(options: &Options) -> Result<u16, SpecError> {
    one(options, "--loopback-port")?
        .ok_or(SpecError::Missing("--loopback-port"))?
        .parse::<u16>()
        .ok()
        .filter(|port| *port != 0)
        .ok_or(SpecError::Invalid("--loopback-port"))
}

fn targets(options: &Options) -> Result<ProbeTargets, SpecError> {
    Ok(ProbeTargets {
        sibling: required_path(options, "--sibling")?,
        agents: required_path(options, "--agents")?,
        home: required_path(options, "--home")?,
        system_file: required_path(options, "--system-file")?,
    })
}

fn memory(options: &Options) -> Result<u64, SpecError> {
    match one(options, "--max-memory-bytes")? {
        None => Ok(Limits::default().max_memory_bytes),
        Some(text) => text
            .parse::<u64>()
            .ok()
            .filter(|bytes| *bytes >= MIN_MEMORY_BYTES)
            .ok_or(SpecError::Invalid("--max-memory-bytes")),
    }
}

fn sandbox(options: &Options, rest: Vec<String>) -> Result<SandboxSpec, SpecError> {
    let mut rest = rest.into_iter();
    let program = rest
        .next()
        .ok_or(SpecError::Usage("missing program after --"))?;
    let payload = required_path(options, "--payload")?;
    let state = required_path(options, "--state")?;
    // Overlap would let the container write its own program or read its state as code.
    if paths::within(&payload, &state) || paths::within(&state, &payload) {
        return Err(SpecError::Usage("--payload and --state must not overlap"));
    }
    let profile = match one(options, "--profile")? {
        Some(name) => paths::profile_name(name)?,
        None => paths::derived_profile(&state),
    };
    Ok(SandboxSpec {
        model_pipe: one(options, "--model-pipe")?
            .map(|name| paths::pipe_name(name))
            .transpose()?,
        env: env(options)?,
        limits: Limits {
            max_memory_bytes: memory(options)?,
        },
        program: paths::payload_program(&program)?,
        args: rest.collect(),
        payload,
        state,
        profile,
    })
}

fn env(options: &Options) -> Result<Vec<(String, String)>, SpecError> {
    let pairs: Vec<_> = all(options, "--env")
        .map(|text| {
            let (key, value) = text.split_once('=').ok_or(SpecError::Invalid("--env"))?;
            let valid_key = !key.is_empty()
                && key
                    .bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
                && !key.as_bytes().first().is_some_and(u8::is_ascii_digit);
            if !valid_key
                || RESERVED_ENV.contains(&key)
                || RESERVED_ENV_PREFIXES
                    .iter()
                    .any(|prefix| key.starts_with(prefix))
                || value.contains('\0')
            {
                return Err(SpecError::Invalid("--env"));
            }
            Ok((key.to_owned(), value.to_owned()))
        })
        .collect::<Result<_, _>>()?;
    if pairs.len() > MAX_LIST {
        return Err(SpecError::Invalid("--env"));
    }
    Ok(pairs)
}
