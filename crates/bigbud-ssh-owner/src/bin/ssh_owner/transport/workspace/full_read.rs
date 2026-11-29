//! E4b full reads over Direct SSH: 1 MiB parts of any bytes, then host-side digests. E4d adds
//! a version-only `stat` step for the "changed on disk" hint.
//!
//! Each part is one short exec (the owner pipe is free between parts, so terminal input is
//! served in between). Every reply carries the file's version (`stat` size, mtime, ctime,
//! inode). A digest hashes one segment of at most `DIGEST_MAX_BYTES` on the host and reports
//! the version after hashing; the client hashes every segment in turn, compares each with
//! what it read and starts again on a difference. Bounded segments keep every owner step
//! short, so the serial owner pipe is never held for long and the client can stop between
//! steps (production owners have no cancellation inbox). Paths are walked by the shared
//! `PATH_WALK` and passed only as quoted arguments.

use super::{ErrorCode, Relative, Transport, pinned_workspace_command, process, ssh_failure, v1};
use std::time::Duration;
use v1::proof_workspace_read::Read as Selection;

/// One part. Owner → client replies are capped at 8 MiB, so 1 MiB fits with room.
pub(super) const CHUNK_BYTES: u64 = 1024 * 1024;
/// The most one digest step hashes: well under a second on a warm host.
pub(super) const DIGEST_MAX_BYTES: u64 = 32 * CHUNK_BYTES;
const CHUNK_TIMEOUT: Duration = Duration::from_secs(30);
/// One `stat` (E4d "changed on disk" hint): a stuck host is bounded well below a part.
const STAT_TIMEOUT: Duration = Duration::from_secs(10);
/// One segment from a cold, slow disk; this bounds a stuck host.
const DIGEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_SAFE_OFFSET: u64 = (1 << 53) - 1;
const CHUNK_MARKER: &[u8] = b"BIGBUD_WORKSPACE_CHUNK_V1 ";
const DIGEST_MARKER: &[u8] = b"BIGBUD_WORKSPACE_DIGEST_V1 ";
const STAT_MARKER: &[u8] = b"BIGBUD_WORKSPACE_STAT_V1 ";
// Marker, four u64 decimals with spaces, " <file><folder>" or the hash, and LF.
const HEADER_LIMIT: usize = 32 + 4 * 21 + 65 + 1;

// `stat` differs by host: GNU and BusyBox take `-c`, BSD and macOS `-f`. The version is
// size, mtime, ctime and inode, all as decimals.
const VERSION: &str = r#"
version() {
  v=$(stat -c '%s %Y %Z %i' -- "$target" 2>/dev/null) ||
    v=$(stat -f '%z %m %c %i' -- "$target" 2>/dev/null) || exit 1
  case "$v" in *[!0-9\ ]*|'') exit 1 ;; esac
}
[ -f "$target" ] || exit 3
"#;

const BLOCKS: &str = r#"
# blocks SKIP COUNT: COUNT 1 MiB blocks from block SKIP. GNU dd keeps reading until a block
# is full; elsewhere a short read of a regular file only happens when it changed, which the
# client sees as a length or hash mismatch and reads again.
if dd if=/dev/null of=/dev/null iflag=fullblock 2>/dev/null; then
  blocks() { dd bs=1048576 skip="$1" count="$2" iflag=fullblock < "$target" 2>/dev/null; }
else
  blocks() { dd bs=1048576 skip="$1" count="$2" < "$target" 2>/dev/null; }
fi
"#;

// $3 = part index (offset / 1 MiB). Offset 0 adds the host's write verdict (E4a).
const CHUNK_SCRIPT: &str = r#"
case "$3" in ''|*[!0-9]*) exit 1 ;; esac
version
access=
if [ "$3" -eq 0 ]; then
  writable=0; [ -w "$target" ] && writable=1
  folder=${target%/*}; folder=${folder:-/}
  folder_writable=0; [ -w "$folder" ] && [ -x "$folder" ] && folder_writable=1
  access=" $writable$folder_writable"
fi
printf 'BIGBUD_WORKSPACE_CHUNK_V1 %s%s\n' "$v" "$access" || exit 1
blocks "$3" 1
"#;

// E4d: the version alone, for the "changed on disk" hint (no data, no hash).
const STAT_SCRIPT: &str = r#"
version
printf 'BIGBUD_WORKSPACE_STAT_V1 %s\n' "$v"
"#;

// $3 = first MiB, $4 = MiB count. The first SHA-256 tool the host has; the version is taken
// after hashing.
const DIGEST_SCRIPT: &str = r#"
case "$3" in ''|*[!0-9]*) exit 1 ;; esac
case "$4" in ''|*[!0-9]*) exit 1 ;; esac
if command -v sha256sum >/dev/null 2>&1; then tool=sha256sum
elif command -v shasum >/dev/null 2>&1; then tool='shasum -a 256'
elif command -v openssl >/dev/null 2>&1; then tool='openssl dgst -sha256 -r'
else exit 6
fi
# The pipeline's status is the hash tool's; dd's own status comes back on fd 3, so a read
# error is reported as one (exit 7) instead of looking like a changed file.
out=$( { { blocks "$3" "$4"; echo "dd=$?" >&3; } | $tool || echo "tool=1"; } 3>&1 ) || exit 1
case "$out" in *tool=1*) exit 1 ;; esac
case "$out" in *dd=0*) ;; *) exit 7 ;; esac
h=
set -f # `openssl -r` prints `*stdin`: split the words, never glob them.
for word in $out; do [ "${#word}" -eq 64 ] && h=$word; done
[ -n "$h" ] || exit 1
version
printf 'BIGBUD_WORKSPACE_DIGEST_V1 %s %s\n' "$v" "$h"
"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum FullRead {
    Chunk {
        index: u64,
    },
    /// `count` 1 MiB blocks from block `index`.
    Digest {
        index: u64,
        count: u64,
    },
    /// The version only (E4d).
    Stat,
}

impl FullRead {
    /// `None` for a preview or range (the existing reader serves them).
    pub(super) fn from_selection(selection: Option<&Selection>) -> Option<Result<Self, ErrorCode>> {
        match selection {
            Some(Selection::Chunk(chunk)) => Some(
                (chunk.offset <= MAX_SAFE_OFFSET && chunk.offset % CHUNK_BYTES == 0)
                    .then_some(Self::Chunk {
                        index: chunk.offset / CHUNK_BYTES,
                    })
                    .ok_or(ErrorCode::InvalidOperands),
            ),
            Some(Selection::Stat(_)) => Some(Ok(Self::Stat)),
            Some(Selection::Digest(digest)) => Some(
                (digest.offset <= MAX_SAFE_OFFSET
                    && digest.offset % CHUNK_BYTES == 0
                    && digest.length % CHUNK_BYTES == 0
                    && (CHUNK_BYTES..=DIGEST_MAX_BYTES).contains(&digest.length))
                .then_some(Self::Digest {
                    index: digest.offset / CHUNK_BYTES,
                    count: digest.length / CHUNK_BYTES,
                })
                .ok_or(ErrorCode::InvalidOperands),
            ),
            _ => None,
        }
    }

    fn command<'a>(self, root: &str, relative: impl Into<Relative<'a>>) -> String {
        let relative = relative.into();
        match self {
            Self::Chunk { index } => format!(
                "{} {index}",
                relative.command(&format!("{VERSION}{BLOCKS}{CHUNK_SCRIPT}"), root)
            ),
            Self::Digest { index, count } => format!(
                "{} {index} {count}",
                relative.command(&format!("{VERSION}{BLOCKS}{DIGEST_SCRIPT}"), root)
            ),
            Self::Stat => relative.command(&format!("{VERSION}{STAT_SCRIPT}"), root),
        }
    }

    fn timeout(self) -> Duration {
        match self {
            Self::Chunk { .. } => CHUNK_TIMEOUT,
            Self::Digest { .. } => DIGEST_TIMEOUT,
            Self::Stat => STAT_TIMEOUT,
        }
    }

    fn capture_limit(self) -> usize {
        HEADER_LIMIT
            + match self {
                Self::Chunk { .. } => CHUNK_BYTES as usize,
                Self::Digest { .. } | Self::Stat => 0,
            }
    }

    /// Any step after part 0: the file was already found and read once.
    fn after_first_part(self) -> bool {
        !matches!(self, Self::Chunk { index: 0 } | Self::Stat)
    }

    pub(super) fn decode(
        self,
        output: process::Output,
    ) -> Result<v1::ProofWorkspaceFile, ErrorCode> {
        match output.status.code() {
            Some(0) => self.parse(output.stdout, output.truncated),
            // Gone or no longer a regular file after the read began: it changed under it.
            Some(3) if self.after_first_part() => Err(ErrorCode::WorkspaceFileChanged),
            Some(3) => Err(ErrorCode::WorkspacePathDenied),
            Some(6) if matches!(self, Self::Digest { .. }) => {
                Err(ErrorCode::WorkspaceHashToolUnavailable)
            }
            Some(255) => Err(ssh_failure(&output.stderr)),
            None => Err(ErrorCode::TransportLost),
            _ => Err(ErrorCode::WorkspaceReadFailed),
        }
    }

    pub(super) fn parse(
        self,
        mut data: Vec<u8>,
        capture_truncated: bool,
    ) -> Result<v1::ProofWorkspaceFile, ErrorCode> {
        let failed = ErrorCode::WorkspaceReadFailed;
        if capture_truncated {
            return Err(failed);
        }
        let header_end = data
            .iter()
            .take(HEADER_LIMIT)
            .position(|&byte| byte == b'\n')
            .ok_or(failed)?;
        let header = data.get(..header_end).ok_or(failed)?;
        let marker = match self {
            Self::Chunk { .. } => CHUNK_MARKER,
            Self::Digest { .. } => DIGEST_MARKER,
            Self::Stat => STAT_MARKER,
        };
        let fields = std::str::from_utf8(header.strip_prefix(marker).ok_or(failed)?)
            .map_err(|_| failed)?
            .split(' ')
            .collect::<Vec<_>>();
        let (numbers, rest) = fields.split_at_checked(4).ok_or(failed)?;
        let number = |value: &str| -> Result<u64, ErrorCode> {
            (!value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()))
                .then(|| value.parse::<u64>().ok())
                .flatten()
                .ok_or(failed)
        };
        let version = v1::ProofFileVersion {
            size_bytes: number(numbers.first().ok_or(failed)?)?,
            modified_unix_seconds: number(numbers.get(1).ok_or(failed)?)?,
            changed_unix_seconds: number(numbers.get(2).ok_or(failed)?)?,
            inode: number(numbers.get(3).ok_or(failed)?)?,
        };
        let size_bytes = version.size_bytes;
        let mut file = v1::ProofWorkspaceFile {
            size_bytes,
            version: Some(version),
            ..Default::default()
        };
        match (self, rest) {
            (Self::Stat, []) if data.len() == header_end + 1 => {}
            (Self::Digest { .. }, [hash]) => {
                if data.len() != header_end + 1 {
                    return Err(failed);
                }
                file.sha256 = Some(hex_digest(hash).ok_or(failed)?);
            }
            (Self::Chunk { index }, access) => {
                match (index, access) {
                    (0, [flags]) => {
                        let (file_flag, folder_flag) = match flags.as_bytes() {
                            [file_flag, folder_flag] => (*file_flag, *folder_flag),
                            _ => return Err(failed),
                        };
                        file.file_writable = Some(flag(file_flag)?);
                        file.folder_writable = Some(flag(folder_flag)?);
                    }
                    (1.., []) => {}
                    _ => return Err(failed),
                }
                let offset = index.saturating_mul(CHUNK_BYTES);
                let expected = size_bytes.saturating_sub(offset).min(CHUNK_BYTES);
                data.drain(..=header_end);
                // A length that differs from the reported size means the file changed under
                // the read. The bytes still come back (never past the reported size), so the
                // client can restart and, if the file never settles, show its start.
                data.truncate(usize::try_from(expected).unwrap_or(usize::MAX));
                file.truncated = offset.saturating_add(data.len() as u64) < size_bytes;
                file.data = data;
            }
            _ => return Err(failed),
        }
        Ok(file)
    }
}

fn flag(byte: u8) -> Result<bool, ErrorCode> {
    match byte {
        b'0' => Ok(false),
        b'1' => Ok(true),
        _ => Err(ErrorCode::WorkspaceReadFailed),
    }
}

fn hex_digest(value: &str) -> Option<Vec<u8>> {
    if value.len() != 64 {
        return None;
    }
    (0..32)
        .map(|index| {
            value
                .get(index * 2..index * 2 + 2)
                .and_then(|pair| u8::from_str_radix(pair, 16).ok())
        })
        .collect()
}

/// Runs one admitted part, digest or stat; `root` was validated by the caller.
pub(super) fn read(
    transport: &Transport,
    root: &str,
    relative: Relative<'_>,
    full: FullRead,
) -> Result<v1::ProofWorkspaceFile, ErrorCode> {
    let remote = full.command(root, relative);
    let (pinned, deadline) = pinned_workspace_command(transport, &remote, full.timeout())?;
    let output =
        process::run(pinned.command, deadline, full.capture_limit()).map_err(failure_code)?;
    full.decode(output)
}

/// How a step that never produced output is reported.
fn failure_code(error: process::Failure) -> ErrorCode {
    match error {
        // A stuck or very slow host: said as such, never retried as a change.
        process::Failure::TimedOut => ErrorCode::WorkspaceReadTimedOut,
        process::Failure::Spawn => ErrorCode::OwnerUnavailable,
        process::Failure::Io => ErrorCode::TransportLost,
    }
}

#[cfg(test)]
#[path = "full_read.tests.rs"]
mod tests;
