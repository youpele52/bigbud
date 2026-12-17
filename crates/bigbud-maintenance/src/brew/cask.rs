use super::discovery::{hex_digest, read_bounded, valid_homebrew_manager};
use super::metadata::{compare_versions, validate_digest};
use super::runner::{Runner, SystemRunner};
use crate::protocol::{Candidate, InstallationProof, InstallerKind, ToolId};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
};

const TAP: &str = "homebrew/cask";
fn spec(tool: &ToolId, token: &str) -> Result<&'static str, &'static str> {
    match (tool, token) {
        (ToolId::Codex, "codex") => Ok("codex"),
        (ToolId::ClaudeCode, "claude-code" | "claude-code@latest") => Ok("claude"),
        (ToolId::Devin, "devin") => Ok("devin"),
        _ => Err("unsupported cask identity"),
    }
}

pub(crate) fn discover(
    tool: ToolId,
    token: &str,
    path: &Path,
    prefix: &Path,
) -> Result<InstallationProof, &'static str> {
    let bin = spec(&tool, token)?;
    if !prefix.is_absolute() || path != prefix.join("bin").join(bin) || !path.is_file() {
        return Err("selected cask launcher mismatch");
    }
    let manager = fs::canonicalize(prefix.join("bin/brew")).map_err(|_| "missing cask manager")?;
    if !valid_homebrew_manager(&manager, prefix) {
        return Err("unexpected cask manager");
    }
    let root = prefix.join("Caskroom").join(token);
    let receipt = root.join(".metadata/INSTALL_RECEIPT.json");
    if fs::canonicalize(&receipt).as_ref().ok() != Some(&receipt) {
        return Err("untrusted cask receipt");
    }
    let bytes = read_bounded(&receipt)?;
    let record: Value = serde_json::from_slice(&bytes).map_err(|_| "invalid cask receipt")?;
    let version = record
        .pointer("/source/version")
        .and_then(Value::as_str)
        .ok_or("missing cask version")?;
    compare_versions(version, "0")?;
    if record.pointer("/source/tap").and_then(Value::as_str) != Some(TAP)
        || record.get("installed_on_request").and_then(Value::as_bool) != Some(true)
    {
        return Err("unknown cask owner");
    }
    let target = fs::canonicalize(path).map_err(|_| "missing cask executable")?;
    let dir = root.join(version);
    let matches = record
        .get("uninstall_artifacts")
        .and_then(Value::as_array)
        .is_some_and(|items| {
            items.iter().any(|item| {
                item.pointer("/binary/0")
                    .and_then(Value::as_str)
                    .is_some_and(|relative| {
                        let file = Path::new(relative);
                        file.components()
                            .all(|c| matches!(c, std::path::Component::Normal(_)))
                            && dir.join(file) == target
                    })
            })
        });
    if !matches {
        return Err("cask artifact does not own selected launcher");
    }
    let manager_identity = hex_digest(&read_bounded(&manager)?);
    let evidence_digest = hex_digest(
        format!(
            "{}:{manager_identity}:{}",
            target.display(),
            hex_digest(&bytes)
        )
        .as_bytes(),
    );
    Ok(InstallationProof {
        installation_id: format!("cask:{token}"),
        tool,
        installer: InstallerKind::HomebrewCask,
        launcher_path: path.to_string_lossy().into_owned(),
        canonical_target: target.to_string_lossy().into_owned(),
        observed_version: Some(version.into()),
        package_id: Some(token.into()),
        manager_path: Some(manager.to_string_lossy().into_owned()),
        manager_identity: Some(manager_identity),
        source: Some(TAP.into()),
        scope: Some("user_prefix".into()),
        prefix: Some(prefix.to_string_lossy().into_owned()),
        channel: Some(token.into()),
        pinned: false,
        ownership_proof: "homebrew_cask_receipt_v1".into(),
        evidence_digest,
    })
}

pub(crate) fn latest(
    proof: &InstallationProof,
    data: &str,
) -> Result<Option<Candidate>, &'static str> {
    let token = proof.package_id.as_deref().ok_or("missing token")?;
    let prefix = proof.prefix.as_deref().ok_or("missing prefix")?;
    if discover(
        proof.tool.clone(),
        token,
        Path::new(&proof.launcher_path),
        Path::new(prefix),
    )? != *proof
    {
        return Err("changed cask installation");
    }
    let item: Value = serde_json::from_str(data).map_err(|_| "invalid cask metadata")?;
    if item.get("token").and_then(Value::as_str) != Some(token)
        || item.get("tap").and_then(Value::as_str) != Some(TAP)
        || item.get("disabled").and_then(Value::as_bool) != Some(false)
    {
        return Err("unverified cask release");
    }
    let digest = item
        .get("sha256")
        .and_then(Value::as_str)
        .ok_or("no cask checksum")?;
    validate_digest(digest)?;
    let version = item
        .get("version")
        .and_then(Value::as_str)
        .ok_or("missing version")?;
    if !compare_versions(
        version,
        proof.observed_version.as_deref().ok_or("unknown version")?,
    )?
    .is_gt()
    {
        return Ok(None);
    }
    Ok(Some(Candidate {
        version: version.into(),
        digest: digest.into(),
        source: TAP.into(),
        channel: token.into(),
        compatible: false,
        pinned: false,
        exact_package_id: Some(token.into()),
    }))
}

/// Return an exact cask advisory; current release gates keep every cask check-only.
pub fn check(proof: &InstallationProof, data: &str) -> Result<Option<Candidate>, &'static str> {
    let Some(candidate) = latest(proof, data)? else {
        return Ok(None);
    };
    if !preflight_supported(proof) || !canonical_macos_prefix(proof) {
        return Ok(Some(candidate));
    }
    match check_with(proof, data, &SystemRunner) {
        Ok(verified) => Ok(verified),
        Err(_) => Ok(Some(candidate)),
    }
}

fn check_with<R: Runner>(
    proof: &InstallationProof,
    data: &str,
    runner: &R,
) -> Result<Option<Candidate>, &'static str> {
    let Some(mut candidate) = latest(proof, data)? else {
        return Ok(None);
    };
    if !preflight_supported(proof) {
        return Ok(Some(candidate));
    }
    let (manager, auto_updates, pinned) = validate_candidate_owner(proof, &candidate, runner)?;
    candidate.pinned = pinned;
    if !auto_updates && !pinned {
        dry_run_exact(runner, &manager, proof, &candidate)?;
    }
    // Owner metadata and dry-run evidence are previews, not release qualification.
    Ok(Some(candidate))
}

/// Cask updates remain blocked pending real in-place CI and lifecycle qualification.
pub fn upgrade(
    _proof: &InstallationProof,
    _candidate: &Candidate,
) -> Result<String, super::ExecutionFailure> {
    Err(super::ExecutionFailure::Rejected(
        "Homebrew cask mutation remains disabled pending in-place qualification",
    ))
}

pub(crate) fn is_execution_qualified(_proof: &InstallationProof) -> bool {
    false
}

fn preflight_supported(proof: &InstallationProof) -> bool {
    matches!(&proof.tool, ToolId::Codex | ToolId::ClaudeCode)
        && proof.installer == InstallerKind::HomebrewCask
        && proof.source.as_deref() == Some(TAP)
        && proof.ownership_proof == "homebrew_cask_receipt_v1"
        && proof
            .package_id
            .as_deref()
            .is_some_and(|token| spec(&proof.tool, token).is_ok())
}

fn canonical_macos_prefix(proof: &InstallationProof) -> bool {
    #[cfg(target_os = "macos")]
    {
        matches!(
            proof.prefix.as_deref(),
            Some("/opt/homebrew" | "/usr/local")
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = proof;
        false
    }
}

fn candidate_package(proof: &InstallationProof) -> Result<&str, &'static str> {
    proof.package_id.as_deref().ok_or("cask token is missing")
}

fn revalidate_cask_proof(proof: &InstallationProof) -> Result<(), &'static str> {
    if !preflight_supported(proof) {
        return Err("no Codex or Claude Homebrew cask preflight is qualified for this selection");
    }
    let token = candidate_package(proof)?;
    let prefix = proof.prefix.as_deref().ok_or("cask prefix is missing")?;
    let actual = discover(
        proof.tool.clone(),
        token,
        Path::new(&proof.launcher_path),
        Path::new(prefix),
    )?;
    if actual != *proof {
        return Err("Homebrew cask ownership changed; select the installation again");
    }
    Ok(())
}

fn validated_manager(proof: &InstallationProof) -> Result<PathBuf, &'static str> {
    revalidate_cask_proof(proof)?;
    let prefix = PathBuf::from(proof.prefix.as_deref().ok_or("cask prefix is missing")?);
    let prefix = fs::canonicalize(prefix).map_err(|_| "Homebrew prefix is unavailable")?;
    let manager = PathBuf::from(
        proof
            .manager_path
            .as_deref()
            .ok_or("Homebrew manager path is missing")?,
    );
    let manager = fs::canonicalize(manager).map_err(|_| "Homebrew manager is unavailable")?;
    if !valid_homebrew_manager(&manager, &prefix) || proof.manager_identity.is_none() {
        return Err("Homebrew manager no longer belongs to the selected prefix");
    }
    Ok(manager)
}

fn validate_candidate_owner<R: Runner>(
    proof: &InstallationProof,
    candidate: &Candidate,
    runner: &R,
) -> Result<(PathBuf, bool, bool), &'static str> {
    revalidate_cask_proof(proof)?;
    if candidate.source != TAP
        || candidate.channel != candidate_package(proof)?
        || candidate.exact_package_id.as_deref() != proof.package_id.as_deref()
        || candidate.pinned
    {
        return Err("candidate does not match the selected Homebrew cask");
    }
    let manager = validated_manager(proof)?;
    let info = runner.run(
        &manager,
        &["info", "--json=v2", "--cask", candidate_package(proof)?],
    )?;
    let root: Value =
        serde_json::from_slice(&info.stdout).map_err(|_| "Homebrew cask metadata is malformed")?;
    let casks = root
        .get("casks")
        .and_then(Value::as_array)
        .ok_or("Homebrew cask metadata has no cask list")?;
    if casks.len() != 1 {
        return Err("Homebrew cask metadata is ambiguous");
    }
    let item = casks.first().ok_or("Homebrew cask metadata is empty")?;
    let installed = item
        .get("installed")
        .ok_or("Homebrew installed cask version is missing")?;
    let selected_version = proof
        .observed_version
        .as_deref()
        .ok_or("installed cask version is missing")?;
    let installed_matches = installed.as_str() == Some(selected_version);
    let auto_updates = item
        .get("auto_updates")
        .and_then(Value::as_bool)
        .ok_or("Homebrew cask auto-update status is missing")?;
    let pinned = item
        .get("pinned")
        .and_then(Value::as_bool)
        .ok_or("Homebrew cask pin status is missing")?;
    let digest = item
        .get("sha256")
        .and_then(Value::as_str)
        .ok_or("Homebrew cask checksum is missing")?;
    let actual_version = item
        .get("version")
        .and_then(Value::as_str)
        .ok_or("Homebrew cask version is missing")?;
    if item.get("token").and_then(Value::as_str) != proof.package_id.as_deref()
        || item.get("tap").and_then(Value::as_str) != Some(TAP)
        || actual_version != candidate.version
        || digest != candidate.digest
        || !installed_matches
    {
        return Err("Homebrew cask owner metadata differs from the exact selected candidate");
    }
    validate_digest(digest)?;
    compare_versions(
        actual_version,
        proof
            .observed_version
            .as_deref()
            .ok_or("installed cask version is missing")?,
    )?;
    Ok((manager, auto_updates, pinned))
}

fn dry_run_exact<R: Runner>(
    runner: &R,
    manager: &Path,
    proof: &InstallationProof,
    candidate: &Candidate,
) -> Result<(), &'static str> {
    let preview = runner.run(
        manager,
        &["upgrade", "--dry-run", "--cask", candidate_package(proof)?],
    )?;
    super::metadata::require_single_cask_preview(
        &preview.stdout,
        candidate_package(proof)?,
        proof.observed_version.as_ref(),
        &candidate.version,
    )
}

#[cfg(all(test, unix))]
#[path = "cask.tests.rs"]
mod tests;
