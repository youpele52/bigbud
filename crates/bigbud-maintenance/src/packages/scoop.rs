use crate::evidence::{digest, digest_of, read_json, read_record, read_text};
use crate::protocol::{IdentifyInput, InstallationProof, InstallerKind, ToolId, UpdateStyle};
use crate::route::Found;
use serde_json::Value;
use std::path::{Component, Path, PathBuf};

/// Recognized so the row can say who owns it. Scoop updates stay manual.
pub(super) fn discover(
    input: &IdentifyInput,
    launcher: &Path,
) -> Option<Result<Found, &'static str>> {
    let (package, command) = match input.tool {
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
    Some(prove(input, launcher, shims, package).ok_or("source_unverified"))
}

fn prove(input: &IdentifyInput, launcher: &Path, shims: &Path, package: &str) -> Option<Found> {
    let root = shims.parent()?;
    let manager = root
        .join("apps/scoop/current/bin/scoop.ps1")
        .canonicalize()
        .ok()?;
    let packages = root.join("apps").join(package);
    let folder = packages.join("current").canonicalize().ok()?;
    let manifest = folder.join("manifest.json");
    let record = read_json(&manifest)?;
    let version = record.get("version")?.as_str()?;
    if folder.parent()? != packages || folder.file_name()?.to_str()? != version {
        return None;
    }
    let shim = read_text(&launcher.with_extension("shim"))?;
    let mut lines = shim.lines();
    let target = PathBuf::from(lines.next()?.strip_prefix("path = \"")?.strip_suffix('"')?)
        .canonicalize()
        .ok()?;
    if lines.any(|line| !line.trim().is_empty())
        || !target.is_file()
        || !target.starts_with(&folder)
        || target.file_name() != launcher.file_name()
    {
        return None;
    }
    let declares = |bin: &Value| {
        bin.as_str().is_some_and(|name| {
            Path::new(name)
                .components()
                .all(|part| matches!(part, Component::Normal(_)))
                && folder.join(name) == target
        })
    };
    let bins = record.get("bin")?;
    if !declares(bins) && !bins.as_array()?.iter().any(declares) {
        return None;
    }
    let evidence_digest = digest_of(&(&manager, &target, digest(&read_record(&manifest)?))).ok()?;
    Some(Found {
        reason: Some("windows_manual"),
        label: "Scoop",
        release: None,
        updates_disabled: false,
        proof: InstallationProof {
            installation_id: input.installation_id.clone(),
            tool: input.tool,
            installer: InstallerKind::Scoop,
            launcher_path: input.launcher_path.clone(),
            canonical_target: target.to_string_lossy().into_owned(),
            observed_version: Some(version.to_owned()),
            package_id: Some(package.to_owned()),
            manager_identity: Some(format!("scoop:{}", manager.display())),
            manager_path: Some(manager.to_string_lossy().into_owned()),
            source: Some("scoop".to_owned()),
            scope: Some("user".to_owned()),
            prefix: Some(root.to_string_lossy().into_owned()),
            channel: Some("stable".to_owned()),
            pinned: false,
            ownership_proof: "scoop_manifest_v1".to_owned(),
            evidence_digest,
            update_style: Some(UpdateStyle::InPlace),
            user_command: None,
        },
    })
}
