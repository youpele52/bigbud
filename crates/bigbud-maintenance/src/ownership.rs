//! Local installation records only. A match never grants update authority.
use crate::npm::{global_spec, package_bin};
use crate::protocol::ToolId;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Manager {
    Pnpm,
    Bun,
    Yarn,
    Scoop,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct RecordInput {
    pub tool: ToolId,
    pub manager: Manager,
    pub launcher_path: PathBuf,
    pub manager_path: PathBuf,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct OwnedRecord {
    pub manager: Manager,
    pub version: String,
    pub record_digest: String,
}

pub fn inventory(input: &RecordInput) -> Option<OwnedRecord> {
    if !input.launcher_path.is_absolute() || !input.manager_path.is_absolute() {
        return None;
    }
    let launcher = input.launcher_path.canonicalize().ok()?;
    let manager = input.manager_path.canonicalize().ok()?;
    if !launcher.is_file() || !manager.is_file() {
        return None;
    }
    if input.manager == Manager::Scoop {
        return scoop(&input.tool, &launcher, &manager);
    }
    let (package, command) = global_spec(&input.tool)?;
    let root = launcher
        .ancestors()
        .find(|p| p.ends_with(Path::new("node_modules").join(package)))?;
    let modules = root.parent()?.parent()?;
    let base = modules.parent()?;
    let global = match input.manager {
        Manager::Pnpm => {
            let home = base.parent()?.parent()?;
            if !base.ends_with("global/5")
                || !manager.starts_with(home)
                || !matches!(
                    manager.file_name()?.to_str()?,
                    "pnpm" | "pnpm.cjs" | "pnpm.exe"
                )
            {
                return None;
            }
            base
        }
        Manager::Bun => {
            let home = base.parent()?.parent()?;
            if !base.ends_with("install/global")
                || !manager.starts_with(home.join("bin"))
                || !matches!(manager.file_name()?.to_str()?, "bun" | "bun.exe")
            {
                return None;
            }
            base
        }
        Manager::Yarn => {
            if !base.ends_with("yarn/global")
                || !matches!(
                    manager.file_name()?.to_str()?,
                    "yarn" | "yarn.js" | "yarn.cmd"
                )
            {
                return None;
            }
            base
        }
        Manager::Scoop => return None,
    };
    let manifest = read_record(&global.join("package.json"))?;
    let requested = manifest.get("dependencies")?.get(package)?.as_str()?;
    if requested.is_empty() || requested.contains(':') {
        return None;
    }
    let record = read_record(&root.join("package.json"))?;
    let version = record.get("version")?.as_str()?;
    let expected = root
        .join(package_bin(&record, command).ok()?)
        .canonicalize()
        .ok()?;
    if record.get("name")?.as_str()? != package
        || expected != launcher
        || !expected.starts_with(root)
    {
        return None;
    }
    summarize(
        input.manager,
        version,
        &manager,
        &launcher,
        &[manifest, record.clone()],
    )
}

fn scoop(tool: &ToolId, launcher: &Path, manager: &Path) -> Option<OwnedRecord> {
    let (package, command) = match tool {
        ToolId::Codex => ("codex", "codex"),
        ToolId::ClaudeCode => ("claude-code", "claude"),
        ToolId::GitHubCli => ("gh", "gh"),
        ToolId::Tesseract => ("tesseract", "tesseract"),
        ToolId::Poppler => ("poppler", "pdftotext"),
        _ => return None,
    };
    let shims = launcher.parent()?;
    if !shims.ends_with("shims") || launcher.file_name()?.to_str()? != format!("{command}.exe") {
        return None;
    }
    let root = shims.parent()?;
    if root
        .join("apps/scoop/current/bin/scoop.ps1")
        .canonicalize()
        .ok()?
        != manager
    {
        return None;
    }
    let package_root = root.join("apps").join(package);
    let dir = package_root.join("current").canonicalize().ok()?;
    if dir.parent()? != package_root {
        return None;
    }
    let record = read_record(&dir.join("manifest.json"))?;
    let version = record.get("version")?.as_str()?;
    if dir.file_name()?.to_str()? != version {
        return None;
    }
    let shim = launcher.with_extension("shim");
    let contents = String::from_utf8(read_regular(&shim)?).ok()?;
    let mut lines = contents.lines();
    let target = PathBuf::from(lines.next()?.strip_prefix("path = \"")?.strip_suffix('"')?);
    if lines.any(|line| !line.trim().is_empty()) || !target.is_absolute() {
        return None;
    }
    let target = target.canonicalize().ok()?;
    if !target.is_file() || !target.starts_with(&dir) || target.file_name() != launcher.file_name()
    {
        return None;
    }
    let matches = |bin: &Value| -> bool {
        let Some(name) = bin.as_str() else {
            return false;
        };
        let relative = Path::new(name);
        relative
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
            && dir.join(relative) == target
    };
    let bins = record.get("bin")?;
    if !matches(bins) && !bins.as_array()?.iter().any(matches) {
        return None;
    }
    summarize(
        Manager::Scoop,
        version,
        manager,
        &target,
        std::slice::from_ref(&record),
    )
}
fn read_regular(path: &Path) -> Option<Vec<u8>> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.file_type().is_file() || metadata.len() > 2 * 1024 * 1024 {
        return None;
    }
    fs::read(path).ok()
}
fn read_record(path: &Path) -> Option<Value> {
    serde_json::from_slice(&read_regular(path)?).ok()
}
fn summarize(
    manager: Manager,
    version: &str,
    executable: &Path,
    launcher: &Path,
    records: &[Value],
) -> Option<OwnedRecord> {
    if version.is_empty()
        || version.len() > 80
        || !version
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'+' | b'_'))
    {
        return None;
    }
    let bytes = serde_json::to_vec(&(manager, executable, launcher, records)).ok()?;
    Some(OwnedRecord {
        manager,
        version: version.into(),
        record_digest: format!("{:x}", Sha256::digest(bytes)),
    })
}
#[cfg(test)]
#[path = "ownership.tests.rs"]
mod tests;
