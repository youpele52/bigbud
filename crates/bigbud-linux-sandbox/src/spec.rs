//! Command-line contract for the launcher. Every value is untrusted until it is
//! validated here; nothing below this module re-parses arguments.

use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};

use crate::error::SpecError;

/// Inside the sandbox the staged payload is always here, read-only.
pub const PAYLOAD_DIR: &str = "/payload";
/// Inside the sandbox the disposable state directory is always here, writable.
pub const STATE_DIR: &str = "/state";
/// Device nodes bound into the sandbox. Nothing else under `/dev` exists.
pub const DEVICES: [&str; 4] = ["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom"];
/// The launcher executable name inside a probe payload.
pub const LAUNCHER_NAME: &str = "bigbud-linux-sandbox";

const MAX_LIST: usize = 64;
const RESERVED_ENV: [&str; 3] = ["HOME", "TMPDIR", "PATH"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadOnlyBind {
    pub host: PathBuf,
    pub inside: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Limits {
    /// Always set: an unbounded agent could exhaust the host's processes.
    /// Threads count too, so runtimes need headroom.
    pub max_processes: u64,
    pub max_open_files: u64,
    pub max_file_bytes: Option<u64>,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_processes: 1024,
            max_open_files: 1024,
            max_file_bytes: None,
        }
    }
}

/// One sandboxed launch. Host paths are absolute and normalized.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxSpec {
    /// Host directory mounted read-only at [`PAYLOAD_DIR`].
    pub payload: PathBuf,
    /// Host directory owned by the launcher: `root/` is the mount point of the
    /// new root and `data/` is mounted writable at [`STATE_DIR`].
    pub state: PathBuf,
    /// Host Unix socket forwarded to `127.0.0.1:<port>` inside, if any.
    pub model_socket: Option<PathBuf>,
    pub model_port: Option<u16>,
    pub read_only: Vec<ReadOnlyBind>,
    pub env: Vec<(String, String)>,
    pub limits: Limits,
    /// Absolute path inside the sandbox, always beneath [`PAYLOAD_DIR`].
    pub program: PathBuf,
    pub args: Vec<OsString>,
}

/// Host paths a qualification probe must prove unreachable. Each must exist on
/// the host, so a denial cannot be explained by a missing file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbeTargets {
    pub sibling: PathBuf,
    pub agents: PathBuf,
    pub home: PathBuf,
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
        model_port: u16,
        /// A live host process outside the sandbox (the probe's echo server),
        /// which the sandbox's procfs must not show.
        host_pid: u32,
    },
}

pub fn parse(args: Vec<OsString>) -> Result<Command, SpecError> {
    let mut args = args.into_iter();
    let mode = args.next().ok_or(SpecError::Usage("missing mode"))?;
    let (options, rest) = split_options(args)?;
    match mode.to_str() {
        Some("run") => {
            let spec = sandbox(&options, rest)?;
            if spec.model_socket.is_some() != spec.model_port.is_some() {
                return Err(SpecError::Usage(
                    "--model-socket and --model-port go together",
                ));
            }
            Ok(Command::Run(spec))
        }
        Some("probe") => {
            if !rest.is_empty() {
                return Err(SpecError::Usage("probe takes no program"));
            }
            let targets = targets(&options)?;
            let port = port(&options)?.ok_or(SpecError::Usage("probe needs --model-port"))?;
            // The probe serves its own echo channel; a caller-supplied socket is refused.
            if one(&options, "--model-socket")?.is_some() {
                return Err(SpecError::Usage("probe serves its own model channel"));
            }
            let mut spec = sandbox(
                &options,
                vec![OsString::from(format!("{PAYLOAD_DIR}/{LAUNCHER_NAME}"))],
            )?;
            spec.args = probe_child_args(&targets, port);
            Ok(Command::Probe { spec, targets })
        }
        Some("probe-child") => {
            let port = port(&options)?.ok_or(SpecError::Usage("probe-child needs --model-port"))?;
            let host_pid = number(&options, "--host-pid")?
                .and_then(|pid| u32::try_from(pid).ok())
                .filter(|pid| *pid > 1)
                .ok_or(SpecError::Usage("probe-child needs --host-pid above 1"))?;
            Ok(Command::ProbeChild {
                targets: targets(&options)?,
                model_port: port,
                host_pid,
            })
        }
        _ => Err(SpecError::Usage("mode must be run, probe or probe-child")),
    }
}

fn probe_child_args(targets: &ProbeTargets, port: u16) -> Vec<OsString> {
    let mut args: Vec<OsString> = vec!["probe-child".into()];
    for (flag, value) in [
        ("--sibling", &targets.sibling),
        ("--agents", &targets.agents),
        ("--home", &targets.home),
    ] {
        args.push(flag.into());
        args.push(value.clone().into_os_string());
    }
    args.push("--model-port".into());
    args.push(port.to_string().into());
    args
}

type Options = Vec<(String, OsString)>;

fn split_options(
    mut args: impl Iterator<Item = OsString>,
) -> Result<(Options, Vec<OsString>), SpecError> {
    let mut options = Vec::new();
    while let Some(arg) = args.next() {
        let Some(flag) = arg.to_str() else {
            return Err(SpecError::Usage("non-UTF-8 flag"));
        };
        if flag == "--" {
            return Ok((options, args.collect()));
        }
        if !flag.starts_with("--") {
            return Err(SpecError::Usage("unexpected positional argument"));
        }
        let value = args.next().ok_or(SpecError::Usage("flag without value"))?;
        if options.len() >= MAX_LIST * 3 {
            return Err(SpecError::Usage("too many flags"));
        }
        options.push((flag.to_owned(), value));
    }
    Ok((options, Vec::new()))
}

fn all<'a>(options: &'a Options, flag: &'a str) -> impl Iterator<Item = &'a OsString> + 'a {
    options
        .iter()
        .filter(move |(name, _)| name == flag)
        .map(|(_, value)| value)
}

fn one<'a>(options: &'a Options, flag: &'static str) -> Result<Option<&'a OsString>, SpecError> {
    let mut values = all(options, flag);
    let first = values.next();
    if values.next().is_some() {
        return Err(SpecError::Duplicate(flag));
    }
    Ok(first)
}

fn required_path(options: &Options, flag: &'static str) -> Result<PathBuf, SpecError> {
    let value = one(options, flag)?.ok_or(SpecError::Missing(flag))?;
    absolute(Path::new(value), flag)
}

fn number(options: &Options, flag: &'static str) -> Result<Option<u64>, SpecError> {
    one(options, flag)?
        .map(|value| {
            value
                .to_str()
                .and_then(|text| text.parse::<u64>().ok())
                .ok_or(SpecError::Invalid(flag))
        })
        .transpose()
}

fn port(options: &Options) -> Result<Option<u16>, SpecError> {
    match number(options, "--model-port")? {
        None => Ok(None),
        Some(port) => u16::try_from(port)
            .ok()
            .filter(|port| *port != 0)
            .map(Some)
            .ok_or(SpecError::Invalid("--model-port")),
    }
}

/// Absolute, no `..`, no `.`, no NUL, no trailing separator games.
pub fn absolute(path: &Path, flag: &'static str) -> Result<PathBuf, SpecError> {
    let bytes = path.as_os_str().as_encoded_bytes();
    if !path.is_absolute() || bytes.contains(&0) || bytes.len() > 4096 {
        return Err(SpecError::Invalid(flag));
    }
    let mut normal = PathBuf::from("/");
    for component in path.components() {
        match component {
            Component::RootDir => {}
            Component::Normal(part) => normal.push(part),
            Component::CurDir | Component::ParentDir | Component::Prefix(_) => {
                return Err(SpecError::Invalid(flag));
            }
        }
    }
    Ok(normal)
}

fn targets(options: &Options) -> Result<ProbeTargets, SpecError> {
    Ok(ProbeTargets {
        sibling: required_path(options, "--sibling")?,
        agents: required_path(options, "--agents")?,
        home: required_path(options, "--home")?,
    })
}

fn sandbox(options: &Options, rest: Vec<OsString>) -> Result<SandboxSpec, SpecError> {
    let mut rest = rest.into_iter();
    let program = rest
        .next()
        .ok_or(SpecError::Usage("missing program after --"))?;
    let program = absolute(Path::new(&program), "program")?;
    if !program.starts_with(PAYLOAD_DIR) || program == Path::new(PAYLOAD_DIR) {
        return Err(SpecError::Invalid("program"));
    }
    let model_socket = one(options, "--model-socket")?
        .map(|value| absolute(Path::new(value), "--model-socket"))
        .transpose()?;
    let model_port = port(options)?;
    Ok(SandboxSpec {
        payload: required_path(options, "--payload")?,
        state: required_path(options, "--state")?,
        model_socket,
        model_port,
        read_only: read_only(options)?,
        env: env(options)?,
        limits: Limits {
            max_processes: number(options, "--max-processes")?
                .unwrap_or(Limits::default().max_processes),
            max_open_files: number(options, "--max-open-files")?
                .unwrap_or(Limits::default().max_open_files),
            max_file_bytes: number(options, "--max-file-bytes")?,
        },
        program,
        args: rest.collect(),
    })
}

fn read_only(options: &Options) -> Result<Vec<ReadOnlyBind>, SpecError> {
    let binds = all(options, "--ro-bind").map(|value| {
        let text = value.to_str().ok_or(SpecError::Invalid("--ro-bind"))?;
        let (host, inside) = text
            .split_once('=')
            .ok_or(SpecError::Invalid("--ro-bind"))?;
        let inside = absolute(Path::new(inside), "--ro-bind")?;
        let reserved = [PAYLOAD_DIR, STATE_DIR, "/dev", "/proc", "/sys"];
        if inside == Path::new("/")
            || reserved
                .iter()
                .any(|dir| inside.starts_with(dir) || Path::new(dir).starts_with(&inside))
        {
            return Err(SpecError::Invalid("--ro-bind"));
        }
        Ok(ReadOnlyBind {
            host: absolute(Path::new(host), "--ro-bind")?,
            inside,
        })
    });
    let binds: Vec<_> = binds.collect::<Result<_, _>>()?;
    if binds.len() > MAX_LIST {
        return Err(SpecError::Invalid("--ro-bind"));
    }
    Ok(binds)
}

fn env(options: &Options) -> Result<Vec<(String, String)>, SpecError> {
    let pairs: Vec<_> = all(options, "--env")
        .map(|value| {
            let text = value.to_str().ok_or(SpecError::Invalid("--env"))?;
            let (key, value) = text.split_once('=').ok_or(SpecError::Invalid("--env"))?;
            let valid_key = !key.is_empty()
                && key
                    .bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
                && !key.as_bytes().first().is_some_and(u8::is_ascii_digit);
            // The loader must never be steered from the writable state directory.
            if !valid_key
                || key.starts_with("LD_")
                || RESERVED_ENV.contains(&key)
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
