use super::discovery::{hex_digest, read_bounded, valid_homebrew_manager};
use super::metadata::{compare_versions, validate_digest};
use crate::protocol::{Candidate, InstallationProof, InstallerKind, ToolId};
use serde_json::Value;
use std::{fs, path::Path};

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

#[cfg(all(test, unix))]
#[test]
fn requires_cask_artifact_and_rechecks_receipt_before_advising() {
    let root = crate::brew::fixture_root();
    let cask = root.join("Caskroom/codex");
    fs::create_dir_all(root.join("bin")).expect("cask fixture");
    fs::create_dir_all(cask.join(".metadata")).expect("cask fixture");
    fs::create_dir_all(cask.join("1.0.0/bin")).expect("cask fixture");
    let root = root.canonicalize().expect("cask fixture");
    let path = root.join("bin/codex");
    let receipt = cask.join(".metadata/INSTALL_RECEIPT.json");
    fs::write(root.join("bin/brew"), "fixture").expect("cask fixture");
    fs::write(cask.join("1.0.0/bin/codex"), "fixture").expect("cask fixture");
    std::os::unix::fs::symlink(cask.join("1.0.0/bin/codex"), &path).expect("cask fixture");
    fs::write(&receipt,r#"{"installed_on_request":true,"source":{"tap":"homebrew/cask","version":"1.0.0"},"uninstall_artifacts":[{"binary":["bin/codex"]}]}"#).expect("cask fixture");
    let proof = discover(ToolId::Codex, "codex", &path, &root).expect("cask fixture");
    let data=serde_json::json!({"token":"codex","tap":TAP,"version":"1.1.0","sha256":"a".repeat(64),"disabled":false}).to_string();
    assert!(latest(&proof, &data).expect("cask fixture").is_some());
    assert!(
        latest(&proof, &data.replace("1.1.0", "1.0.0"))
            .expect("cask fixture")
            .is_none()
    );
    assert!(latest(&proof, &data.replace("codex", "other")).is_err());
    assert!(!crate::selection::adapter_qualified(&proof));
    fs::write(receipt, "{}").expect("cask fixture");
    assert!(latest(&proof, &data).is_err());
    fs::remove_dir_all(root).expect("cask fixture");
}
