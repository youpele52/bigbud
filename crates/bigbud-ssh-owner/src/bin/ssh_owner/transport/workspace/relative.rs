//! A workspace read's relative path: UTF-8 text, or (E4d) the raw bytes of a name that isn't
//! valid UTF-8, which Files opens read only. Bytes never reach the remote command line as
//! such: they travel as one quoted, ASCII-only argument of `\0NNN` octal escapes, and the
//! fixed recipe turns them back into the raw path with `printf %b` (POSIX; dash, bash and
//! BusyBox ash) before the shared `PATH_WALK` sees them, so the walk refuses symlinks and
//! non-directories exactly as it does for text paths.

use super::{MAX_PATH_BYTES, PATH_WALK, quote, workspace_command};

/// Decodes `$2` (octal escapes) into the raw path and restores the positional arguments. The
/// trailing `_` keeps a final newline byte through the command substitution.
const DECODE_PATH: &str = r#"
rel=$(printf '%b_' "$2") || exit 1
rel=${rel%_}
root=$1
shift 2
set -- "$root" "$rel" "$@"
"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in super::super) enum Relative<'a> {
    Text(&'a str),
    Bytes(&'a [u8]),
}

impl<'a> From<&'a str> for Relative<'a> {
    fn from(value: &'a str) -> Self {
        Self::Text(value)
    }
}

impl Relative<'_> {
    /// `workspace_command` for this path: the fixed walk and `script`, path quoted.
    pub(in super::super) fn command(self, script: &str, root: &str) -> String {
        match self {
            Self::Text(relative) => workspace_command(script, root, relative),
            Self::Bytes(bytes) => format!(
                "/bin/sh -c {} sh {} {}",
                quote(&format!("{DECODE_PATH}{PATH_WALK}{script}")),
                quote(root),
                quote(&octal_escaped(bytes)),
            ),
        }
    }
}

/// `\0NNN` per byte: what `printf %b` reads back as that byte.
pub(in super::super) fn octal_escaped(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("\\0{byte:03o}")).collect()
}

/// A raw relative path's components, byte-wise: what text paths must also satisfy (no NUL,
/// no backslash, no empty, `.` or `..` component), at most 4096 bytes.
pub(in super::super) fn valid_byte_path(bytes: &[u8]) -> bool {
    !bytes.is_empty()
        && bytes.len() <= MAX_PATH_BYTES
        && !bytes.contains(&0)
        && !bytes.contains(&b'\\')
        && bytes
            .split(|byte| *byte == b'/')
            .all(|part| !matches!(part, b"" | b"." | b".."))
}

#[cfg(test)]
#[path = "relative.tests.rs"]
mod tests;
