//! Makes installer output safe to show and to put in a repair prompt.

use crate::context::Context;
use std::path::Path;

const MAX_LINES: usize = 200;
const MAX_BYTES: usize = 16 * 1024;
const HIDDEN: &str = "[redacted]";
const SECRET_NAMES: [&str; 11] = [
    "token",
    "secret",
    "password",
    "passwd",
    "passphrase",
    "apikey",
    "api_key",
    "api-key",
    "credential",
    "private_key",
    "session",
];
const HEADERS: [&str; 3] = ["authorization:", "cookie:", "x-api-key:"];
const TOKEN_PREFIXES: [&str; 12] = [
    "sk-",
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "ghr_",
    "github_pat_",
    "glpat-",
    "npm_",
    "xox",
    "AKIA",
    "eyJ",
];

/// The last lines of an installer's output, redacted, and whether anything was left out.
pub(super) fn report(context: &Context, text: &str) -> (String, bool) {
    let text = plain(text);
    let mut lines: Vec<String> = Vec::new();
    let mut in_key = false;
    for line in text.lines().map(str::trim_end) {
        if line.contains("-----BEGIN ") {
            in_key = true;
            lines.push(HIDDEN.to_owned());
        }
        if !in_key {
            lines.push(redact_line(context, line));
        }
        if line.contains("-----END ") {
            in_key = false;
        }
    }
    let total = lines.len();
    let mut kept = 0;
    let mut bytes = 0;
    for line in lines.iter().rev().take(MAX_LINES) {
        bytes += line.len() + 1;
        if bytes > MAX_BYTES {
            break;
        }
        kept += 1;
    }
    let output: Vec<String> = lines.split_off(total - kept);
    (output.join("\n").trim().to_owned(), kept < total)
}

/// One command on one line, safe to show and to put in a repair prompt.
pub(crate) fn redact_command(context: &Context, command: &str) -> String {
    let line = plain(command)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    redact_line(context, &line)
}

/// Text without terminal control sequences. A redrawn progress line becomes several lines.
pub(crate) fn plain(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    let mut letters = text.chars().peekable();
    while let Some(letter) = letters.next() {
        match letter {
            '\u{1b}' => match letters.next() {
                Some('[') => {
                    while letters
                        .next()
                        .is_some_and(|next| !('@'..='~').contains(&next))
                    {}
                }
                Some(']') => {
                    while let Some(next) = letters.next() {
                        if next == '\u{7}' || (next == '\u{1b}' && letters.next().is_some()) {
                            break;
                        }
                    }
                }
                _ => {}
            },
            '\r' if letters.peek() == Some(&'\n') => {}
            '\r' | '\n' => output.push('\n'),
            '\t' => output.push(' '),
            // Invisible direction marks can make text read differently from what it is.
            '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' => {}
            other if other.is_control() => {}
            other => output.push(other),
        }
    }
    output
}

fn redact_line(context: &Context, line: &str) -> String {
    let lower = line.to_ascii_lowercase();
    for header in HEADERS {
        if let Some((name, _)) = lower
            .find(header)
            .and_then(|start| line.split_at_checked(start + header.len()))
        {
            return format!("{} {HIDDEN}", hide_places(context, name));
        }
    }
    let mut hide_next = false;
    let words: Vec<String> = line
        .split(' ')
        .map(|word| {
            if word.is_empty() {
                return String::new();
            }
            if std::mem::take(&mut hide_next) && !matches!(word, "=" | ":") {
                return HIDDEN.to_owned();
            }
            let bare = word.trim_matches(|letter: char| !letter.is_ascii_alphanumeric());
            hide_next = matches!(bare.to_ascii_lowercase().as_str(), "bearer" | "basic")
                || (word.ends_with([':', '=']) && names_secret(word))
                || (word.starts_with("--") && !word.contains('=') && names_secret(word));
            redact_word(word)
        })
        .collect();
    // A fence inside the output could end the block that marks it as data.
    hide_places(context, &words.join(" "))
        .replace("```", "'''")
        .replace("~~~", "---")
}

fn names_secret(word: &str) -> bool {
    let word = word.to_ascii_lowercase();
    SECRET_NAMES.iter().any(|name| word.contains(name))
}

fn redact_word(word: &str) -> String {
    if let Some((scheme, rest)) = word.split_once("://") {
        // One word can hold several addresses, for example `a=http://x,b=http://y`.
        let next = rest.find("://").and_then(|at| {
            let before = rest.get(..at)?;
            before.rfind(|letter: char| !letter.is_ascii_alphanumeric())
        });
        if let Some((first, others)) = next.and_then(|at| rest.split_at_checked(at + 1)) {
            return format!("{}{}", redact_url(scheme, first), redact_word(others));
        }
        return redact_url(scheme, rest);
    }
    if let Some(host) = login_host(word) {
        return format!("{HIDDEN}@{host}");
    }
    if let Some(at) = word.find(['=', ':'])
        && let Some((name, value)) = word.split_at_checked(at + 1)
        && names_secret(name)
        && !value.is_empty()
    {
        return format!("{name}{HIDDEN}");
    }
    if is_email(word) {
        return "[email]".to_owned();
    }
    redact_runs(word)
}

/// The host of `name:password@host:port`, as proxies are often written without a scheme.
fn login_host(word: &str) -> Option<&str> {
    let (login, host) = word.rsplit_once('@')?;
    let (_, password) = login.split_once(':')?;
    let port = host.rsplit_once(':').map(|(_, port)| port);
    let numbered = port.is_some_and(|port| port.starts_with(|digit: char| digit.is_ascii_digit()));
    (!password.is_empty() && numbered).then_some(host)
}

/// A password may itself contain `/`, `?` or `#`, which would otherwise look like the address's end.
fn after_login(rest: &str) -> &str {
    let Some((start, _)) = rest
        .find(['/', '?', '#'])
        .and_then(|end| rest.split_at_checked(end))
    else {
        return rest;
    };
    let login = start.split_once(':').is_some_and(|(_, port)| {
        port.is_empty() || port.bytes().any(|byte| !byte.is_ascii_digit())
    });
    match rest.rsplit_once('@') {
        Some((_, address)) if login && !start.contains('@') => address,
        _ => rest,
    }
}

/// Keeps the host and path, which say what failed. Logins, queries and fragments go.
fn redact_url(scheme: &str, rest: &str) -> String {
    let rest = after_login(rest);
    let end = rest.find(['?', '#']).unwrap_or(rest.len());
    let (address, query) = rest.split_at_checked(end).unwrap_or((rest, ""));
    let (host, path) = address
        .find('/')
        .and_then(|slash| address.split_at_checked(slash))
        .unwrap_or((address, ""));
    let host = host.rsplit_once('@').map_or(host, |(_, host)| host);
    let query = if query.is_empty() { "" } else { "?[redacted]" };
    format!(
        "{}://{host}{}{query}",
        redact_runs(scheme),
        redact_runs(path)
    )
}

/// Package names such as `@openai/codex` and `codex@1.2.3` are not addresses.
fn is_email(word: &str) -> bool {
    let word = word.trim_matches(|letter: char| !letter.is_ascii_alphanumeric());
    let Some((name, domain)) = word.split_once('@') else {
        return false;
    };
    !name.is_empty()
        && !domain.contains('/')
        && domain.rsplit_once('.').is_some_and(|(host, ending)| {
            !host.is_empty()
                && ending.len() >= 2
                && ending.bytes().all(|byte| byte.is_ascii_alphabetic())
        })
}

/// Hides token-like stretches inside a word and leaves the text around them.
fn redact_runs(word: &str) -> String {
    let mut output = String::with_capacity(word.len());
    let mut run = String::new();
    for letter in word.chars() {
        if letter.is_ascii_alphanumeric() || matches!(letter, '_' | '-' | '+' | '=') {
            run.push(letter);
        } else {
            push_run(&mut output, &mut run);
            output.push(letter);
        }
    }
    push_run(&mut output, &mut run);
    output
}

fn push_run(output: &mut String, run: &mut String) {
    let known = run.len() >= 12 && TOKEN_PREFIXES.iter().any(|prefix| run.contains(prefix));
    let has = |test: fn(&u8) -> bool| run.bytes().any(|byte| test(&byte));
    let digits = has(u8::is_ascii_digit);
    let mixed = digits && has(u8::is_ascii_lowercase) && has(u8::is_ascii_uppercase);
    let random =
        (run.len() >= 32 && digits && has(u8::is_ascii_alphabetic)) || (run.len() >= 20 && mixed);
    output.push_str(if known || random { HIDDEN } else { run });
    run.clear();
}

fn hide_places(context: &Context, line: &str) -> String {
    let mut line = line.to_owned();
    let home = context.home.as_deref();
    let real = home.and_then(|home| home.canonicalize().ok());
    for home in [real.as_deref(), home].into_iter().flatten() {
        if let Some(home) = home.to_str().filter(|home| home.len() > 1) {
            line = line.replace(home, "~");
        }
    }
    for folder in ["/Users/", "/home/", "\\Users\\"] {
        line = hide_after(&line, folder);
    }
    let names = ["USER", "LOGNAME", "USERNAME"]
        .iter()
        .filter_map(|name| context.env.get(*name).map(String::as_str));
    let folder = home
        .and_then(Path::file_name)
        .and_then(|name| name.to_str());
    for name in names.chain(folder).filter(|name| name.len() >= 3) {
        line = hide_name(&line, name);
    }
    line
}

/// Another account's folder is as private as this one's.
fn hide_after(line: &str, folder: &str) -> String {
    let mut parts = line.split(folder);
    let mut output = parts.next().map(str::to_owned).unwrap_or_default();
    for part in parts {
        let end = part.find(['/', '\\', ' ', '"', '\'']).unwrap_or(part.len());
        let (name, rest) = part.split_at_checked(end).unwrap_or((part, ""));
        let shown = if matches!(name, "" | "linuxbrew" | "Shared") {
            name
        } else {
            "<user>"
        };
        output.push_str(folder);
        output.push_str(shown);
        output.push_str(rest);
    }
    output
}

fn hide_name(line: &str, name: &str) -> String {
    let edge = |letter: Option<char>| letter.is_none_or(|letter| !letter.is_alphanumeric());
    let mut output = String::with_capacity(line.len());
    let mut rest = line;
    while let Some((before, after)) = rest.split_once(name) {
        output.push_str(before);
        let whole = edge(output.chars().next_back()) && edge(after.chars().next());
        output.push_str(if whole { "<user>" } else { name });
        rest = after;
    }
    output.push_str(rest);
    output
}

#[cfg(test)]
#[path = "redact.tests.rs"]
mod tests;
