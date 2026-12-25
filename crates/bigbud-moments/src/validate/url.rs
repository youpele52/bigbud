//! The CTA link allowlist, mirrored by `@bigbud/shared/moments/cta`.
//!
//! A link must be `https`, without user info or port, with host exactly
//! `bigbud.app` or `www.bigbud.app`, or `github.com` with a path equal to or
//! under `/youpele52/bigbud`. Changing this list needs an app release.
//! Both implementations parse the raw string the same way instead of relying
//! on a URL library, so normalisation (dot segments, backslashes, percent
//! escapes) can never make the two disagree: such inputs are rejected.

pub const MAX_HREF_CHARS: usize = 2048;
pub const ALLOWED_HOSTS: [&str; 2] = ["bigbud.app", "www.bigbud.app"];
pub const GITHUB_HOST: &str = "github.com";
pub const GITHUB_REPO_PATH: &str = "/youpele52/bigbud";

fn has_forbidden_char(href: &str) -> bool {
    href.chars()
        .any(|c| c.is_ascii_control() || c.is_whitespace() || c == '\\' || !c.is_ascii())
}

fn has_dot_segment(path: &str) -> bool {
    path.split('/').any(|segment| {
        let lower = segment.to_ascii_lowercase();
        lower == "." || lower == ".." || lower.contains("%2e") || lower.contains("%2f")
    })
}

/// Whether `href` is an allowed CTA link.
pub fn is_allowed_url(href: &str) -> bool {
    if href.chars().count() > MAX_HREF_CHARS || has_forbidden_char(href) {
        return false;
    }
    let Some(rest) = href.strip_prefix("https://") else {
        return false;
    };
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (authority, tail) = rest.split_at(authority_end);
    if authority.contains(['@', ':']) {
        return false;
    }
    let path_end = tail.find(['?', '#']).unwrap_or(tail.len());
    let (path, _) = tail.split_at(path_end);
    if has_dot_segment(path) {
        return false;
    }
    let host = authority.to_ascii_lowercase();
    if ALLOWED_HOSTS.contains(&host.as_str()) {
        return true;
    }
    host == GITHUB_HOST
        && path
            .strip_prefix(GITHUB_REPO_PATH)
            .is_some_and(|after| after.is_empty() || after.starts_with('/'))
}

#[cfg(test)]
#[path = "url.tests.rs"]
mod tests;
