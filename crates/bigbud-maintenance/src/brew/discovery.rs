use std::fs;
use std::path::{Component, Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::protocol::{InstallationProof, InstallerKind, ToolId};

const MAX_PROOF_FILE_BYTES: u64 = 32 * 1024 * 1024;

#[derive(Clone, Debug)]
pub struct DiscoveryInput {
    pub installation_id: String,
    pub tool: ToolId,
    pub launcher_path: PathBuf,
    pub manager_path: PathBuf,
    pub prefix: PathBuf,
    pub formula: String,
    pub channel: String,
    pub pinned: bool,
}

pub(crate) fn formula_for(tool: &ToolId) -> Option<(&'static str, &'static str)> {
    match tool {
        ToolId::GitHubCli => Some(("gh", "gh")),
        ToolId::Tesseract => Some(("tesseract", "tesseract")),
        ToolId::Poppler => Some(("poppler", "pdftotext")),
        _ => None,
    }
}

pub fn discover_homebrew_formula(
    input: &DiscoveryInput,
) -> Result<InstallationProof, &'static str> {
    validate_component(&input.formula)?;
    if input.installation_id.trim().is_empty() || input.channel != "stable" {
        return Err("installation ID and stable channel are required");
    }
    let (expected_formula, command) =
        formula_for(&input.tool).ok_or("no Homebrew formula adapter is qualified for this tool")?;
    if input.formula != expected_formula {
        return Err("selected formula does not match the requested tool");
    }
    let prefix = fs::canonicalize(&input.prefix).map_err(|_| "Homebrew prefix is unavailable")?;
    let launcher = fs::canonicalize(&input.launcher_path)
        .map_err(|_| "selected launcher cannot be resolved")?;
    let manager = fs::canonicalize(&input.manager_path)
        .map_err(|_| "selected Homebrew executable cannot be resolved")?;
    if !input.manager_path.is_absolute() || !input.launcher_path.is_absolute() {
        return Err("selected paths must be absolute");
    }
    if !manager.is_file() || !launcher.is_file() {
        return Err("selected manager and launcher must be regular files");
    }
    if !valid_homebrew_manager(&manager, &prefix) {
        return Err("selected manager is not proven to belong to this Homebrew prefix");
    }

    let cellar = prefix.join("Cellar").join(&input.formula);
    let relative = launcher
        .strip_prefix(&cellar)
        .map_err(|_| "selected launcher is outside the selected formula Cellar")?;
    let version = relative
        .components()
        .next()
        .and_then(|part| match part {
            Component::Normal(value) => value.to_str(),
            _ => None,
        })
        .ok_or("selected formula version directory is missing")?;
    validate_component(version)?;
    if launcher != cellar.join(version).join("bin").join(command) {
        return Err("selected executable does not belong to this formula");
    }
    let receipt_path = cellar.join(version).join("INSTALL_RECEIPT.json");
    let receipt_metadata =
        fs::symlink_metadata(&receipt_path).map_err(|_| "Homebrew receipt is unavailable")?;
    if !receipt_metadata.file_type().is_file() {
        return Err("Homebrew receipt must be a regular non-symlink file");
    }
    let receipt = read_bounded(&receipt_path)?;
    let receipt_json: serde_json::Value =
        serde_json::from_slice(&receipt).map_err(|_| "Homebrew receipt is malformed")?;
    let recorded_version = receipt_json
        .get("version")
        .and_then(serde_json::Value::as_str)
        .or_else(|| {
            receipt_json
                .get("source")
                .and_then(|source| source.get("versions"))
                .and_then(|versions| versions.get("stable"))
                .and_then(serde_json::Value::as_str)
        })
        .ok_or("Homebrew receipt has no version")?;
    if recorded_version != version {
        return Err("Homebrew receipt version does not match the selected Cellar directory");
    }
    let tap = receipt_json
        .get("tap")
        .and_then(serde_json::Value::as_str)
        .or_else(|| {
            receipt_json
                .get("source")
                .and_then(|source| source.get("tap"))
                .and_then(serde_json::Value::as_str)
        })
        .ok_or("Homebrew receipt has no source tap")?;
    if tap != "homebrew/core" {
        return Err("Homebrew receipt is not owned by the qualified core tap");
    }

    let manager_bytes = read_bounded(&manager)?;
    let manager_digest = hex_digest(&manager_bytes);
    let receipt_digest = hex_digest(&receipt);
    let proof_material = format!(
        "{}\n{}\n{}\n{}\n{}\n{}",
        manager.display(),
        manager_digest,
        launcher.display(),
        receipt_digest,
        tap,
        version
    );
    let evidence_digest = hex_digest(proof_material.as_bytes());

    Ok(InstallationProof {
        installation_id: input.installation_id.clone(),
        tool: input.tool.clone(),
        installer: InstallerKind::HomebrewFormula,
        launcher_path: input.launcher_path.to_string_lossy().into_owned(),
        canonical_target: launcher.to_string_lossy().into_owned(),
        observed_version: Some(version.to_owned()),
        package_id: Some(input.formula.clone()),
        manager_path: Some(input.manager_path.to_string_lossy().into_owned()),
        manager_identity: Some(manager_digest),
        source: Some(tap.to_owned()),
        scope: Some("user_prefix".to_owned()),
        prefix: Some(prefix.to_string_lossy().into_owned()),
        channel: Some(input.channel.clone()),
        pinned: input.pinned,
        ownership_proof: "homebrew_formula_receipt_v1".to_owned(),
        evidence_digest,
    })
}

pub(super) fn valid_homebrew_manager(manager: &Path, prefix: &Path) -> bool {
    let expected_script = prefix.join("Library/Homebrew/brew.sh");
    let expected_link = prefix.join("bin/brew");
    manager == expected_script
        || manager == expected_link
        || manager == prefix.join("Homebrew/bin/brew")
}

fn validate_component(value: &str) -> Result<(), &'static str> {
    let path = Path::new(value);
    if value.trim().is_empty()
        || path.components().count() != 1
        || !matches!(path.components().next(), Some(Component::Normal(_)))
        || value.contains('\\')
    {
        return Err("package and version identities must be single safe path components");
    }
    Ok(())
}

pub(super) fn read_bounded(path: &Path) -> Result<Vec<u8>, &'static str> {
    let metadata = fs::metadata(path).map_err(|_| "proof file is unavailable")?;
    if metadata.len() > MAX_PROOF_FILE_BYTES {
        return Err("proof file exceeds the configured size limit");
    }
    fs::read(path).map_err(|_| "proof file cannot be read")
}

pub(super) fn hex_digest(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(crate) fn revalidate_homebrew_proof(
    proof: &InstallationProof,
) -> Result<PathBuf, &'static str> {
    if proof.installer != InstallerKind::HomebrewFormula {
        return Err("no discovery adapter qualifies this installer");
    }
    let input = DiscoveryInput {
        installation_id: proof.installation_id.clone(),
        tool: proof.tool.clone(),
        launcher_path: PathBuf::from(&proof.launcher_path),
        manager_path: PathBuf::from(
            proof
                .manager_path
                .as_deref()
                .ok_or("Homebrew manager path is missing")?,
        ),
        prefix: PathBuf::from(
            proof
                .prefix
                .as_deref()
                .ok_or("Homebrew prefix is missing")?,
        ),
        formula: proof
            .package_id
            .clone()
            .ok_or("Homebrew formula identity is missing")?,
        channel: proof
            .channel
            .clone()
            .ok_or("installation channel is missing")?,
        pinned: proof.pinned,
    };
    let actual = discover_homebrew_formula(&input)?;
    if actual.evidence_digest != proof.evidence_digest
        || actual.manager_identity != proof.manager_identity
        || actual.canonical_target != proof.canonical_target
        || actual.source != proof.source
        || actual.observed_version != proof.observed_version
    {
        return Err("installation proof changed; fresh selection is required");
    }
    Ok(PathBuf::from(actual.canonical_target))
}

#[cfg(test)]
#[path = "discovery.tests.rs"]
mod tests;
