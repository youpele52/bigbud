use super::manager::owner;
use crate::context::Context;
use crate::evidence::{digest, digest_of, is_component, read_record, writable};
use crate::protocol::{
    IdentifyInput, InstallationProof, InstallerKind, ReleaseFormat, ToolId, UpdateStyle,
};
use crate::route::Found;
use crate::version;
use serde_json::Value;
use std::path::{Component, Path};

pub(super) const TAP: &str = "homebrew/cask";
const CASKS: [(ToolId, &str, &str); 4] = [
    (ToolId::Codex, "codex", "codex"),
    (ToolId::ClaudeCode, "claude-code", "claude"),
    (ToolId::ClaudeCode, "claude-code@latest", "claude"),
    (ToolId::Devin, "devin", "devin"),
];

/// None when the launcher does not come from one of this tool's casks.
pub(crate) fn discover(
    context: &Context,
    input: &IdentifyInput,
    target: &Path,
) -> Option<Result<Found, &'static str>> {
    context
        .prefixes
        .iter()
        .filter_map(|prefix| prefix.canonicalize().ok())
        .find_map(|prefix| {
            let (_, token, command) = CASKS.iter().find(|(tool, token, _)| {
                *tool == input.tool && target.starts_with(prefix.join("Caskroom").join(token))
            })?;
            Some(prove(input, target, &prefix, token, command))
        })
}

fn prove(
    input: &IdentifyInput,
    target: &Path,
    prefix: &Path,
    token: &str,
    command: &str,
) -> Result<Found, &'static str> {
    if Path::new(&input.launcher_path) != prefix.join("bin").join(command) {
        return Err("custom_location");
    }
    let root = prefix.join("Caskroom").join(token);
    let receipt =
        read_record(&root.join(".metadata/INSTALL_RECEIPT.json")).ok_or("source_unverified")?;
    let record: Value = serde_json::from_slice(&receipt).map_err(|_| "source_unverified")?;
    let version = record
        .pointer("/source/version")
        .and_then(Value::as_str)
        .filter(|version| is_component(version) && version::is_stable(version))
        .ok_or("source_unverified")?;
    if record.pointer("/source/tap").and_then(Value::as_str) != Some(TAP)
        || record.get("installed_on_request").and_then(Value::as_bool) != Some(true)
    {
        return Err("custom_source");
    }
    let folder = root.join(version);
    let owns_launcher = record
        .get("uninstall_artifacts")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|item| item.pointer("/binary/0").and_then(Value::as_str))
        .map(Path::new)
        .any(|file| {
            file.components()
                .all(|part| matches!(part, Component::Normal(_)))
                && folder.join(file) == target
        });
    if !owns_launcher {
        return Err("source_unverified");
    }
    let (manager, identity) = owner(prefix).ok_or("unknown_installer")?;
    let evidence_digest = digest_of(&(&manager, &identity, target, digest(&receipt), version))?;
    let proof = InstallationProof {
        installation_id: input.installation_id.clone(),
        tool: input.tool,
        installer: InstallerKind::HomebrewCask,
        launcher_path: input.launcher_path.clone(),
        canonical_target: target.to_string_lossy().into_owned(),
        observed_version: Some(version.to_owned()),
        package_id: Some(token.to_owned()),
        manager_path: Some(manager.to_string_lossy().into_owned()),
        manager_identity: Some(identity),
        source: Some(TAP.to_owned()),
        scope: Some("user_prefix".to_owned()),
        prefix: Some(prefix.to_string_lossy().into_owned()),
        channel: Some(token.to_owned()),
        pinned: false,
        ownership_proof: "homebrew_cask_receipt_v1".to_owned(),
        evidence_digest,
        update_style: Some(UpdateStyle::InPlace),
        user_command: None,
    };
    Ok(Found {
        reason: (!writable(&root)).then_some("admin_required"),
        label: "Homebrew",
        release: Some((
            format!("https://formulae.brew.sh/api/cask/{token}.json"),
            ReleaseFormat::Json,
        )),
        updates_disabled: false,
        proof,
    })
}
