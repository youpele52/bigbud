//! The launch plan derived from a validated spec: state layout, environment and
//! command line. Pure functions, so the exact strings handed to `CreateProcessW`
//! are tested on every host.

use crate::spec::paths::join;
use crate::spec::{MODEL_PIPE_IN_ENV, MODEL_PIPE_OUT_ENV, SandboxSpec};

/// Subdirectories of the state directory the launcher creates before launch.
pub const STATE_DIRS: [&str; 4] = ["home", "tmp", "appdata", "localappdata"];

/// Inherited model-channel handle values, as the child will see them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ModelHandles {
    pub child_reads: usize,
    pub child_writes: usize,
}

/// The child's entire environment: fixed locations, the real Windows directory,
/// the model handles and the caller's allowlist. Nothing is inherited. Sorted
/// case-insensitively by name, as `CreateProcessW` expects.
pub fn environment(
    spec: &SandboxSpec,
    system_root: &str,
    model: Option<ModelHandles>,
) -> Vec<(String, String)> {
    let home = join(&spec.state, "home");
    let tmp = join(&spec.state, "tmp");
    let mut pairs = vec![
        ("APPDATA".to_owned(), join(&spec.state, "appdata")),
        ("HOME".to_owned(), home.clone()),
        ("LOCALAPPDATA".to_owned(), join(&spec.state, "localappdata")),
        ("PATH".to_owned(), spec.payload.clone()),
        ("SystemRoot".to_owned(), system_root.to_owned()),
        ("TEMP".to_owned(), tmp.clone()),
        ("TMP".to_owned(), tmp),
        ("USERPROFILE".to_owned(), home),
        ("windir".to_owned(), system_root.to_owned()),
    ];
    if let Some(model) = model {
        pairs.push((MODEL_PIPE_IN_ENV.to_owned(), model.child_reads.to_string()));
        pairs.push((
            MODEL_PIPE_OUT_ENV.to_owned(),
            model.child_writes.to_string(),
        ));
    }
    pairs.extend(spec.env.iter().cloned());
    pairs.sort_by_key(|(key, _)| key.to_ascii_uppercase());
    pairs
}

/// `KEY=VALUE\0…\0\0` in UTF-16, for `CREATE_UNICODE_ENVIRONMENT`.
pub fn environment_block(pairs: &[(String, String)]) -> Vec<u16> {
    let mut block = Vec::new();
    for (key, value) in pairs {
        block.extend(format!("{key}={value}").encode_utf16());
        block.push(0);
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    block
}

/// Quotes one argument so `CommandLineToArgvW` and the MSVC runtime read it back
/// unchanged: backslashes are literal except before a quote or the closing quote.
fn quote(arg: &str, out: &mut String) {
    let plain = !arg.is_empty() && !arg.contains([' ', '\t', '\n', '\u{b}', '"']);
    if plain {
        out.push_str(arg);
        return;
    }
    out.push('"');
    let mut backslashes = 0usize;
    for c in arg.chars() {
        match c {
            '\\' => backslashes += 1,
            '"' => {
                out.extend(std::iter::repeat_n('\\', backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                out.extend(std::iter::repeat_n('\\', backslashes));
                out.push(c);
                backslashes = 0;
            }
        }
    }
    out.extend(std::iter::repeat_n('\\', backslashes * 2));
    out.push('"');
}

/// The full program path inside the payload.
pub fn program_path(spec: &SandboxSpec) -> String {
    join(&spec.payload, &spec.program)
}

/// The command line: the quoted program path followed by each quoted argument.
/// The program path cannot contain a quote (the spec refuses it).
pub fn command_line(spec: &SandboxSpec) -> String {
    let mut line = format!("\"{}\"", program_path(spec));
    for arg in &spec.args {
        line.push(' ');
        quote(arg, &mut line);
    }
    line
}

/// UTF-16 with a terminating NUL. Inputs were validated to contain no NUL.
pub fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}
