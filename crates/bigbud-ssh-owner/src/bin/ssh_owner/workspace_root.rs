//! The one owner rule for a remote workspace root or a cwd inside it: absolute and normalized
//! (no empty, `.` or `..` segment). The remote filesystem root `/` is a valid workspace root
//! (user decision 2026-11-28); whether the SSH user may read it is for the host to say, and
//! its own refusal is what surfaces. Containment is textual: with the root `/`, every
//! absolute path lies inside it. Length and control-byte bounds stay with each caller.

/// Absolute and normalized; `/` itself is admitted.
pub(crate) fn is_normal_absolute(path: &str) -> bool {
    path == "/"
        || path
            .strip_prefix('/')
            .is_some_and(|rest| rest.split('/').all(|part| !matches!(part, "" | "." | "..")))
}

/// `path` relative to `root` (`""` for the root itself), or `None` when it lies outside.
pub(crate) fn relative_within<'a>(root: &str, path: &'a str) -> Option<&'a str> {
    if path == root {
        return Some("");
    }
    let rest = if root == "/" {
        path.strip_prefix('/')
    } else {
        path.strip_prefix(root)?.strip_prefix('/')
    }?;
    (!rest.is_empty()).then_some(rest)
}

#[cfg(test)]
#[path = "workspace_root.tests.rs"]
mod tests;
