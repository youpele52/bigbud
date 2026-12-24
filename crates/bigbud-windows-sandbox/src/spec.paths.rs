//! Windows path, program, pipe-name and profile-name syntax. These are pure
//! string checks, so they run (and are tested) on every host. Paths come out in
//! one canonical form: an upper-case drive letter, `\` separators, no trailing
//! separator. Everything else is refused rather than interpreted.

use crate::error::SpecError;

const MAX_PATH_CHARS: usize = 4096;
const MAX_PIPE_NAME: usize = 200;
const MAX_PROFILE_NAME: usize = 64;
const PIPE_PREFIX: &str = r"\\.\pipe\";
const PROFILE_PREFIX: &str = "bigbud.";
const DEVICE_NAMES: [&str; 4] = ["CON", "PRN", "AUX", "NUL"];
const FORBIDDEN: &str = "<>:\"|?*\\/";

/// `CON`, `NUL.txt`, `COM1`, `LPT¹` and friends address devices, not files.
fn reserved_device(part: &str) -> bool {
    let stem = part.split_once('.').map_or(part, |(stem, _)| stem);
    let stem = stem.trim_end_matches(' ').to_ascii_uppercase();
    if DEVICE_NAMES.contains(&stem.as_str()) {
        return true;
    }
    let mut chars = stem.chars();
    let prefix: String = chars.by_ref().take(3).collect();
    let digit = chars.next();
    (prefix == "COM" || prefix == "LPT")
        && chars.next().is_none()
        && digit.is_some_and(|c| matches!(c, '1'..='9' | '¹' | '²' | '³'))
}

/// One path component: no `.`/`..`, no trailing dot or space (Windows strips
/// them, creating aliases), no stream separator, wildcard or control character.
pub fn component_ok(part: &str) -> bool {
    !part.is_empty()
        && part != "."
        && part != ".."
        && !part.ends_with('.')
        && !part.ends_with(' ')
        && !part
            .chars()
            .any(|c| u32::from(c) < 0x20 || FORBIDDEN.contains(c))
        && !reserved_device(part)
}

/// A drive-absolute path (`C:\a\b`, `C:/a/b` or `\\?\C:\a\b`) with at least one
/// component. UNC, device (`\\.\`), drive-relative and rooted-without-drive
/// forms are refused until each is separately qualified.
pub fn absolute(text: &str, flag: &'static str) -> Result<String, SpecError> {
    if text.len() > MAX_PATH_CHARS || text.contains('\0') {
        return Err(SpecError::Invalid(flag));
    }
    let rest = text.strip_prefix(r"\\?\").unwrap_or(text);
    let mut chars = rest.chars();
    let (Some(drive), Some(':')) = (chars.next(), chars.next()) else {
        return Err(SpecError::Invalid(flag));
    };
    let tail = chars.as_str();
    let tail = tail
        .strip_prefix('\\')
        .or_else(|| tail.strip_prefix('/'))
        .ok_or(SpecError::Invalid(flag))?;
    if !drive.is_ascii_alphabetic() {
        return Err(SpecError::Invalid(flag));
    }
    let tail = tail
        .strip_suffix('\\')
        .or_else(|| tail.strip_suffix('/'))
        .unwrap_or(tail);
    let mut out = format!("{}:", drive.to_ascii_uppercase());
    for part in tail.split(['\\', '/']) {
        if !component_ok(part) {
            return Err(SpecError::Invalid(flag));
        }
        out.push('\\');
        out.push_str(part);
    }
    Ok(out)
}

/// A program path relative to the payload, ending in `.exe`. Windows needs the
/// extension to start a program without a search, and scripts would need a
/// shell, which the sandbox cannot start.
pub fn payload_program(text: &str) -> Result<String, SpecError> {
    let invalid = SpecError::Invalid("program");
    if text.len() > MAX_PATH_CHARS || !text.to_ascii_lowercase().ends_with(".exe") {
        return Err(invalid);
    }
    let parts: Vec<&str> = text.split(['\\', '/']).collect();
    if !parts.iter().all(|part| component_ok(part)) {
        return Err(invalid);
    }
    Ok(parts.join("\\"))
}

/// `\\.\pipe\<name>` with a conservative name alphabet. Remote pipes
/// (`\\server\pipe\…`) are refused.
pub fn pipe_name(text: &str) -> Result<String, SpecError> {
    let name = text
        .strip_prefix(PIPE_PREFIX)
        .ok_or(SpecError::Invalid("--model-pipe"))?;
    let valid = !name.is_empty()
        && name.len() <= MAX_PIPE_NAME
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'));
    if valid {
        Ok(text.to_owned())
    } else {
        Err(SpecError::Invalid("--model-pipe"))
    }
}

/// A caller-chosen profile name: `bigbud.` plus lower-case letters, digits, dots
/// and dashes, at most 64 characters (the AppContainer limit).
pub fn profile_name(text: &str) -> Result<String, SpecError> {
    let valid = text.len() <= MAX_PROFILE_NAME
        && text.len() > PROFILE_PREFIX.len()
        && text.starts_with(PROFILE_PREFIX)
        && text
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-'));
    if valid {
        Ok(text.to_owned())
    } else {
        Err(SpecError::Invalid("--profile"))
    }
}

/// 64-bit FNV-1a. Used only to name profiles, never as a security boundary: the
/// caller already controls the state path that is hashed.
fn fnv1a(seed: u64, bytes: &[u8]) -> u64 {
    bytes.iter().fold(seed, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x0000_0100_0000_01b3)
    })
}

/// The default profile name for a canonical state path. Paths that differ only
/// in ASCII case name the same directory on Windows, so they share a profile.
pub fn derived_profile(state: &str) -> String {
    let key = state.to_ascii_lowercase();
    let high = fnv1a(0xcbf2_9ce4_8422_2325, key.as_bytes());
    let low = fnv1a(0x6c62_272e_07bb_0142, key.as_bytes());
    format!("{PROFILE_PREFIX}sandbox.{high:016x}{low:016x}")
}

/// Whether canonical `path` is `base` or beneath it (ASCII case-insensitive).
pub fn within(path: &str, base: &str) -> bool {
    let (path, base) = (path.to_ascii_lowercase(), base.to_ascii_lowercase());
    path == base || path.starts_with(&format!("{base}\\"))
}

/// Joins canonical `base` and a relative, already validated `relative`.
pub fn join(base: &str, relative: &str) -> String {
    format!("{base}\\{relative}")
}
