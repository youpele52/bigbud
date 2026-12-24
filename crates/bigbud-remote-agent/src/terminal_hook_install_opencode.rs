//! bigbud's own OpenCode plugin file: opt-in, exact-content ownership, never edits user files.
use super::terminal_hook_install::{InstallStatus, write_atomic};
use serde_json::{Value, json};
use std::io;
use std::path::{Path, PathBuf};

const FILE: &str = "bigbud-terminal.js";
const PRIOR_TEMPLATES: [&str; 5] = [
    "c65e3b2686a9ab8203ea5ebf7500663e4360ce05112f8d492383c8907becdfc9",
    "148f453ec9f1ca35bd12e7a1276706a6c18d98151fef9b0f975463d5d79d0078",
    "9073a23024306bc5bf03a8ee4e1f71ed733d61656a70e3cd0099b36e9187db69",
    "bf4ac9edf972507140f9bfea6a6030e7fe3adb14b2c0c0b19552598163f259f0",
    "39c0bbfde8e2109cc64eeb4b9cbb535c2b13669f24b32c532242e2620e039972",
];
const MAX_PLUGIN_BYTES: u64 = 32 * 1024;
const TEMPLATE: &str = include_str!("terminal_hook_opencode_plugin.js");

/// The exact plugin source for `helper`; byte equality is the ownership fingerprint.
pub fn plugin_source(helper: &Path) -> Option<String> {
    let helper = helper
        .to_str()
        .filter(|path| helper.is_absolute() && !path.chars().any(char::is_control))?;
    Some(TEMPLATE.replace("__BIGBUD_HELPER__", &serde_json::to_string(helper).ok()?))
}

pub fn plugin_path(xdg_config_home: Option<&Path>, home: Option<&Path>) -> Option<PathBuf> {
    let root = match xdg_config_home {
        Some(root) => root.to_path_buf(),
        None => home?.join(".config"),
    };
    Some(root.join("opencode").join("plugins").join(FILE))
}

pub fn status(path: &Path, helper: &Path) -> io::Result<InstallStatus> {
    use std::io::Read;
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(InstallStatus::Absent),
        Err(error) => return Err(error),
    };
    if !metadata.is_file() || metadata.len() > MAX_PLUGIN_BYTES {
        return Ok(InstallStatus::Foreign);
    }
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Ok(InstallStatus::Foreign);
    }
    let mut bytes = Vec::new();
    file.take(MAX_PLUGIN_BYTES + 1).read_to_end(&mut bytes)?;
    let Ok(text) = std::str::from_utf8(&bytes) else {
        return Ok(InstallStatus::Foreign);
    };
    if plugin_source(helper).as_deref() == Some(text) {
        return Ok(InstallStatus::Installed);
    }
    Ok(if is_previous_install(text) {
        InstallStatus::UpdateRequired
    } else {
        InstallStatus::Foreign
    })
}

fn is_previous_install(text: &str) -> bool {
    use sha2::{Digest, Sha256};
    let Some(line) = text
        .lines()
        .find(|line| line.starts_with("const HELPER = "))
    else {
        return false;
    };
    let Some(literal) = line
        .strip_prefix("const HELPER = ")
        .and_then(|value| value.strip_suffix(';'))
    else {
        return false;
    };
    let Ok(helper) = serde_json::from_str::<String>(literal) else {
        return false;
    };
    if !Path::new(&helper).is_absolute()
        || helper.chars().any(char::is_control)
        || serde_json::to_string(&helper).ok().as_deref() != Some(literal)
    {
        return false;
    }
    let template = text.replacen(line, "const HELPER = __BIGBUD_HELPER__;", 1);
    template == TEMPLATE
        || PRIOR_TEMPLATES.contains(&format!("{:x}", Sha256::digest(template)).as_str())
}

pub fn install(path: &Path, helper: &Path) -> io::Result<InstallStatus> {
    if status(path, helper)? == InstallStatus::Foreign {
        return Ok(InstallStatus::Foreign);
    }
    let source = plugin_source(helper).ok_or(io::ErrorKind::InvalidInput)?;
    write_atomic(path, source.as_bytes())?;
    status(path, helper)
}

pub fn remove(path: &Path, helper: &Path) -> io::Result<InstallStatus> {
    match status(path, helper)? {
        InstallStatus::Installed | InstallStatus::UpdateRequired => {
            std::fs::remove_file(path)?;
            Ok(InstallStatus::Absent)
        }
        other => Ok(other),
    }
}

fn installed_path() -> io::Result<PathBuf> {
    let xdg = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from);
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from);
    plugin_path(xdg.as_deref(), home.as_deref()).ok_or(io::ErrorKind::NotFound.into())
}

pub fn current_for_launch(helper: &Path) -> bool {
    installed_path()
        .and_then(|path| status(&path, helper))
        .is_ok_and(|status| status == InstallStatus::Installed)
}

pub(crate) fn run(helper: &Path, action: &str) -> io::Result<Value> {
    let path = installed_path()?;
    let result = match action {
        "install" => install(&path, helper)?,
        "status" => status(&path, helper)?,
        "remove" => remove(&path, helper)?,
        _ => return Err(io::ErrorKind::InvalidInput.into()),
    };
    Ok(json!({"provider": "opencode", "status": result.as_str(), "path": path}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn require(condition: bool, message: &'static str) -> io::Result<()> {
        if condition {
            Ok(())
        } else {
            Err(io::Error::other(message))
        }
    }

    #[test]
    fn plugin_file_lifecycle_respects_foreign_files() {
        let result = lifecycle();
        assert!(result.is_ok(), "{result:?}");
    }

    #[test]
    fn previous_current_template_is_updateable() {
        let result = previous_template_upgrade();
        assert!(result.is_ok(), "{result:?}");
    }

    fn previous_template_upgrade() -> io::Result<()> {
        use std::time::{SystemTime, UNIX_EPOCH};
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(io::Error::other)?
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "bb-opencode-upgrade-{}-{stamp}",
            std::process::id()
        ));
        std::fs::create_dir(&root)?;
        let path = plugin_path(Some(&root), None).ok_or(io::ErrorKind::NotFound)?;
        let helper = Path::new("/opt/new/bigbud-agent");
        let previous = include_str!("terminal_hook_opencode_plugin.previous.fixture.js")
            .replace("__BIGBUD_HELPER__", r#""/opt/old/bigbud-agent""#);
        std::fs::create_dir_all(path.parent().ok_or(io::ErrorKind::NotFound)?)?;
        std::fs::write(&path, previous)?;
        require(
            status(&path, helper)? == InstallStatus::UpdateRequired,
            "previous owned plugin not updateable",
        )?;
        require(
            install(&path, helper)? == InstallStatus::Installed,
            "previous owned plugin did not update",
        )?;
        std::fs::remove_dir_all(&root)
    }

    fn lifecycle() -> io::Result<()> {
        let root = std::env::temp_dir().join(format!("bb-opencode-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let path = plugin_path(Some(&root), None).ok_or(io::ErrorKind::NotFound)?;
        let helper = Path::new("/opt/a \"b\"/agent");
        let source = plugin_source(helper).unwrap_or_default();
        require(
            source.contains(r#"const HELPER = "/opt/a \"b\"/agent";"#),
            "helper not escaped",
        )?;
        require(
            install(&path, helper)? == InstallStatus::Installed,
            "not installed",
        )?;
        require(
            status(&path, Path::new("/new"))? == InstallStatus::UpdateRequired,
            "no update",
        )?;
        require(
            remove(&path, helper)? == InstallStatus::Absent,
            "not removed",
        )?;
        let edited = format!("{source}\n// user edit\n");
        std::fs::write(&path, &edited)?;
        require(
            status(&path, helper)? == InstallStatus::Foreign,
            "accepted modified installed template",
        )?;
        require(
            remove(&path, helper)? == InstallStatus::Foreign,
            "removed modified template",
        )?;
        require(
            install(&path, helper)? == InstallStatus::Foreign
                && std::fs::read_to_string(&path)? == edited,
            "replaced modified template",
        )?;
        std::fs::write(&path, "export default {}\n")?;
        require(
            install(&path, helper)? == InstallStatus::Foreign,
            "foreign replaced",
        )?;
        require(
            remove(&path, helper)? == InstallStatus::Foreign,
            "foreign removed",
        )?;
        require(
            std::fs::read_to_string(&path)? == "export default {}\n",
            "foreign changed",
        )?;
        std::fs::remove_dir_all(&root)
    }
}
