//! Windows name rules for the scoped owner (phase W1). Pure string checks, so they also run in
//! host tests on macOS and Linux. A name that passes is still opened one component at a time
//! and compared with the name the filesystem reports, which also refuses case-only aliases and
//! 8.3 short names this shape check cannot recognise.

use crate::workspace::names::editable_component;

/// Longest absolute root accepted, in UTF-16 units (the NT object name limit is 32 767).
const MAX_ABSOLUTE_UNITS: usize = 32_000;
/// Longest component, in UTF-16 units (NTFS `MaximumComponentLength`).
const MAX_COMPONENT_UNITS: usize = 255;
const FORBIDDEN: &[char] = &['<', '>', ':', '"', '/', '\\', '|', '?', '*'];
const DEVICES: &[&str] = &["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"];

/// `CON`, `NUL`, `COM1`, `LPT¹` and friends, with or without an extension, and whatever case.
fn device_name(component: &str) -> bool {
    let base = component
        .split('.')
        .next()
        .unwrap_or(component)
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    if DEVICES.contains(&base.as_str()) {
        return true;
    }
    let Some(number) = base
        .strip_prefix("COM")
        .or_else(|| base.strip_prefix("LPT"))
    else {
        return false;
    };
    let mut characters = number.chars();
    matches!(
        (characters.next(), characters.next()),
        (Some('0'..='9' | '¹' | '²' | '³'), None)
    )
}

/// The `NAME~N.EXT` shape Windows generates for 8.3 aliases.
fn short_name_shape(component: &str) -> bool {
    let (base, extension) = component.rsplit_once('.').unwrap_or((component, ""));
    let Some((stem, digits)) = base.rsplit_once('~') else {
        return false;
    };
    base.len() <= 8
        && extension.len() <= 3
        && !stem.is_empty()
        && !digits.is_empty()
        && digits.bytes().all(|byte| byte.is_ascii_digit())
}

/// Whether one component may be opened by the Windows scoped owner. Alternate data streams
/// (`:`), device names, trailing dots or spaces (Win32 strips them, so they alias another
/// name), control characters, 8.3 short-name shapes and bigbud's reserved prefix are refused.
pub(crate) fn windows_component(component: &str) -> bool {
    editable_component(component.as_bytes())
        && component.encode_utf16().count() <= MAX_COMPONENT_UNITS
        && !component.ends_with(['.', ' '])
        && !component
            .chars()
            .any(|character| character < ' ' || FORBIDDEN.contains(&character))
        && !device_name(component)
        && !short_name_shape(component)
}

/// Splits a `/`-separated workspace-relative path into checked components.
pub(crate) fn windows_relative(relative: &str) -> Option<Vec<String>> {
    if relative.is_empty() {
        return Some(Vec::new());
    }
    relative
        .split('/')
        .map(|component| windows_component(component).then(|| component.to_owned()))
        .collect()
}

/// A drive-letter root such as `C:\Users\me\project`, split into the drive letter and its
/// components. UNC (`\\server\share`), device (`\\.\`) and verbatim (`\\?\`) forms, relative
/// and drive-relative paths (`C:foo`), forward slashes and empty components are refused until
/// each is qualified separately.
pub(crate) fn windows_absolute(absolute: &str) -> Option<(char, Vec<String>)> {
    if absolute.encode_utf16().count() > MAX_ABSOLUTE_UNITS {
        return None;
    }
    let mut characters = absolute.chars();
    let letter = characters.next()?.to_ascii_uppercase();
    if !letter.is_ascii_uppercase() || characters.next()? != ':' || characters.next()? != '\\' {
        return None;
    }
    let rest = characters.as_str();
    if rest.is_empty() {
        return Some((letter, Vec::new()));
    }
    let components = rest
        .split('\\')
        .map(|component| windows_component(component).then(|| component.to_owned()))
        .collect::<Option<Vec<_>>>()?;
    Some((letter, components))
}

#[cfg(test)]
#[path = "scoped.windows.names.tests.rs"]
mod tests;
