use super::changes;
use super::formula::is_pinned;
use super::manager::{brew, kind};
use crate::command::read;
use crate::context::Context;
use crate::operation::Failure;
use crate::protocol::{Candidate, Change, ChangeKind, InstallationProof, InstallerKind};
use std::path::Path;

/// Homebrew's own dry run, dependents included.
pub(crate) fn preview(
    context: &Context,
    proof: &InstallationProof,
    candidate: &Candidate,
) -> Result<Vec<Change>, Failure> {
    let (Some(package), Some(kind), Some(prefix)) =
        (proof.package_id.as_deref(), kind(proof), &proof.prefix)
    else {
        return Err(Failure::new("identity_changed"));
    };
    if proof.installer == InstallerKind::HomebrewCask && cask_pinned(context, proof, package)? {
        return Err(Failure::new("pinned"));
    }
    let output = run(context, proof, &["upgrade", "--dry-run", kind, package])?;
    let text = std::str::from_utf8(&output).map_err(|_| Failure::new("unknown_change"))?;
    let changes = changes::parse(text, package)
        .map_err(|code| Failure::new(code).with_output(context, text))?;
    let requested = changes
        .iter()
        .find(|change| change.kind == ChangeKind::Requested)
        // Homebrew prints nothing when it has nothing newer to install.
        .ok_or_else(|| Failure::new("version_changed"))?;
    if requested.to != candidate.version || requested.from != proof.observed_version {
        return Err(Failure::new("version_changed"));
    }
    if proof.installer == InstallerKind::HomebrewFormula
        && changes
            .iter()
            .any(|change| is_pinned(Path::new(prefix), &change.name))
    {
        return Err(Failure::new("pinned"));
    }
    Ok(changes)
}

/// D2: Homebrew omits or nulls fields such as `auto_updates`, so only a real `true` counts.
fn cask_pinned(context: &Context, proof: &InstallationProof, token: &str) -> Result<bool, Failure> {
    let output = run(context, proof, &["info", "--json=v2", "--cask", token])?;
    let root: serde_json::Value =
        serde_json::from_slice(&output).map_err(|_| Failure::new("release_malformed"))?;
    let item = root
        .pointer("/casks/0")
        .ok_or_else(|| Failure::new("release_malformed"))?;
    let text = |key: &str| item.get(key).and_then(serde_json::Value::as_str);
    if text("token") != Some(token) || text("installed") != proof.observed_version.as_deref() {
        return Err(Failure::new("identity_changed"));
    }
    Ok(item.get("pinned").and_then(serde_json::Value::as_bool) == Some(true))
}

fn run(context: &Context, proof: &InstallationProof, args: &[&str]) -> Result<Vec<u8>, Failure> {
    let invocation = brew(proof, args).ok_or_else(|| Failure::new("installer_unavailable"))?;
    let output = read(&invocation, context, context.limits.preview)
        .map_err(|error| Failure::new(error.code()))?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(Failure::exited("preview_rejected", output.status.code())
            .with_output(context, &String::from_utf8_lossy(&output.stderr)))
    }
}
