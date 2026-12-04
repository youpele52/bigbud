//! Opt-in, inspectable provider hook files for providers without launch-scoped registration.
//! Only a dedicated bigbud-owned file is ever written or removed; user files stay untouched.
use serde_json::{Value, json};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

const COPILOT_FILE: &str = "bigbud-terminal.json";
const COPILOT_MARKER: &str = "--terminal-hook-copilot";
const COPILOT_EVENTS: [&str; 7] = [
    "sessionStart",
    "userPromptSubmitted",
    "agentStop",
    "notification",
    "postToolUse",
    "errorOccurred",
    "sessionEnd",
];

#[derive(Debug, Eq, PartialEq)]
pub enum InstallStatus {
    Absent,
    Installed,
    /// Owned by bigbud but naming a different helper, for example after an app update.
    UpdateRequired,
    /// A file at the dedicated path that bigbud did not write; never modified.
    Foreign,
}

impl InstallStatus {
    pub(crate) fn as_str(&self) -> &'static str {
        match self {
            Self::Absent => "absent",
            Self::Installed => "installed",
            Self::UpdateRequired => "update-required",
            Self::Foreign => "foreign",
        }
    }
}

fn quote_posix(path: &str) -> String {
    format!("'{}'", path.replace('\'', "'\"'\"'"))
}

fn quote_powershell(path: &str) -> String {
    format!("& '{}'", path.replace('\'', "''"))
}

/// The exact owned document for `helper`; equality with it is the ownership fingerprint.
pub fn copilot_document(helper: &Path) -> Option<Value> {
    let helper = helper
        .to_str()
        .filter(|path| helper.is_absolute() && !path.chars().any(char::is_control))?;
    let mut hooks = serde_json::Map::new();
    for event in COPILOT_EVENTS {
        hooks.insert(
            event.to_owned(),
            json!([{
                "type": "command",
                "bash": format!("{} {COPILOT_MARKER} {event}", quote_posix(helper)),
                "powershell": format!("{} {COPILOT_MARKER} {event}", quote_powershell(helper)),
                "timeoutSec": 2,
            }]),
        );
    }
    Some(json!({"version": 1, "hooks": hooks}))
}

pub fn copilot_path(copilot_home: Option<&Path>, home: Option<&Path>) -> Option<PathBuf> {
    let root = match copilot_home {
        Some(root) => root.to_path_buf(),
        None => home?.join(".copilot"),
    };
    Some(root.join("hooks").join(COPILOT_FILE))
}

fn owned(document: &Value) -> bool {
    let Some(hooks) = document.get("hooks").and_then(Value::as_object) else {
        return false;
    };
    document.get("version") == Some(&json!(1))
        && !hooks.is_empty()
        && hooks.values().all(|entries| {
            entries.as_array().is_some_and(|entries| {
                entries.iter().all(|entry| {
                    entry
                        .get("bash")
                        .and_then(Value::as_str)
                        .is_some_and(|command| command.contains(COPILOT_MARKER))
                })
            })
        })
}

pub fn copilot_status(path: &Path, helper: &Path) -> io::Result<InstallStatus> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(InstallStatus::Absent),
        Err(error) => return Err(error),
    };
    let Ok(document) = serde_json::from_str::<Value>(&text) else {
        return Ok(InstallStatus::Foreign);
    };
    Ok(if !owned(&document) {
        InstallStatus::Foreign
    } else if Some(&document) == copilot_document(helper).as_ref() {
        InstallStatus::Installed
    } else {
        InstallStatus::UpdateRequired
    })
}

/// Atomic, owner-only write of the owned document. Refuses to replace a foreign file.
pub fn copilot_install(path: &Path, helper: &Path) -> io::Result<InstallStatus> {
    if copilot_status(path, helper)? == InstallStatus::Foreign {
        return Ok(InstallStatus::Foreign);
    }
    let document = copilot_document(helper).ok_or(io::ErrorKind::InvalidInput)?;
    let mut bytes = serde_json::to_vec_pretty(&document)?;
    bytes.push(b'\n');
    write_atomic(path, &bytes)?;
    copilot_status(path, helper)
}

/// Removes the file only while it is still fingerprinted as bigbud's.
pub fn copilot_remove(path: &Path, helper: &Path) -> io::Result<InstallStatus> {
    match copilot_status(path, helper)? {
        InstallStatus::Installed | InstallStatus::UpdateRequired => {
            std::fs::remove_file(path)?;
            Ok(InstallStatus::Absent)
        }
        other => Ok(other),
    }
}

/// Owner-only temporary file renamed over `path`; nothing partial is ever visible.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let directory = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    create_private_dir(directory)?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(io::ErrorKind::InvalidInput)?;
    let temporary = directory.join(format!(".{name}.{}.tmp", std::process::id()));
    let result = (|| {
        let mut file = private_file(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        std::fs::rename(&temporary, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}

#[cfg(unix)]
fn create_private_dir(directory: &Path) -> io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(directory)
}

#[cfg(not(unix))]
fn create_private_dir(directory: &Path) -> io::Result<()> {
    std::fs::create_dir_all(directory)
}

#[cfg(unix)]
fn private_file(path: &Path) -> io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
}

#[cfg(not(unix))]
fn private_file(path: &Path) -> io::Result<std::fs::File> {
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
}

/// `--terminal-hook-install <provider> <install|status|remove>`; prints one JSON line.
pub fn run(provider: &str, action: &str) -> io::Result<Value> {
    let helper = std::env::current_exe()?;
    if provider == "opencode" {
        return super::terminal_hook_install_opencode::run(&helper, action);
    }
    if provider != "copilot" {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let copilot_home = std::env::var_os("COPILOT_HOME").map(PathBuf::from);
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from);
    let path =
        copilot_path(copilot_home.as_deref(), home.as_deref()).ok_or(io::ErrorKind::NotFound)?;
    let status = match action {
        "install" => copilot_install(&path, &helper)?,
        "status" => copilot_status(&path, &helper)?,
        "remove" => copilot_remove(&path, &helper)?,
        _ => return Err(io::ErrorKind::InvalidInput.into()),
    };
    Ok(json!({"provider": provider, "status": status.as_str(), "path": path}))
}

#[cfg(test)]
#[path = "terminal_hook_install.tests.rs"]
mod tests;
