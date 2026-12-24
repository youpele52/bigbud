use super::{npm, owners, pnpm, registry, scoop};
use crate::context::Context;
use crate::evidence::{digest, digest_of, read_record, writable};
use crate::protocol::{
    IdentifyInput, InstallationProof, InstallerKind, ReleaseFormat, ToolId, UpdateStyle,
};
use crate::route::Found;
use crate::version;
use std::path::{Component, Path, PathBuf};

const PACKAGES: [(ToolId, &str, &str); 5] = [
    (ToolId::Pi, "@earendil-works/pi-coding-agent", "pi"),
    (ToolId::Codex, "@openai/codex", "codex"),
    (ToolId::ClaudeCode, "@anthropic-ai/claude-code", "claude"),
    (ToolId::OpenCode, "@opencode/cli", "opencode"),
    (ToolId::Copilot, "@github/copilot", "copilot"),
];

/// What one package manager can prove about the package it installed.
pub(super) struct Owned {
    pub installer: InstallerKind,
    pub label: &'static str,
    pub manager: PathBuf,
    pub identity: String,
    pub prefix: PathBuf,
    pub root: PathBuf,
    pub reason: Option<&'static str>,
    pub ownership_proof: &'static str,
    pub evidence: String,
}

/// None when the launcher does not come from this tool's package.
pub(crate) fn discover(
    context: &Context,
    input: &IdentifyInput,
    target: &Path,
) -> Option<Result<Found, &'static str>> {
    if let Some(found) = scoop::discover(input, target) {
        return Some(found);
    }
    let (_, package, command) = PACKAGES.iter().find(|(tool, _, _)| *tool == input.tool)?;
    let launched = pnpm::launched(Path::new(&input.launcher_path), package);
    let target = launched.as_ref().map_or(target, |found| &found.target);
    let manager = input.manager_path.as_deref();
    let owned = npm::discover(target, package)
        .or_else(|| pnpm::discover(context, manager, launched.as_ref(), target, package))
        .or_else(|| owners::discover(context, manager, target, package))?;
    Some(owned.and_then(|owned| prove(context, input, target, package, command, owned)))
}

/// The file a package manager's launcher script starts, for a tool that comes from a package.
pub(crate) fn launched_target(tool: ToolId, launcher: &Path) -> Option<PathBuf> {
    let (_, package, _) = PACKAGES.iter().find(|(known, _, _)| *known == tool)?;
    Some(pnpm::launched(launcher, package)?.target)
}

fn prove(
    context: &Context,
    input: &IdentifyInput,
    target: &Path,
    package: &str,
    command: &str,
    owned: Owned,
) -> Result<Found, &'static str> {
    let manifest = read_record(&owned.root.join("package.json")).ok_or("source_unverified")?;
    let record: serde_json::Value =
        serde_json::from_slice(&manifest).map_err(|_| "source_unverified")?;
    let text = |key: &str| record.get(key).and_then(serde_json::Value::as_str);
    let version = text("version")
        .filter(|version| version::is_stable(version))
        .ok_or("custom_channel")?;
    let expected = executable(&record, command)
        .and_then(|path| owned.root.join(path).canonicalize().ok())
        .ok_or("source_unverified")?;
    if text("name") != Some(package) || expected != target || !target.starts_with(&owned.root) {
        return Err("source_unverified");
    }
    let evidence_digest = digest_of(&(
        &owned.manager,
        &owned.identity,
        &owned.evidence,
        target,
        digest(&manifest),
    ))?;
    let writable = [Some(owned.root.as_path()), owned.root.parent()]
        .into_iter()
        .flatten()
        .all(writable);
    let proof = InstallationProof {
        installation_id: input.installation_id.clone(),
        tool: input.tool,
        installer: owned.installer,
        launcher_path: input.launcher_path.clone(),
        canonical_target: target.to_string_lossy().into_owned(),
        observed_version: Some(version.to_owned()),
        package_id: Some(package.to_owned()),
        manager_path: Some(owned.manager.to_string_lossy().into_owned()),
        manager_identity: Some(owned.identity),
        source: Some("https://registry.npmjs.org/".to_owned()),
        scope: Some("global".to_owned()),
        prefix: Some(owned.prefix.to_string_lossy().into_owned()),
        channel: Some("latest".to_owned()),
        pinned: false,
        ownership_proof: owned.ownership_proof.to_owned(),
        evidence_digest,
        update_style: Some(UpdateStyle::InPlace),
        user_command: None,
    };
    Ok(Found {
        reason: owned
            .reason
            .or_else(|| (!writable).then_some("admin_required"))
            .or_else(|| {
                registry::is_replaced(context, owned.installer, &owned.prefix, package)
                    .then_some("custom_source")
            }),
        label: owned.label,
        release: Some((registry::latest_url(package), ReleaseFormat::Json)),
        updates_disabled: false,
        proof,
    })
}

/// The program a package declares for `command`, kept inside the package.
fn executable<'a>(record: &'a serde_json::Value, command: &str) -> Option<&'a str> {
    let bin = record.get("bin")?;
    let path = bin.as_str().or_else(|| bin.get(command)?.as_str())?;
    let path = path.strip_prefix("./").unwrap_or(path);
    (!path.is_empty()
        && Path::new(path)
            .components()
            .all(|part| matches!(part, Component::Normal(_))))
    .then_some(path)
}

/// The installed package folder, for keeping a copy and for finding its processes.
pub(crate) fn package_root(proof: &InstallationProof) -> Option<PathBuf> {
    let package = Path::new("node_modules").join(proof.package_id.as_deref()?);
    Path::new(&proof.canonical_target)
        .ancestors()
        .find(|path| path.ends_with(&package))
        .map(Path::to_path_buf)
}
