use super::*;

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("bb-install-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

#[test]
fn install_is_idempotent_detects_updates_and_removes_only_owned_files() {
    let result = owned_lifecycle();
    assert!(result.is_ok(), "{result:?}");
}

fn require(condition: bool, message: &'static str) -> io::Result<()> {
    if condition {
        Ok(())
    } else {
        Err(io::Error::other(message))
    }
}

fn owned_lifecycle() -> io::Result<()> {
    let root = scratch("owned");
    let path = copilot_path(Some(&root), None).ok_or(io::ErrorKind::NotFound)?;
    let helper = Path::new("/opt/bigbud's/agent");
    require(
        copilot_status(&path, helper)? == InstallStatus::Absent,
        "unexpected install state",
    )?;
    require(
        copilot_install(&path, helper)? == InstallStatus::Installed,
        "unexpected install state",
    )?;
    require(
        copilot_install(&path, helper)? == InstallStatus::Installed,
        "unexpected install state",
    )?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        require(
            std::fs::metadata(&path)?.permissions().mode() & 0o777 == 0o600,
            "hook file is not private",
        )?;
    }
    let text = std::fs::read_to_string(&path)?;
    require(
        text.contains(r#"'/opt/bigbud'\"'\"'s/agent' --terminal-hook-copilot agentStop"#),
        "bad command",
    )?;
    let updated = Path::new("/opt/new/agent");
    require(
        copilot_status(&path, updated)? == InstallStatus::UpdateRequired,
        "update not detected",
    )?;
    require(
        copilot_install(&path, updated)? == InstallStatus::Installed,
        "unexpected install state",
    )?;
    require(
        copilot_remove(&path, helper)? == InstallStatus::Absent,
        "unexpected install state",
    )?;
    require(!path.exists(), "not removed")?;
    std::fs::remove_dir_all(&root)
}

#[test]
fn never_touches_a_foreign_or_malformed_file() {
    let result = foreign_files();
    assert!(result.is_ok(), "{result:?}");
}

fn foreign_files() -> io::Result<()> {
    let root = scratch("foreign");
    let path = copilot_path(Some(&root), None).ok_or(io::ErrorKind::NotFound)?;
    std::fs::create_dir_all(path.parent().ok_or(io::ErrorKind::NotFound)?)?;
    let helper = Path::new("/opt/agent");
    for content in [
        r#"{"version":1,"hooks":{"agentStop":[{"bash":"./mine.sh"}]}}"#,
        "{ not json",
    ] {
        std::fs::write(&path, content)?;
        require(
            copilot_install(&path, helper)? == InstallStatus::Foreign,
            "unexpected install state",
        )?;
        require(
            copilot_remove(&path, helper)? == InstallStatus::Foreign,
            "unexpected install state",
        )?;
        require(
            std::fs::read_to_string(&path)? == content,
            "foreign file changed",
        )?;
    }
    std::fs::remove_dir_all(&root)
}
