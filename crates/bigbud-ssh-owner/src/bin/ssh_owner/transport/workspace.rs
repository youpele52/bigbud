pub(in super::super) mod create;
pub(super) mod cwd;
pub(super) mod directory;
pub(super) mod directory_ops;
pub(crate) mod entry_ops;
mod full_read;
pub(super) mod git;
pub(super) mod index;
pub(crate) mod patch_recipe;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod readiness;
mod relative;
pub(super) mod search;
pub(super) mod snapshot;
pub(super) mod staged_write;
mod transfer_stage_path;
pub(super) mod write;

use super::{ErrorCode, Transport, process, ssh_failure, v1};
use crate::workspace_root::is_normal_absolute;
use sha2::{Digest, Sha256};
use std::path::Path;
use std::time::{Duration, Instant};
use v1::workspace_read::Read as Selection;

pub(super) use relative::Relative;

const READ_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_PATH_BYTES: usize = 4096;
const PREVIEW_LIMIT: usize = 5 * 1024 * 1024;
const RANGE_LIMIT: u32 = 512 * 1024;
const MAX_SAFE_OFFSET: u64 = (1 << 53) - 1;
const MARKER: &[u8] = b"BIGBUD_WORKSPACE_FILE_V1 ";
// u64 decimal, the preview's " <file><folder>" write flags, and LF.
const HEADER_LIMIT: usize = MARKER.len() + 20 + 3 + 1;

// Paths are validated as POSIX components before launch and only passed as
// quoted positional arguments. This proof rejects static symlinks, including
// the trusted root's ancestors; it does not defend against remote path races.
// The root `/` contributes no component, so `/` + `etc` walks `/etc`, not `//etc`.
const PATH_WALK: &str = r#"
PATH=/usr/bin:/bin
LC_ALL=C
export PATH LC_ALL
rest=${1#/}
if [ -n "$2" ]; then rest=${rest:+$rest/}$2; fi
target=
while :; do
  target=$target/${rest%%/*}
  [ ! -L "$target" ] || exit 3
  case "$rest" in
    */*) [ -d "$target" ] || exit 3; rest=${rest#*/} ;;
    *) break ;;
  esac
done
"#;

const RANGE_SCRIPT: &str = include_str!("workspace/read_range.sh");
const PREVIEW_SCRIPT: &str = r#"
[ -f "$target" ] || exit 3
size=$(wc -c < "$target") || exit 1
# Strip padding from wc before printing the binary envelope.
read -r size <<EOF || exit 1
$size
EOF
case "$size" in ''|*[!0-9]*) exit 1 ;; esac
[ "$size" -gt "$5" ] && exit 4
# The host's verdict includes ACLs and read-only mounts.
writable=0; [ -w "$target" ] && writable=1
folder=${target%/*}; folder=${folder:-/}
folder_writable=0; [ -w "$folder" ] && [ -x "$folder" ] && folder_writable=1
printf 'BIGBUD_WORKSPACE_FILE_V1 %s %s%s\n' "$size" "$writable" "$folder_writable" || exit 1
{ dd bs=65536 count=80 && dd bs=1 count=1; } < "$target" 2>/dev/null
"#;

#[derive(Debug, Clone, Copy)]
enum Read {
    Preview,
    Range { offset: u64, max_bytes: u32 },
}

impl Read {
    fn from_selection(selection: Option<&Selection>) -> Result<Self, ErrorCode> {
        match selection {
            Some(Selection::Preview(_)) => Ok(Self::Preview),
            Some(Selection::Range(range))
                if range.offset <= MAX_SAFE_OFFSET && range.max_bytes <= RANGE_LIMIT =>
            {
                Ok(Self::Range {
                    offset: range.offset,
                    max_bytes: range.max_bytes,
                })
            }
            _ => Err(ErrorCode::InvalidOperands),
        }
    }

    fn command<'a>(self, root: &str, relative: impl Into<Relative<'a>>) -> String {
        let (script, mode, offset, limit) = match self {
            Self::Preview => (PREVIEW_SCRIPT, "preview", 0, PREVIEW_LIMIT),
            Self::Range { offset, max_bytes } => {
                (RANGE_SCRIPT, "range", offset, max_bytes as usize)
            }
        };
        format!(
            "{} {mode} {offset} {limit}",
            relative.into().command(script, root)
        )
    }

    fn capture_limit(self) -> usize {
        HEADER_LIMIT
            + match self {
                Self::Preview => PREVIEW_LIMIT + 1,
                Self::Range { max_bytes, .. } => max_bytes as usize,
            }
    }

    fn decode(self, output: process::Output) -> Result<v1::WorkspaceFile, ErrorCode> {
        match output.status.code() {
            Some(0) => self.parse(output.stdout, output.truncated),
            Some(3) => Err(ErrorCode::WorkspacePathDenied),
            Some(4) if matches!(self, Self::Preview) => Err(ErrorCode::WorkspaceFileTooLarge),
            Some(255) => Err(ssh_failure(&output.stderr)),
            None => Err(ErrorCode::TransportLost),
            _ => Err(ErrorCode::WorkspaceReadFailed),
        }
    }

    fn parse(
        self,
        mut data: Vec<u8>,
        capture_truncated: bool,
    ) -> Result<v1::WorkspaceFile, ErrorCode> {
        let failed = ErrorCode::WorkspaceReadFailed;
        let header_end = data
            .iter()
            .take(HEADER_LIMIT)
            .position(|&byte| byte == b'\n')
            .ok_or(failed)?;
        let (header, rest) = data.split_at_checked(header_end).ok_or(failed)?;
        let fields = header.strip_prefix(MARKER).ok_or(failed)?;
        let (size, access) = match (self, fields) {
            (Self::Preview, [size @ .., b' ', file, folder]) => {
                (size, Some((flag(*file)?, flag(*folder)?)))
            }
            (Self::Preview, _) => return Err(failed),
            (Self::Range { .. }, size) => (size, None),
        };
        if size.is_empty() || !size.iter().all(u8::is_ascii_digit) {
            return Err(failed);
        }
        let size_bytes = std::str::from_utf8(size)
            .map_err(|_| failed)?
            .parse::<u64>()
            .map_err(|_| failed)?;
        let payload = rest.strip_prefix(b"\n").ok_or(failed)?;
        let truncated = match self {
            Self::Preview => {
                if size_bytes > PREVIEW_LIMIT as u64 || payload.len() > PREVIEW_LIMIT {
                    return Err(ErrorCode::WorkspaceFileTooLarge);
                }
                if capture_truncated
                    || payload.len() as u64 != size_bytes
                    || payload.contains(&0)
                    || std::str::from_utf8(payload).is_err()
                {
                    return Err(failed);
                }
                false
            }
            Self::Range { offset, max_bytes } => {
                let remaining = size_bytes.saturating_sub(offset);
                if capture_truncated || payload.len() as u64 != remaining.min(u64::from(max_bytes))
                {
                    return Err(failed);
                }
                (payload.len() as u64) < remaining
            }
        };
        let sha256 = matches!(self, Self::Preview).then(|| Sha256::digest(payload).to_vec());
        data.drain(..=header_end);
        Ok(v1::WorkspaceFile {
            data,
            size_bytes,
            truncated,
            sha256,
            file_writable: access.map(|(file, _)| file),
            folder_writable: access.map(|(_, folder)| folder),
            version: None,
            preview_socket: None,
        })
    }
}

fn flag(byte: u8) -> Result<bool, ErrorCode> {
    match byte {
        b'0' => Ok(false),
        b'1' => Ok(true),
        _ => Err(ErrorCode::WorkspaceReadFailed),
    }
}

/// An admitted workspace root: absolute and normalized, including `/` itself.
pub(super) fn configured_root(root: &Path) -> Option<&str> {
    let root = root.to_str()?;
    (root.len() <= MAX_PATH_BYTES && !root.contains('\0') && is_normal_absolute(root))
        .then_some(root)
}

fn normal_components(path: &str) -> bool {
    path.len() <= MAX_PATH_BYTES
        && !path.contains('\0')
        && path.split('/').all(|part| !matches!(part, "" | "." | ".."))
}

/// Root authority for one workspace file request. A fixture keeps its trusted
/// startup root. A production target has none, so it admits the request's own
/// root: `validate_path` still requires it to be absolute and normalized (`/`
/// included), and the remote `PATH_WALK` refuses a symlink anywhere on it. The
/// server chooses that root from the project bound to this exact target.
pub(super) fn root_authority<'a>(transport: &'a Transport, requested: &'a str) -> Option<&'a Path> {
    match transport.config.workspace_root.as_deref() {
        Some(root) => Some(root),
        None if transport.facts.production() => Some(Path::new(requested)),
        None => None,
    }
}

pub(super) fn validate_path<'a>(
    root: Option<&'a Path>,
    requested_root: &str,
    relative: &str,
    allow_root: bool,
) -> Result<&'a str, ErrorCode> {
    let root = root
        .and_then(configured_root)
        .ok_or(ErrorCode::WorkspacePathDenied)?;
    // A backslash anywhere is refused: it is a separator on Windows, and the server and the
    // agent never address such a name (defence in depth, E4a).
    let normal_relative = normal_components(relative)
        && !relative.contains('\\')
        && !matches!(relative.as_bytes(), [letter, b':', ..] if letter.is_ascii_alphabetic());
    if root == requested_root && (normal_relative || (allow_root && relative.is_empty())) {
        Ok(root)
    } else {
        Err(ErrorCode::WorkspacePathDenied)
    }
}

pub(super) fn workspace_command(script: &str, root: &str, relative: &str) -> String {
    format!(
        "/bin/sh -c {} sh {} {}",
        quote(&format!("{PATH_WALK}{script}")),
        quote(root),
        quote(relative),
    )
}

/// Same fixed path walk, plus one quoted positional argument. The argument is
/// passed as data to the owner-selected shell, never interpolated into argv.
pub(super) fn workspace_command_with_arg(
    script: &str,
    root: &str,
    relative: &str,
    argument: &str,
) -> String {
    format!(
        "/bin/sh -c {} sh {} {} {}",
        quote(&format!("{PATH_WALK}{script}")),
        quote(root),
        quote(relative),
        quote(argument),
    )
}

pub(super) fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// The read's path: text, or (E4d) the raw bytes of a non-UTF-8 name, never both.
fn read_relative(operand: &v1::WorkspaceRead) -> Result<Relative<'_>, ErrorCode> {
    match (
        operand.relative_path.is_empty(),
        operand.relative_path_bytes.is_empty(),
    ) {
        (_, true) => Ok(Relative::Text(&operand.relative_path)),
        (true, false) if relative::valid_byte_path(&operand.relative_path_bytes) => {
            Ok(Relative::Bytes(&operand.relative_path_bytes))
        }
        _ => Err(ErrorCode::WorkspacePathDenied),
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(crate) fn preview_stream_command(
    transport: &Transport,
    read: &v1::WorkspaceRead,
) -> Result<String, ErrorCode> {
    if !read.relative_path_bytes.is_empty() {
        return Err(ErrorCode::InvalidOperands);
    }
    let root = validate_path(
        root_authority(transport, &read.workspace_root),
        &read.workspace_root,
        &read.relative_path,
        false,
    )?;
    Ok(format!(
        "{} stream",
        workspace_command(RANGE_SCRIPT, root, &read.relative_path)
    ))
}

pub(super) fn read(
    transport: &Transport,
    operand: &v1::WorkspaceRead,
) -> Result<v1::WorkspaceFile, ErrorCode> {
    let relative = read_relative(operand)?;
    // A byte path is checked above; the root is checked here either way.
    let (text, root_only) = match relative {
        Relative::Text(text) => (text, false),
        Relative::Bytes(_) => ("", true),
    };
    let root = validate_path(
        root_authority(transport, &operand.workspace_root),
        &operand.workspace_root,
        text,
        root_only,
    )?;
    if let Some(full) = full_read::FullRead::from_selection(operand.read.as_ref()) {
        return full_read::read(transport, root, relative, full?);
    }
    let read = Read::from_selection(operand.read.as_ref())?;
    let remote = read.command(root, relative);
    read.decode(run(transport, &remote, READ_TIMEOUT, read.capture_limit())?)
}

fn run(
    transport: &Transport,
    remote: &str,
    timeout: Duration,
    limit: usize,
) -> Result<process::Output, ErrorCode> {
    run_with_capture(transport, remote, timeout, limit, process::run)
}

pub(super) fn run_with_capture(
    transport: &Transport,
    remote: &str,
    timeout: Duration,
    limit: usize,
    capture: impl FnOnce(
        std::process::Command,
        Instant,
        usize,
    ) -> Result<process::Output, process::Failure>,
) -> Result<process::Output, ErrorCode> {
    let (pinned, deadline) = pinned_workspace_command(transport, remote, timeout)?;
    capture(pinned.command, deadline, limit).map_err(|error| match error {
        process::Failure::TimedOut => ErrorCode::WorkspaceReadFailed,
        process::Failure::Spawn => ErrorCode::OwnerUnavailable,
        process::Failure::Io => ErrorCode::TransportLost,
    })
}

pub(super) fn pinned_workspace_command(
    transport: &Transport,
    remote: &str,
    timeout: Duration,
) -> Result<(super::PinnedSsh, Instant), ErrorCode> {
    transport.revalidate_policy()?;
    let deadline = Instant::now() + timeout;
    let mut pinned = transport.pinned_ssh("-T")?;
    pinned.command.args(["--", &transport.host, remote]);
    Ok((pinned, deadline))
}

#[cfg(test)]
#[path = "workspace/preview_access.tests.rs"]
mod preview_access_tests;
#[cfg(test)]
#[path = "workspace/production.tests.rs"]
mod production_tests;
#[cfg(test)]
mod tests;
