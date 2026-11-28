//! Workspace entry names (remote file editing plan, D10).
//!
//! Any POSIX name is editable except the few that cannot be addressed safely: an empty
//! component, `.` or `..`, a NUL, `/` or `\` inside a component (a backslash is a separator on
//! Windows and is refused on every path for defence in depth), a component longer than
//! [`MAX_COMPONENT_BYTES`], or the reserved `.bigbud-` prefix (ASCII case-insensitive, because
//! lock and staging files use it and case-insensitive filesystems alias the variants).
//! Validation is byte-wise; names are never Unicode-normalised, so NFC and NFD spellings stay
//! the distinct names the filesystem stored.
//!
//! A name that is not valid UTF-8 cannot travel as a protocol string. [`display_name`] gives a
//! lossless, readable escape for listings and flags it, so callers mark the entry read only.
//! Every escape contains a backslash, which no editable or readable path accepts, so an escaped
//! name can never be opened as, or alias, another file.

/// Longest single component accepted, in bytes (`NAME_MAX` on Linux and macOS).
pub const MAX_COMPONENT_BYTES: usize = 255;
/// Longest relative path accepted, in bytes (`PATH_MAX` minus the terminating NUL).
pub const MAX_PATH_BYTES: usize = 4095;
/// Reserved for bigbud's own lock, staging and evidence files beside the edited file.
pub const RESERVED_PREFIX: &[u8] = b".bigbud-";

/// Whether one path component may be written, created or edited.
pub fn editable_component(component: &[u8]) -> bool {
    !component.is_empty()
        && component.len() <= MAX_COMPONENT_BYTES
        && component != b"."
        && component != b".."
        && !component.contains(&0)
        && !component.contains(&b'/')
        && !component.contains(&b'\\')
        && !component
            .get(..RESERVED_PREFIX.len())
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(RESERVED_PREFIX))
}

/// Whether a `/`-separated workspace-relative path names an editable entry. An empty path
/// (the root itself), empty components (`a//b`), and `.` or `..` anywhere are refused.
pub fn editable_relative_path(path: &str) -> bool {
    path.len() <= MAX_PATH_BYTES
        && path
            .as_bytes()
            .split(|&byte| byte == b'/')
            .all(editable_component)
}

/// A readable name for raw directory-entry bytes, and whether it had to be escaped.
///
/// Valid UTF-8 is returned unchanged. Otherwise valid UTF-8 runs are kept, a backslash becomes
/// `\\` and every byte of an invalid sequence becomes `\xHH`, so distinct raw names always get
/// distinct escapes and the original bytes are recoverable from the text.
pub fn display_name(raw: &[u8]) -> (String, bool) {
    use std::fmt::Write;

    if let Ok(name) = std::str::from_utf8(raw) {
        return (name.to_owned(), false);
    }
    let mut escaped = String::with_capacity(raw.len() * 2);
    for chunk in raw.utf8_chunks() {
        for character in chunk.valid().chars() {
            if character == '\\' {
                escaped.push_str("\\\\");
            } else {
                escaped.push(character);
            }
        }
        for byte in chunk.invalid() {
            // Writing to a String cannot fail.
            let _ = write!(escaped, "\\x{byte:02X}");
        }
    }
    (escaped, true)
}

#[cfg(test)]
#[path = "names.tests.rs"]
mod tests;
#[cfg(test)]
#[path = "names.workspace.tests.rs"]
mod workspace_tests;
