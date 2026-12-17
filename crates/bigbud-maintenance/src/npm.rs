//! Read-only discovery and candidate validation for selected global npm CLIs.

mod discovery;
mod metadata;

pub use discovery::discover;
#[cfg(test)]
pub(crate) use discovery::fixture;
pub(crate) use discovery::{global_spec, package_bin};
pub use metadata::latest;

/// SHA-512 encodes 64 bytes as 86 base64 symbols and two padding bytes.
fn valid_sha512_integrity(value: &str) -> bool {
    let Some(data) = value
        .strip_prefix("sha512-")
        .and_then(|v| v.strip_suffix("=="))
    else {
        return false;
    };
    data.len() == 86
        && matches!(data.bytes().last(), Some(b'A' | b'Q' | b'g' | b'w'))
        && data
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/'))
}
