//! Launch-scoped Codex `-c` overrides. Never edits a user's config and honors hook trust.
use std::ffi::OsString;
use std::path::Path;

const EVENTS: [&str; 5] = [
    "SessionStart",
    "UserPromptSubmit",
    "Stop",
    "Interrupt",
    "SessionEnd",
];

/// What the user's own configuration already defines; bigbud never overrides those keys.
#[derive(Default)]
pub(crate) struct UserCodexConfig {
    pub(crate) hooks: bool,
    pub(crate) notify: bool,
}

impl UserCodexConfig {
    /// Conservative line scan of `config.toml` text: any hooks table or `notify` key counts.
    pub(crate) fn scan(&mut self, text: &str) {
        for line in text.lines().map(str::trim_start) {
            if line.starts_with("[hooks")
                || line.starts_with("[[hooks")
                || line.starts_with("hooks")
            {
                self.hooks = true;
            }
            if line
                .strip_prefix("notify")
                .is_some_and(|rest| rest.trim_start().starts_with('='))
            {
                self.notify = true;
            }
        }
    }

    pub(crate) fn read(codex_home: Option<&Path>, cwd: Option<&Path>) -> Self {
        let mut config = Self::default();
        let paths = [
            codex_home.map(|home| home.join("config.toml")),
            cwd.map(|dir| dir.join(".codex").join("config.toml")),
        ];
        for path in paths.into_iter().flatten() {
            if let Ok(text) = std::fs::read_to_string(path) {
                config.scan(&text);
            }
        }
        config
    }
}

fn toml_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for c in value.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

/// The `-c` pairs to prepend, or `None` when nothing can be added safely.
pub(crate) fn codex_args(
    helper: &Path,
    args: &[OsString],
    user: &UserCodexConfig,
) -> Option<Vec<String>> {
    let helper = helper
        .to_str()
        .filter(|path| helper.is_absolute() && !path.chars().any(char::is_control))?;
    let argv = args
        .iter()
        .map(|arg| arg.to_str())
        .collect::<Option<Vec<_>>>()?;
    let overrides = |key: &str| {
        argv.windows(2).any(|pair| {
            matches!(pair, [flag, value] if (*flag == "-c" || *flag == "--config") && value.trim_start().starts_with(key))
        }) || argv.iter().any(|arg| {
            arg.strip_prefix("--config=")
                .is_some_and(|value| value.trim_start().starts_with(key))
        })
    };
    let mut result = Vec::new();
    if !user.hooks && !overrides("hooks") {
        let command = toml_string(&super::helper_command(
            Path::new(helper),
            "--terminal-hook-codex",
        )?);
        for event in EVENTS {
            result.push("-c".to_owned());
            result.push(format!(
                "hooks.{event}=[{{hooks=[{{type=\"command\",command={command},timeout=1}}]}}]"
            ));
        }
    }
    // Codex `notify` is a single value: never replace the user's own.
    if !user.notify && !overrides("notify") {
        result.push("-c".to_owned());
        result.push(format!(
            "notify=[{},{}]",
            toml_string(helper),
            toml_string("--terminal-hook-codex-notify")
        ));
    }
    (!result.is_empty()).then_some(result)
}

#[cfg(test)]
#[path = "terminal_hook_codex_overlay.tests.rs"]
mod tests;
