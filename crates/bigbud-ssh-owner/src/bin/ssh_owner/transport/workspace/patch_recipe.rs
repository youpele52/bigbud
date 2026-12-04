//! E4c patch saves over Direct SSH: the fixed host recipe (`patch_recipe.sh`) and its answers.
//!
//! Every step is one short exec of the same recipe after the shared `PATH_WALK`: the root and
//! the relative path travel only as quoted arguments, and every other argument is a number,
//! an upload id or a lock name the owner generated. A part sends at most 1 MiB on stdin; a
//! compose step copies at most `COMPOSE_STEP_BYTES`; seal and commit each hash at most one
//! file of the 256 MiB cap (commit hashes the stage again just before the rename). Production
//! owners have no cancellation inbox, so these bounds are what keep the serial owner pipe
//! responsive. Steps of one upload never overlap on the host: compose, seal and commit hold a
//! per-upload step lock, so a step the owner timed out (still running remotely) finishes first.

use super::{
    ErrorCode, Transport, pinned_workspace_command, process, quote, ssh_failure, workspace_command,
};
use std::time::Duration;

const RECIPE: &str = include_str!("patch_recipe.sh");
const MARKER: &[u8] = b"BIGBUD_WORKSPACE_PATCH_V1 ";
const ANSWER_LIMIT: usize = 256;

/// One part as the host receives it.
pub(crate) const PART_BYTES: usize = 1024 * 1024;
/// Result bytes one compose step copies.
pub(crate) const COMPOSE_STEP_BYTES: u64 = 32 * 1024 * 1024;
/// Copy operations one compose step carries (keeps the command line short).
pub(crate) const COMPOSE_STEP_OPS: usize = 256;

/// One copy into the stage: `length` bytes from 0-based `start` of the base or the payload.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Copy {
    pub(crate) from_base: bool,
    pub(crate) start: u64,
    pub(crate) length: u64,
}

pub(crate) enum Step<'a> {
    Begin {
        resume: bool,
        needed_kib: u64,
        base_size: u64,
    },
    Part {
        held: u64,
        data: &'a [u8],
    },
    Compose {
        staged: u64,
        copies: &'a [Copy],
    },
    Seal {
        result_size: u64,
        result_sha256: &'a str,
        base_sha256: &'a str,
    },
    Commit {
        base_sha256: &'a str,
        result_sha256: &'a str,
        result_size: u64,
        lock: &'a str,
    },
    Abort,
    /// Removes staged files and step locks idle over 10 minutes in the target's folder.
    Sweep,
}

/// The upload id a `Sweep` (which names no upload) passes.
pub(crate) const NO_UPLOAD: &str = "00000000000000000000000000000000";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Refused {
    Conflict(Option<String>),
    Space,
    HardLinked,
    FileNotWritable,
    FolderNotWritable,
    Attributes,
    Owner,
    UploadUnknown,
    OutOfOrder(u64),
    Restart(u64),
    Mismatch,
    HostTool,
    NotRegular,
    Busy,
    /// An earlier step of this upload is still running on the host (review finding 2).
    Staging,
    Io,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Answer {
    /// A size: bytes held (begin, part), staged (compose, seal) or zero (abort).
    Ok(u64),
    Saved(String),
    Refused(Refused),
}

impl Step<'_> {
    fn name(&self) -> &'static str {
        match self {
            Self::Begin { .. } => "begin",
            Self::Part { .. } => "part",
            Self::Compose { .. } => "compose",
            Self::Seal { .. } => "seal",
            Self::Commit { .. } => "commit",
            Self::Abort => "abort",
            Self::Sweep => "sweep",
        }
    }

    fn arguments(&self) -> Vec<String> {
        match self {
            Self::Begin {
                resume,
                needed_kib,
                base_size,
            } => vec![
                if *resume { "resume" } else { "new" }.to_owned(),
                needed_kib.to_string(),
                base_size.to_string(),
            ],
            Self::Part { held, data } => {
                vec![held.to_string(), (held + data.len() as u64).to_string()]
            }
            Self::Compose { staged, copies } => {
                let mut arguments = vec![staged.to_string()];
                for copy in *copies {
                    arguments.push(if copy.from_base { "b" } else { "p" }.to_owned());
                    arguments.push((copy.start + 1).to_string());
                    arguments.push(copy.length.to_string());
                }
                arguments
            }
            Self::Seal {
                result_size,
                result_sha256,
                base_sha256,
            } => vec![
                result_size.to_string(),
                (*result_sha256).to_owned(),
                (*base_sha256).to_owned(),
            ],
            Self::Commit {
                base_sha256,
                result_sha256,
                result_size,
                lock,
            } => vec![
                (*base_sha256).to_owned(),
                (*result_sha256).to_owned(),
                result_size.to_string(),
                (*lock).to_owned(),
            ],
            Self::Abort | Self::Sweep => Vec::new(),
        }
    }

    fn timeout(&self) -> Duration {
        Duration::from_secs(match self {
            // Clean-up runs on Connect and Disconnect: never hold either long.
            Self::Sweep | Self::Abort => 10,
            Self::Part { .. } => 30,
            // A compose or seal may first wait up to 20 s for an earlier step still running.
            Self::Begin { .. } | Self::Compose { .. } => 60,
            // One file of up to 256 MiB hashed (seal hashes a second only on a mismatch).
            Self::Seal { .. } | Self::Commit { .. } => 120,
        })
    }

    /// The full remote command line: the recipe, the two quoted paths, then the arguments.
    pub(crate) fn command(&self, root: &str, relative: &str, upload_id: &str) -> String {
        let mut command = workspace_command(RECIPE, root, relative);
        for argument in [upload_id.to_owned(), self.name().to_owned()]
            .into_iter()
            .chain(self.arguments())
        {
            command.push(' ');
            command.push_str(&quote(&argument));
        }
        command
    }
}

/// The request's root as the owner admits it (absolute and normalized, `/` included, or the
/// fixture's own root) and a D10-editable relative path, both checked before any exec.
pub(crate) fn admit(
    transport: &Transport,
    root: &str,
    relative: &str,
    transfer_stage: bool,
) -> Result<String, ErrorCode> {
    let admitted = super::validate_path(
        super::root_authority(transport, root),
        root,
        relative,
        false,
    )?;
    if !super::transfer_stage_path::valid(relative, transfer_stage) {
        return Err(ErrorCode::WorkspacePathDenied);
    }
    Ok(admitted.to_owned())
}

/// Why a step failed, and whether its exec may have started on the host.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Failure {
    pub(crate) code: ErrorCode,
    /// False only when nothing reached the host: the policy or pinned command was refused
    /// before spawning, the spawn failed, or OpenSSH's mux client provably never started it.
    pub(crate) launched: bool,
}

/// Runs one step. `Err` only when the exec could not run or its outcome is unreadable; a
/// commit whose exec failed after launch is `Ok(Refused(Io))` only when the recipe said so.
pub(crate) fn run(
    transport: &Transport,
    root: &str,
    relative: &str,
    upload_id: &str,
    step: &Step<'_>,
) -> Result<Answer, ErrorCode> {
    run_detailed(transport, root, relative, upload_id, step, None).map_err(|failure| failure.code)
}

/// [`run`], telling a step that never launched from one that did, within `limit` if given.
/// A step OpenSSH's mux client provably never started on the host is tried again briefly,
/// except a commit: that is reported at once as never launched, so only the caller, after
/// asking the host, ever sends a commit again (review finding 3).
pub(crate) fn run_detailed(
    transport: &Transport,
    root: &str,
    relative: &str,
    upload_id: &str,
    step: &Step<'_>,
    limit: Option<Duration>,
) -> Result<Answer, Failure> {
    let remote = step.command(root, relative, upload_id);
    let timeout = limit.map_or(step.timeout(), |limit| limit.min(step.timeout()));
    let not_launched = |code| Failure {
        code,
        launched: false,
    };
    let attempts = if matches!(step, Step::Commit { .. }) {
        1
    } else {
        MUX_ATTEMPTS
    };
    for attempt in 0..attempts {
        let (pinned, deadline) =
            pinned_workspace_command(transport, &remote, timeout).map_err(not_launched)?;
        let output = process::run_with_input(pinned.command, deadline, ANSWER_LIMIT, step.input())
            .map_err(|failure| Failure {
                launched: !matches!(failure, process::Failure::Spawn),
                code: failure_code(failure),
            })?;
        if !session_refused(&output) {
            return decode(&output).map_err(|code| Failure {
                code,
                launched: true,
            });
        }
        if attempt + 1 < attempts {
            std::thread::sleep(Duration::from_millis(50 * (attempt + 1)));
        }
    }
    // Never launched on the host: the caller may send the step again.
    Err(not_launched(ErrorCode::TargetConnecting))
}

/// How often a step whose multiplexed session the local master refused is tried again.
const MUX_ATTEMPTS: u64 = 4;

/// OpenSSH mux client diagnostics that only occur before the session request was accepted, so
/// the command never reached the host: the descriptors couldn't be passed (macOS reports
/// `sendmsg` `EMSGSIZE` under load) or the master answered the request with a failure. Not
/// `read from master failed`, which can follow a session that already started its command.
const PRE_LAUNCH: &[&[u8]] = &[
    b"mm_send_fd:",
    b"send fds failed",
    b"session request failed",
    b"master refused session request",
    b"master returned error",
];

pub(super) fn session_refused(output: &process::Output) -> bool {
    output.status.code() == Some(255)
        && output.stdout.is_empty()
        && PRE_LAUNCH.iter().any(|marker| {
            output
                .stderr
                .windows(marker.len())
                .any(|window| window == *marker)
        })
}

impl Step<'_> {
    /// What the step sends on stdin (a part's bytes; nothing otherwise).
    pub(crate) fn input(&self) -> &[u8] {
        match self {
            Self::Part { data, .. } => data,
            _ => &[],
        }
    }
}

pub(super) fn failure_code(failure: process::Failure) -> ErrorCode {
    match failure {
        process::Failure::Spawn => ErrorCode::OwnerUnavailable,
        process::Failure::TimedOut => ErrorCode::WorkspaceReadTimedOut,
        process::Failure::Io => ErrorCode::TransportLost,
    }
}

pub(super) fn decode(output: &process::Output) -> Result<Answer, ErrorCode> {
    if output.truncated {
        return Err(ErrorCode::WorkspaceWriteFailed);
    }
    match output.status.code() {
        Some(0) => parse(&output.stdout).ok_or(ErrorCode::WorkspaceWriteFailed),
        Some(3) => Err(ErrorCode::WorkspacePathDenied),
        Some(255) => Err(ssh_failure(&output.stderr)),
        None => Err(ErrorCode::TransportLost),
        _ => Err(ErrorCode::WorkspaceWriteFailed),
    }
}

fn sha256_hex(value: &str) -> Option<String> {
    (value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)))
    .then(|| value.to_owned())
}

pub(crate) fn parse(stdout: &[u8]) -> Option<Answer> {
    let line = stdout.strip_prefix(MARKER)?.strip_suffix(b"\n")?;
    let words: Vec<&str> = std::str::from_utf8(line).ok()?.split(' ').collect();
    let number = |value: &str| -> Option<u64> {
        (!value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()))
            .then(|| value.parse().ok())
            .flatten()
    };
    Some(match words.as_slice() {
        ["ok", size] => Answer::Ok(number(size)?),
        ["saved", hash] => Answer::Saved(sha256_hex(hash)?),
        ["refused", "conflict", "-"] => Answer::Refused(Refused::Conflict(None)),
        ["refused", "conflict", hash] => {
            Answer::Refused(Refused::Conflict(Some(sha256_hex(hash)?)))
        }
        ["refused", "outOfOrder", size] => Answer::Refused(Refused::OutOfOrder(number(size)?)),
        ["refused", "restart", size] => Answer::Refused(Refused::Restart(number(size)?)),
        ["refused", reason] => Answer::Refused(match *reason {
            "space" => Refused::Space,
            "hardLinked" => Refused::HardLinked,
            "fileNotWritable" => Refused::FileNotWritable,
            "folderNotWritable" => Refused::FolderNotWritable,
            "attributes" => Refused::Attributes,
            "owner" => Refused::Owner,
            "unknownUpload" => Refused::UploadUnknown,
            "mismatch" => Refused::Mismatch,
            "hostTool" => Refused::HostTool,
            "notRegular" => Refused::NotRegular,
            "busy" => Refused::Busy,
            "staging" => Refused::Staging,
            "io" => Refused::Io,
            _ => return None,
        }),
        _ => return None,
    })
}

#[cfg(test)]
#[path = "patch_recipe.answers.tests.rs"]
mod answers_tests;
#[cfg(test)]
#[path = "patch_recipe.review.tests.rs"]
mod review_tests;
#[cfg(test)]
#[path = "patch_recipe.tests.rs"]
mod tests;
